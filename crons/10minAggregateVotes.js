import { Vote } from '../schema/Vote.js';
import { UserCache } from '../schema/UserCache.js';
import { Question } from '../schema/Question.js';
import { Ballot } from '../schema/Ballot.js';
import { Result } from '../schema/Result.js';
import {
  computeBallotParticipation,
  computeProposalParticipation,
  computeParticipatingAbstainers,
} from '../helper/results/ballotParticipation.js';
import { computeScaleStats, bucketScaleSamplesByGroup } from '../helper/results/scaleStats.js';
import { computeRankedDistribution } from '../helper/results/rankedDistribution.js';
import { computeLikertStats, bucketLikertVotesByGroup } from '../helper/results/likertStats.js';
import {
  computeWeightedStats,
  bucketWeightedVotesByGroup,
} from '../helper/results/weightedStats.js';
import { forBallot, HydraClientError } from '../helper/hydraClient.js';
import { buildVotersByUserId } from '../helper/hydraEvidence.js';
import { deriveProposalTally } from '../helper/results/hydraTally.js';
import {
  computeThresholdResult,
  deriveYesNoAbstainResults,
} from '../helper/results/yesNoAbstainStats.js';

// Runs every ~10 minutes (see crons/10min.js wiring). Produces provisional
// tallies for every proposal that has recent activity.
//
// Source-aware behavior:
//   - Legacy ballots: always tallied, stamped source: "provisional"
//     (consistent with historical behavior — a final result is written when
//     someone calls the archival rollup flow, out of scope for this cron).
//   - Hydra ballots WITH provisionalResultsEnabled: tallied the same way;
//     the Vote rows are populated by the broker's mirror (syncVoteRecords).
//   - Hydra ballots WITHOUT provisionalResultsEnabled: skipped. A final
//     result lands via writeFinalResult() when Hydra /finalize returns.
//
// An existing Result with source: "final" is never overwritten by this cron.

export async function aggregateVotes() {
  const now = new Date();
  // Use 12 minutes to ensure overlap and catch all votes
  const twelveMinutesAgo = new Date(now.getTime() - 12 * 60 * 1000);

  const proposalIds = await Vote.find({
    submittedAt: { $gte: twelveMinutesAgo, $lt: now },
    excludedAt: null,
  }).distinct('proposalId');

  if (proposalIds.length === 0) {
    console.log('No proposals to process');
    return;
  }

  const ballotCache = new Map();

  for (const proposalId of proposalIds) {
    await tallyProposalProvisional(proposalId, {
      ballotCache,
      requireRecentActivity: { since: twelveMinutesAgo, before: now },
    });
  }

  console.log(`Finished processing ${proposalIds.length} proposals`);
}

/**
 * Compute and upsert a provisional Result for a single proposal.
 *
 * Extracted from aggregateVotes() so one-off retabulation tooling can reuse
 * the same logic without the cron's 12-minute lookback. Behavior is identical
 * to what the cron writes; the only knob is `requireRecentActivity`, which
 * mirrors the cron's "skip if no recent votes" early-exit. Manual recompute
 * paths leave it undefined to consider every proposal.
 *
 * Skips:
 *   - missing proposal/ballot
 *   - Hydra ballots with provisionalResultsEnabled === false (no Vote mirror)
 *   - proposals with an existing Result.source === "final" or "certified"
 *     (authoritative tallies anchored on-chain or to an authority snapshot)
 *
 * @param {ObjectId|string} proposalId
 * @param {object} [opts]
 * @param {Map}    [opts.ballotCache]            Reused across calls to avoid
 *                                               re-fetching the same ballot.
 * @param {{since: Date, before: Date}} [opts.requireRecentActivity]
 *                                               When set, skip if no Vote rows
 *                                               for this proposal fall in the
 *                                               window. Used by the cron.
 * @param {boolean} [opts.dryRun]                Compute the tally and log a
 *                                               summary, but skip the
 *                                               Result.updateOne write.
 * @returns {Promise<"updated"|"skipped">}
 */
export async function tallyProposalProvisional(proposalId, opts = {}) {
  const ballotCache = opts.ballotCache || new Map();
  const recent = opts.requireRecentActivity;

  console.log('Processing proposal:', proposalId.toString());

  const proposal = await Question.findById(proposalId);
  if (!proposal) {
    console.error(`Proposal not found: ${proposalId}`);
    return 'skipped';
  }

  const ballotKey = proposal.ballotId.toString();
  if (!ballotCache.has(ballotKey)) {
    ballotCache.set(ballotKey, await Ballot.findById(proposal.ballotId).lean());
  }
  const ballot = ballotCache.get(ballotKey);
  if (!ballot) {
    console.warn(`Ballot missing for proposal ${proposalId} — skipping`);
    return 'skipped';
  }

  if (ballot.source === 'hydra' && !ballot.provisionalResultsEnabled) {
    console.log(`Skipping Hydra proposal ${proposalId}: provisional results disabled`);
    return 'skipped';
  }

  const existing = await Result.findOne({ proposalId }).lean();
  if (existing?.source === 'final' || existing?.source === 'certified') {
    console.log(`Skipping proposal ${proposalId}: already ${existing.source}`);
    return 'skipped';
  }

  if (recent) {
    const recentVotesCount = await Vote.countDocuments({
      proposalId,
      submittedAt: { $gte: recent.since, $lt: recent.before },
      excludedAt: null,
    });
    if (recentVotesCount === 0) {
      console.log(`Skipping proposal ${proposalId}: no recent votes`);
      return 'skipped';
    }
  }

  const voteAggregation = await Vote.aggregate([
    { $match: { proposalId, excludedAt: null } },
    {
      $lookup: {
        from: 'usercaches',
        let: { userId: '$userId', ballotId: proposal.ballotId },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [{ $eq: ['$userId', '$$userId'] }, { $eq: ['$ballotId', '$$ballotId'] }],
              },
            },
          },
        ],
        as: 'voterData',
      },
    },
    {
      $addFields: {
        votingPower: {
          $ifNull: [{ $arrayElemAt: ['$voterData.votingPower', 0] }, 1],
        },
      },
    },
    {
      $unwind: {
        path: '$submittedVote',
        preserveNullAndEmptyArrays: false,
      },
    },
    {
      $group: {
        _id: '$submittedVote',
        count: { $sum: 1 },
        votingPower: { $sum: '$votingPower' },
      },
    },
    { $project: { _id: 1, count: 1, votingPower: 1 } },
  ]);

  let resultsWithLabels = proposal.voteOptions.map((option) => {
    const match = voteAggregation.find((r) => r._id == option.id);
    return {
      id: option.id,
      label: option.label,
      count: match ? match.count : 0,
      votingPower: match ? match.votingPower : 0,
    };
  });

  if (proposal.requireAnswer !== true) {
    const abstain = voteAggregation.find((r) => String(r._id) === 'abstain');
    resultsWithLabels.push({
      id: 'abstain',
      label: 'Abstain',
      count: abstain ? abstain.count : 0,
      votingPower: abstain ? abstain.votingPower : 0,
    });
  }

  const byGroupAggregation = await Vote.aggregate([
    { $match: { proposalId, submittedVote: { $exists: true, $ne: null }, excludedAt: null } },
    {
      $lookup: {
        from: 'usercaches',
        let: { userId: '$userId', ballotId: proposal.ballotId },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [{ $eq: ['$userId', '$$userId'] }, { $eq: ['$ballotId', '$$ballotId'] }],
              },
            },
          },
        ],
        as: 'voterData',
      },
    },
    {
      $addFields: {
        votingPower: {
          $ifNull: [{ $arrayElemAt: ['$voterData.votingPower', 0] }, 1],
        },
        voterGroup: {
          $ifNull: [{ $arrayElemAt: ['$voterData.voterGroup', 0] }, 'default'],
        },
      },
    },
    { $unwind: { path: '$submittedVote', preserveNullAndEmptyArrays: false } },
    {
      $group: {
        _id: { voterGroup: '$voterGroup', voteValue: '$submittedVote' },
        count: { $sum: 1 },
        votingPower: { $sum: '$votingPower' },
      },
    },
  ]);

  let resultsByGroup = {};
  for (const row of byGroupAggregation) {
    const groupKey = row._id.voterGroup;
    if (!resultsByGroup[groupKey]) {
      resultsByGroup[groupKey] = { results: [], totalVotes: 0 };
    }
    const option = proposal.voteOptions.find((o) => o.id == row._id.voteValue);
    const label = option
      ? option.label
      : row._id.voteValue === 'abstain'
        ? 'Abstain'
        : String(row._id.voteValue);
    resultsByGroup[groupKey].results.push({
      id: row._id.voteValue,
      label,
      count: row.count,
      votingPower: row.votingPower,
    });
    resultsByGroup[groupKey].totalVotes += row.count;
  }
  if (proposal.requireAnswer !== true) {
    for (const groupKey of Object.keys(resultsByGroup)) {
      const hasAbstain = resultsByGroup[groupKey].results.some((r) => r.id === 'abstain');
      if (!hasAbstain) {
        const abstainRow = byGroupAggregation.find(
          (r) => r._id.voterGroup === groupKey && r._id.voteValue === 'abstain',
        );
        resultsByGroup[groupKey].results.push({
          id: 'abstain',
          label: 'Abstain',
          count: abstainRow ? abstainRow.count : 0,
          votingPower: abstainRow ? abstainRow.votingPower : 0,
        });
        if (abstainRow) resultsByGroup[groupKey].totalVotes += abstainRow.count;
      }
    }
  }

  if (proposal.voteType === 'choice') {
    for (const group of Object.values(resultsByGroup)) {
      const thresholdResult = computeThresholdResult({
        ballot,
        proposal,
        rows: group.results,
      });
      if (thresholdResult) group.thresholdResult = thresholdResult;
    }
  }

  // yes-no-abstain: per-voter Yes / No / Abstain answers cannot come out of
  // the generic $unwind rows above, so build the rows and the per-group
  // extension from the raw votes through the helper the Hydra-final and
  // certified paths share. Voters without a UserCache row count with power 1
  // in the 'default' group, as in the aggregations above.
  if (proposal.voteType === 'yes-no-abstain') {
    const rawVotes = await Vote.find({
      proposalId,
      submittedAt: { $ne: null },
      excludedAt: null,
    })
      .select('userId vote submittedVote')
      .lean();
    const voterRows = await UserCache.find({
      ballotId: ballot._id,
      userId: { $in: rawVotes.map((v) => v.userId) },
    })
      .select('userId voterGroup votingPower')
      .lean();
    const votersByUserId = new Map(voterRows.map((v) => [v.userId, v]));
    for (const v of rawVotes) {
      if (!votersByUserId.has(v.userId)) {
        votersByUserId.set(v.userId, { userId: v.userId, voterGroup: 'default', votingPower: 1 });
      }
    }
    const derived = deriveYesNoAbstainResults({
      ballot,
      proposal,
      votes: rawVotes.map((v) => ({
        userId: v.userId,
        vote: Array.isArray(v.submittedVote) ? v.submittedVote : v.vote,
      })),
      votersByUserId,
    });
    resultsWithLabels = derived.results;
    resultsByGroup = derived.resultsByGroup;
  }

  // Augment per-group results with scale/ranked sub-objects and
  // ballot-level participation. Pulls the raw Vote rows once and
  // joins against UserCache for voterGroup + votingPower; the
  // existing aggregations above don't expose enough structure for
  // the helpers (which want per-voter rows, not pre-grouped tallies).
  if (
    proposal.voteType === 'scale' ||
    proposal.voteType === 'ranked' ||
    proposal.voteType === 'likert' ||
    proposal.voteType === 'weighted'
  ) {
    const rawVotes = await Vote.find({
      proposalId,
      submittedAt: { $ne: null },
      excludedAt: null,
    })
      .select('userId vote submittedVote')
      .lean();
    const voterIds = rawVotes.map((v) => v.userId);
    const voterRows = await UserCache.find({
      ballotId: ballot._id,
      userId: { $in: voterIds },
    })
      .select('userId voterGroup votingPower')
      .lean();
    const votersByUserId = new Map(voterRows.map((v) => [v.userId, v]));
    const votesForHelpers = rawVotes.map((v) => ({
      userId: v.userId,
      vote: Array.isArray(v.submittedVote) ? v.submittedVote : v.vote,
    }));

    if (proposal.voteType === 'scale') {
      const samplesByGroup = bucketScaleSamplesByGroup(votesForHelpers, votersByUserId);
      for (const [group, samples] of samplesByGroup.entries()) {
        if (!resultsByGroup[group]) continue;
        resultsByGroup[group].scale = computeScaleStats({
          proposal,
          samples,
          voteWeighted: !!ballot.voteWeighted,
        });
      }
    } else if (proposal.voteType === 'ranked') {
      const distByGroup = computeRankedDistribution({
        proposal,
        votes: votesForHelpers,
        votersByUserId,
      });
      for (const [group, dist] of distByGroup.entries()) {
        if (!resultsByGroup[group]) continue;
        resultsByGroup[group].ranked = dist;
      }
    } else if (proposal.voteType === 'likert') {
      const votesByGroup = bucketLikertVotesByGroup(votesForHelpers, votersByUserId);
      for (const [group, groupVotes] of votesByGroup.entries()) {
        if (!resultsByGroup[group]) continue;
        resultsByGroup[group].likert = computeLikertStats({
          proposal,
          votes: groupVotes,
          votersByUserId,
          voteWeighted: !!ballot.voteWeighted,
        });
      }
    } else if (proposal.voteType === 'weighted') {
      const votesByGroup = bucketWeightedVotesByGroup(votesForHelpers, votersByUserId);
      for (const [group, groupVotes] of votesByGroup.entries()) {
        if (!resultsByGroup[group]) continue;
        resultsByGroup[group].weighted = computeWeightedStats({
          proposal,
          votes: groupVotes,
          votersByUserId,
          voteWeighted: !!ballot.voteWeighted,
        });
      }
    }
  }

  const [ballotParticipation, proposalParticipation, participatingAbstainers] = await Promise.all([
    computeBallotParticipation(ballot._id),
    computeProposalParticipation(proposalId, ballot._id),
    computeParticipatingAbstainers(proposalId, ballot._id),
  ]);

  // Reconcile per-group totalVotes with distinct voter counts. The
  // $unwind + $sum:1 aggregation above counts vote *targets*, which
  // over-counts ranked (N rank slots per voter) and budget (M
  // selections per voter). proposalParticipation.voterCount is the
  // canonical distinct-voter count, so use that everywhere
  // totalVotes appears for consistency with the field's name.
  for (const groupKey of Object.keys(resultsByGroup)) {
    const distinct = proposalParticipation.voterCount?.[groupKey];
    if (typeof distinct === 'number') {
      resultsByGroup[groupKey].totalVotes = distinct;
    }
  }

  if (opts.dryRun) {
    console.log(
      `[provisional dry-run] would update proposal ${proposalId} (${ballot.source}); ${resultsWithLabels.length} option rows, ${Object.keys(resultsByGroup).length} group(s)`,
    );
    return 'updated';
  }

  await Result.updateOne(
    { proposalId },
    {
      $set: {
        results: resultsWithLabels,
        resultsByGroup,
        ballotParticipation,
        proposalParticipation,
        participatingAbstainers,
        source: 'provisional',
        ballotSource: ballot.source,
        ballotId: ballot._id,
      },
    },
    { upsert: true },
  );

  console.log(`[provisional] results for proposal ${proposalId} (${ballot.source}) updated`);
  return 'updated';
}

/**
 * Write final results for every proposal under a ballot. Called from the
 * admin /finalize handler after Hydra /finalize returns. Stamps source:
 * "final" and finalizedAt; unconditionally overwrites any provisional
 * tally.
 *
 * @param {string|ObjectId} ballotId
 * @param {Object} [hydraData]  — whatever Hydra /finalize returned
 */
export async function writeFinalResult(ballotId, hydraData = {}) {
  const ballot = await Ballot.findById(ballotId).lean();
  if (!ballot) throw new Error(`Ballot ${ballotId} not found`);

  const proposals = await Question.find({ ballotId }).lean();

  // Fetch /audit/full so we can derive per-proposal tallies from per-voter
  // evidence — matching the provisional-cron shape 1:1. Tolerant of
  // failure: if Hydra is unreachable or returns malformed data we still
  // stamp the provenance fields onto every Result doc so the caller can
  // replay via POST /api/v1/admin/ballots/:id/results/recover.
  let auditFull = null;
  try {
    const client = await forBallot(ballotId);
    auditFull = await client.auditFull();
  } catch (err) {
    const tag =
      err instanceof HydraClientError
        ? `${err.status || ''} ${err.code || ''}`.trim()
        : err.message;
    console.warn(
      `[final] /audit/full fetch failed (${tag}) — provenance will be stamped, tallies deferred to /results/recover`,
    );
  }

  const votersByUserId = auditFull
    ? await buildVotersByUserId(auditFull, ballotId, UserCache)
    : new Map();

  const finalizedAt = new Date();
  for (const proposal of proposals) {
    // Derive from evidence when available; otherwise fall back to whatever
    // the provisional cron last wrote so we don't regress a good tally.
    let derived = null;
    if (auditFull) {
      try {
        derived = deriveProposalTally({
          ballot,
          proposal,
          auditFull,
          votersByUserId,
        });
      } catch (err) {
        console.warn(
          `[final] deriveProposalTally failed for proposal ${proposal._id}: ${err.message}`,
        );
      }
    }
    const provisional = derived ? null : await Result.findOne({ proposalId: proposal._id }).lean();

    await Result.updateOne(
      { proposalId: proposal._id },
      {
        $set: {
          results: derived?.results || provisional?.results || [],
          resultsByGroup: derived?.resultsByGroup || provisional?.resultsByGroup || null,
          ballotParticipation:
            derived?.ballotParticipation || provisional?.ballotParticipation || null,
          proposalParticipation:
            derived?.proposalParticipation || provisional?.proposalParticipation || null,
          participatingAbstainers:
            derived?.participatingAbstainers || provisional?.participatingAbstainers || null,
          source: 'final',
          ballotSource: ballot.source,
          ballotId: ballot._id,
          finalizedAt,
          // Hydra /settle/finalize (and /finalize) return:
          //   { txHash, resultsHash, evidenceDirectoryCid, resultsCid,
          //     evidenceMerkleRoot, totalVoters, excludedVoters, tallies }
          // We persist the provenance subset for auditability — resultsHash
          // and evidenceMerkleRoot are anchored on the (601) datum so
          // auditors can independently verify the pinned artifacts match
          // on-chain. `tallies` is intentionally NOT consumed here: the
          // per-ballot helpers reached via `deriveProposalTally` above
          // are the single source of derivation truth, feeding on the same
          // per-voter evidence Hydra used internally.
          hydraEvidenceCid:
            hydraData?.evidenceDirectoryCid ||
            hydraData?.resultsCid ||
            hydraData?.evidenceCid ||
            null,
          hydraResultsHash: hydraData?.resultsHash || null,
          hydraEvidenceMerkleRoot: hydraData?.evidenceMerkleRoot || null,
          hydraResultsCid: hydraData?.resultsCid || null,
          hydraTotalVoters:
            typeof hydraData?.totalVoters === 'number' ? hydraData.totalVoters : null,
          hydraExcludedVoters: Array.isArray(hydraData?.excludedVoters)
            ? hydraData.excludedVoters
            : [],
        },
      },
      { upsert: true },
    );
    console.log(`[final] results for proposal ${proposal._id} stamped`);
  }
}
