/**
 * Integration test: vote aggregation with voter groups (results + resultsByGroup).
 * Requires MongoDB. Loads .env.development; uses MONGODB_URI_TEST or MONGODB_URI if set,
 * otherwise builds URI from MONGODB_HOST/PORT/DATABASE (with test DB name). Skips suite when no URI can be resolved.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env.development') });

function getMongoUri() {
  if (process.env.MONGODB_URI_TEST || process.env.MONGODB_URI) {
    return process.env.MONGODB_URI_TEST || process.env.MONGODB_URI;
  }
  const database = process.env.MONGODB_DATABASE;
  if (!database) return null;
  const host = process.env.MONGODB_HOST || 'localhost';
  const port = process.env.MONGODB_PORT || '27017';
  const username = process.env.MONGODB_USERNAME;
  const password = process.env.MONGODB_PASSWORD;
  const authSource = process.env.MONGODB_AUTH_SOURCE || 'admin';
  const dbName = process.env.MONGODB_DATABASE_TEST || `${database}_test`;
  let uri = 'mongodb://';
  if (username && password) {
    uri += `${encodeURIComponent(username)}:${encodeURIComponent(password)}@`;
  }
  uri += `${host}:${port}/${dbName}`;
  if (username && password) uri += `?authSource=${authSource}`;
  return uri;
}

import mongoose from 'mongoose';
import { Ballot } from '../schema/Ballot.js';
import { Question } from '../schema/Question.js';
import { Vote } from '../schema/Vote.js';
import { UserCache } from '../schema/UserCache.js';
import { Result } from '../schema/Result.js';
import { aggregateVotes } from '../crons/10minAggregateVotes.js';

const BALLOT_TITLE_PREFIX = 'Test grouped aggregation ';
const mongoUri = getMongoUri();

function makeBallot(title) {
  const now = new Date();
  const later = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return {
    title,
    description: 'Test ballot for grouped aggregation',
    voterType: 'test',
    voterDescription: 'Test voters',
    voteWeighted: true,
    voteFilters: false,
    votePeriodStart: now,
    votePeriodEnd: later,
    proposalPeriodStart: now,
    proposalPeriodEnd: later,
    voteAuthorityId: 'test-authority',
    voteAuthorityAddress: 'addr_test_authority',
    status: 'live',
  };
}

function makeProposal(ballotId, options = {}) {
  const { abstainAllowed = false, voteOptions } = options;
  const defaultOptions = [
    { id: 1, cost: 1, label: 'Yes' },
    { id: 2, cost: 1, label: 'No' },
  ];
  if (abstainAllowed) {
    defaultOptions.push({ id: 'abstain', label: 'Abstain' });
  }
  return {
    ballotId,
    title: 'Test proposal',
    description: 'Test',
    voteType: 'choice',
    voteOptions: voteOptions || defaultOptions,
    // Legacy test helper kept its `abstainAllowed` input; translate to
    // the v2 schema's inverted flag. abstainAllowed=false (the default
    // here) means the question requires an answer.
    requireAnswer: abstainAllowed === false,
  };
}

function makeUserCaches(ballotId, list) {
  return list.map(({ userId, voterGroup, votingPower }) => ({
    ballotId,
    userId,
    voterGroup,
    votingPower,
    validated: true,
  }));
}

// Probe the URI once at suite boot. If the server isn't reachable within a
// short window (e.g. no local Mongo, Docker service name like `mongo` that
// only resolves inside a container), skip the suite and emit a clear
// warning — do not hang the whole test run.
let mongoReady = false;

const runDescribe = mongoUri ? describe : describe.skip;
runDescribe('aggregateVotes grouped results', () => {
  const runId = Date.now();

  beforeAll(async () => {
    if (!mongoUri) return;
    mongoose.set('strictQuery', true);
    try {
      await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 2000 });
      mongoReady = true;
    } catch (err) {
      console.warn(
        `[aggregateVotes.grouped] skipping: MongoDB unreachable at ${mongoUri} (${err.message}). ` +
          `Start a local Mongo (docs repo: 'cd ~/ekklesia/docs && docker compose -f docker-compose.test.yml up -d mongo') ` +
          `or set MONGODB_URI_TEST to a reachable server.`,
      );
    }
  }, 10_000);

  afterAll(async () => {
    if (!mongoReady) return;
    try {
      const ballots = await Ballot.find({
        title: new RegExp('^' + BALLOT_TITLE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + runId),
      }).lean();
      const ballotIds = ballots.map((b) => b._id);
      const proposals = await Question.find({ ballotId: { $in: ballotIds } }).lean();
      const proposalIds = proposals.map((p) => p._id);

      if (proposalIds.length > 0) {
        await Vote.deleteMany({ proposalId: { $in: proposalIds } });
        await Result.deleteMany({ proposalId: { $in: proposalIds } });
      }
      if (ballotIds.length > 0) {
        await UserCache.deleteMany({ ballotId: { $in: ballotIds } });
        await Question.deleteMany({ ballotId: { $in: ballotIds } });
        await Ballot.deleteMany({ _id: { $in: ballotIds } });
      }
    } finally {
      await mongoose.disconnect();
    }
  });

  // Wrapper that skips a test body when Mongo isn't available.
  const maybeTest = (name, fn) =>
    test(name, async () => {
      if (!mongoReady) return;
      await fn();
    });

  maybeTest('two groups (drep/pool): overall and resultsByGroup', async () => {
    const ballot = await Ballot.create(makeBallot(BALLOT_TITLE_PREFIX + runId));
    const proposal = await Question.create(makeProposal(ballot._id, { abstainAllowed: false }));

    const drepVoters = [10, 20, 30, 40, 50].map((power, i) => ({
      userId: `voter-drep-${i + 1}`,
      voterGroup: 'drep',
      votingPower: power,
    }));
    const poolVoters = [1, 2, 3, 4, 5].map((power, i) => ({
      userId: `voter-pool-${i + 1}`,
      voterGroup: 'pool',
      votingPower: power,
    }));
    await UserCache.insertMany(makeUserCaches(ballot._id, [...drepVoters, ...poolVoters]));

    const votes = [
      { userId: 'voter-drep-1', submittedVote: [1], vote: [1] },
      { userId: 'voter-drep-2', submittedVote: [1], vote: [1] },
      { userId: 'voter-drep-3', submittedVote: [1], vote: [1] },
      { userId: 'voter-drep-4', submittedVote: [2], vote: [2] },
      { userId: 'voter-drep-5', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-1', submittedVote: [1], vote: [1] },
      { userId: 'voter-pool-2', submittedVote: [1], vote: [1] },
      { userId: 'voter-pool-3', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-4', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-5', submittedVote: [2], vote: [2] },
    ].map((v) => ({
      ballotId: ballot._id,
      proposalId: proposal._id,
      ...v,
      submittedAt: new Date(),
    }));
    await Vote.insertMany(votes);

    await aggregateVotes();

    const result = await Result.findOne({ proposalId: proposal._id }).lean();
    expect(result).not.toBeNull();
    expect(result.results).toBeDefined();
    const yes = result.results.find((r) => r.id === 1);
    const no = result.results.find((r) => r.id === 2);
    expect(yes).toEqual({ id: 1, label: 'Yes', count: 5, votingPower: 63 });
    expect(no).toEqual({ id: 2, label: 'No', count: 5, votingPower: 102 });

    expect(result.resultsByGroup).toBeDefined();
    const drep = result.resultsByGroup.drep;
    const pool = result.resultsByGroup.pool;
    expect(drep).toBeDefined();
    expect(drep.results).toBeDefined();
    expect(drep.totalVotes).toBe(5);
    expect(drep.results.find((r) => r.id === 1)).toEqual({
      id: 1,
      label: 'Yes',
      count: 3,
      votingPower: 60,
    });
    expect(drep.results.find((r) => r.id === 2)).toEqual({
      id: 2,
      label: 'No',
      count: 2,
      votingPower: 90,
    });

    expect(pool).toBeDefined();
    expect(pool.results).toBeDefined();
    expect(pool.totalVotes).toBe(5);
    expect(pool.results.find((r) => r.id === 1)).toEqual({
      id: 1,
      label: 'Yes',
      count: 2,
      votingPower: 3,
    });
    expect(pool.results.find((r) => r.id === 2)).toEqual({
      id: 2,
      label: 'No',
      count: 3,
      votingPower: 12,
    });
  });

  maybeTest('abstain vote: abstain in results and in drep group', async () => {
    const ballot = await Ballot.create(makeBallot(BALLOT_TITLE_PREFIX + runId + ' abstain'));
    const proposal = await Question.create(makeProposal(ballot._id, { abstainAllowed: true }));

    const drepVoters = [10, 20, 30, 40, 50].map((power, i) => ({
      userId: `voter-drep-${i + 1}`,
      voterGroup: 'drep',
      votingPower: power,
    }));
    const poolVoters = [1, 2, 3, 4, 5].map((power, i) => ({
      userId: `voter-pool-${i + 1}`,
      voterGroup: 'pool',
      votingPower: power,
    }));
    await UserCache.insertMany(makeUserCaches(ballot._id, [...drepVoters, ...poolVoters]));

    const votes = [
      { userId: 'voter-drep-1', submittedVote: ['abstain'], vote: ['abstain'] },
      { userId: 'voter-drep-2', submittedVote: [1], vote: [1] },
      { userId: 'voter-drep-3', submittedVote: [1], vote: [1] },
      { userId: 'voter-drep-4', submittedVote: [2], vote: [2] },
      { userId: 'voter-drep-5', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-1', submittedVote: [1], vote: [1] },
      { userId: 'voter-pool-2', submittedVote: [1], vote: [1] },
      { userId: 'voter-pool-3', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-4', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-5', submittedVote: [2], vote: [2] },
    ].map((v) => ({
      ballotId: ballot._id,
      proposalId: proposal._id,
      ...v,
      submittedAt: new Date(),
    }));
    await Vote.insertMany(votes);

    await aggregateVotes();

    const result = await Result.findOne({ proposalId: proposal._id }).lean();
    expect(result).not.toBeNull();
    const abstain = result.results.find((r) => r.id === 'abstain');
    expect(abstain).toBeDefined();
    expect(abstain.count).toBe(1);
    expect(abstain.votingPower).toBe(10);

    const drep = result.resultsByGroup.drep;
    expect(drep).toBeDefined();
    // totalVotes counts distinct PARTICIPATING voters (non-abstain).
    // 5 drep voters total, 1 abstained → 4 participate.
    expect(drep.totalVotes).toBe(4);
    const drepAbstain = drep.results.find((r) => r.id === 'abstain');
    expect(drepAbstain).toEqual({ id: 'abstain', label: 'Abstain', count: 1, votingPower: 10 });

    const pool = result.resultsByGroup.pool;
    expect(pool).toBeDefined();
    expect(pool.totalVotes).toBe(5);
    const poolAbstain = pool.results.find((r) => r.id === 'abstain');
    expect(poolAbstain).toBeDefined();
    expect(poolAbstain.count).toBe(0);
    expect(poolAbstain.votingPower).toBe(0);

    // proposalParticipation excludes the drep abstainer.
    expect(result.proposalParticipation.voterCount).toEqual({ drep: 4, pool: 5 });
  });

  maybeTest('stake group: voter in stake group appears in stake bucket', async () => {
    const ballot = await Ballot.create(makeBallot(BALLOT_TITLE_PREFIX + runId + ' default'));
    const proposal = await Question.create(makeProposal(ballot._id, { abstainAllowed: false }));

    const drepVoters = [10, 20, 30, 40, 50].map((power, i) => ({
      userId: `voter-drep-${i + 1}`,
      voterGroup: 'drep',
      votingPower: power,
    }));
    const poolVoters = [1, 2, 3, 4, 5].map((power, i) => ({
      userId: `voter-pool-${i + 1}`,
      voterGroup: 'pool',
      votingPower: power,
    }));
    const stakeVoter = { userId: 'voter-stake-1', voterGroup: 'stake', votingPower: 7 };
    await UserCache.insertMany(
      makeUserCaches(ballot._id, [...drepVoters, ...poolVoters, stakeVoter]),
    );

    const votes = [
      { userId: 'voter-drep-1', submittedVote: [1], vote: [1] },
      { userId: 'voter-drep-2', submittedVote: [1], vote: [1] },
      { userId: 'voter-drep-3', submittedVote: [1], vote: [1] },
      { userId: 'voter-drep-4', submittedVote: [2], vote: [2] },
      { userId: 'voter-drep-5', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-1', submittedVote: [1], vote: [1] },
      { userId: 'voter-pool-2', submittedVote: [1], vote: [1] },
      { userId: 'voter-pool-3', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-4', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-5', submittedVote: [2], vote: [2] },
      { userId: 'voter-stake-1', submittedVote: [1], vote: [1] },
    ].map((v) => ({
      ballotId: ballot._id,
      proposalId: proposal._id,
      ...v,
      submittedAt: new Date(),
    }));
    await Vote.insertMany(votes);

    await aggregateVotes();

    const result = await Result.findOne({ proposalId: proposal._id }).lean();
    expect(result).not.toBeNull();
    const yes = result.results.find((r) => r.id === 1);
    const no = result.results.find((r) => r.id === 2);
    expect(yes.count).toBe(6);
    expect(yes.votingPower).toBe(70);
    expect(no.count).toBe(5);
    expect(no.votingPower).toBe(102);

    expect(result.resultsByGroup.stake).toBeDefined();
    const stakeGroup = result.resultsByGroup.stake;
    expect(stakeGroup.totalVotes).toBe(1);
    expect(stakeGroup.results.find((r) => r.id === 1)).toEqual({
      id: 1,
      label: 'Yes',
      count: 1,
      votingPower: 7,
    });

    const drep = result.resultsByGroup.drep;
    expect(drep.results.find((r) => r.id === 1)).toEqual({
      id: 1,
      label: 'Yes',
      count: 3,
      votingPower: 60,
    });
    expect(drep.results.find((r) => r.id === 2)).toEqual({
      id: 2,
      label: 'No',
      count: 2,
      votingPower: 90,
    });
    const pool = result.resultsByGroup.pool;
    expect(pool.results.find((r) => r.id === 1)).toEqual({
      id: 1,
      label: 'Yes',
      count: 2,
      votingPower: 3,
    });
    expect(pool.results.find((r) => r.id === 2)).toEqual({
      id: 2,
      label: 'No',
      count: 3,
      votingPower: 12,
    });
  });

  // Regression guard for the Vote.excludedAt soft-exclusion overlay.
  // Every Vote query that contributes to a results page must filter
  // `excludedAt: null`. This one test covers all five filter sites
  // in `crons/10minAggregateVotes.js` (proposalIds discovery,
  // recent-activity probe, two `Vote.aggregate` pipelines, the
  // `Vote.find` for scale/ranked/likert/weighted) PLUS the participation
  // helpers in `helper/results/ballotParticipation.js` — if any one of
  // them drops the filter clause, an excluded voter resurfaces here.
  //
  // Setup mirrors the "two groups" happy-path test, then flips one
  // drep voter (voter-drep-3 with power 30 voting Yes) to excluded.
  // Expected deltas vs. the happy-path numbers:
  //   overall Yes: count 5→4, power 63→33  (−1, −30)
  //   drep   Yes:  count 3→2, power 60→30  (−1, −30)
  //   drep totalVotes: 5→4
  //   proposalParticipation.voterCount.drep: 5→4
  //   ballotParticipation.voterCount.drep:   5→4
  maybeTest('excluded vote: excludedAt drops the row from every derivation surface', async () => {
    const ballot = await Ballot.create(makeBallot(BALLOT_TITLE_PREFIX + runId + ' excluded'));
    const proposal = await Question.create(makeProposal(ballot._id, { abstainAllowed: false }));

    const drepVoters = [10, 20, 30, 40, 50].map((power, i) => ({
      userId: `voter-drep-excl-${i + 1}`,
      voterGroup: 'drep',
      votingPower: power,
    }));
    const poolVoters = [1, 2, 3, 4, 5].map((power, i) => ({
      userId: `voter-pool-excl-${i + 1}`,
      voterGroup: 'pool',
      votingPower: power,
    }));
    await UserCache.insertMany(makeUserCaches(ballot._id, [...drepVoters, ...poolVoters]));

    const votes = [
      { userId: 'voter-drep-excl-1', submittedVote: [1], vote: [1] },
      { userId: 'voter-drep-excl-2', submittedVote: [1], vote: [1] },
      // voter-drep-excl-3 (Yes, power 30) is operator-flagged below.
      {
        userId: 'voter-drep-excl-3',
        submittedVote: [1],
        vote: [1],
        excludedAt: new Date(),
        excludedReason: 'INELIGIBLE_VALIDATION_MISMATCH',
        excludedBy: 'test-operator',
      },
      { userId: 'voter-drep-excl-4', submittedVote: [2], vote: [2] },
      { userId: 'voter-drep-excl-5', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-excl-1', submittedVote: [1], vote: [1] },
      { userId: 'voter-pool-excl-2', submittedVote: [1], vote: [1] },
      { userId: 'voter-pool-excl-3', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-excl-4', submittedVote: [2], vote: [2] },
      { userId: 'voter-pool-excl-5', submittedVote: [2], vote: [2] },
    ].map((v) => ({
      ballotId: ballot._id,
      proposalId: proposal._id,
      submittedAt: new Date(),
      ...v,
    }));
    await Vote.insertMany(votes);

    await aggregateVotes();

    const result = await Result.findOne({ proposalId: proposal._id }).lean();
    expect(result).not.toBeNull();

    // Overall counts drop the excluded vote (was Yes/power 30).
    const yes = result.results.find((r) => r.id === 1);
    const no = result.results.find((r) => r.id === 2);
    expect(yes).toEqual({ id: 1, label: 'Yes', count: 4, votingPower: 33 });
    expect(no).toEqual({ id: 2, label: 'No', count: 5, votingPower: 102 });

    // Per-group drep totals lose the excluded vote.
    const drep = result.resultsByGroup.drep;
    expect(drep.totalVotes).toBe(4);
    expect(drep.results.find((r) => r.id === 1)).toEqual({
      id: 1,
      label: 'Yes',
      count: 2,
      votingPower: 30,
    });
    expect(drep.results.find((r) => r.id === 2)).toEqual({
      id: 2,
      label: 'No',
      count: 2,
      votingPower: 90,
    });

    // Pool group is unchanged from the happy-path numbers.
    const pool = result.resultsByGroup.pool;
    expect(pool.totalVotes).toBe(5);
    expect(pool.results.find((r) => r.id === 1)).toEqual({
      id: 1,
      label: 'Yes',
      count: 2,
      votingPower: 3,
    });
    expect(pool.results.find((r) => r.id === 2)).toEqual({
      id: 2,
      label: 'No',
      count: 3,
      votingPower: 12,
    });

    // Participation denominators drop the excluded voter too —
    // proves `helper/results/ballotParticipation.js` filters
    // `excludedAt: null` in both the ballot- and proposal-scoped
    // `Vote.distinct` calls.
    expect(result.proposalParticipation.voterCount).toEqual({ drep: 4, pool: 5 });
    expect(result.ballotParticipation.voterCount).toEqual({ drep: 4, pool: 5 });
    expect(result.proposalParticipation.totalVotingPower.drep).toBe(120); // 150 − 30
    expect(result.ballotParticipation.totalVotingPower.drep).toBe(120);
  });
  maybeTest('yes-no-abstain: generic rows plus the yesNoAbstain extension per group', async () => {
    const ballot = await Ballot.create(makeBallot(BALLOT_TITLE_PREFIX + runId + ' yna'));
    const proposal = await Question.create({
      ...makeProposal(ballot._id, {
        voteOptions: [
          { id: 0, label: 'Research' },
          { id: 1, label: 'Tooling' },
        ],
      }),
      voteType: 'yes-no-abstain',
      requireAnswer: false,
      threshold: { numerator: 1, denominator: 2 },
    });
    await UserCache.insertMany(
      makeUserCaches(ballot._id, [
        { userId: 'yna-drep-1', voterGroup: 'drep', votingPower: 10 },
        { userId: 'yna-drep-2', voterGroup: 'drep', votingPower: 20 },
        { userId: 'yna-drep-3', voterGroup: 'drep', votingPower: 30 },
        { userId: 'yna-pool-1', voterGroup: 'pool', votingPower: 5 },
      ]),
    );
    const answers = {
      'yna-drep-1': [
        { option: 0, value: 1 },
        { option: 1, value: 0 },
      ],
      'yna-drep-2': [{ option: 0, value: 1 }],
      'yna-drep-3': ['abstain'],
      'yna-pool-1': [{ option: 0, value: 0 }],
    };
    await Vote.insertMany(
      Object.entries(answers).map(([userId, v]) => ({
        ballotId: ballot._id,
        proposalId: proposal._id,
        userId,
        vote: v,
        submittedVote: v,
        submittedAt: new Date(),
      })),
    );

    await aggregateVotes();

    const result = await Result.findOne({ proposalId: proposal._id }).lean();
    expect(result.results).toEqual([
      { id: 0, label: 'Research', count: 2, votingPower: 30 },
      { id: 1, label: 'Tooling', count: 0, votingPower: 0 },
      { id: 'abstain', label: 'Abstain', count: 1, votingPower: 30 },
    ]);
    const drep = result.resultsByGroup.drep;
    expect(drep.results).toEqual(result.results);
    expect(drep.totalVotes).toBe(2);
    const ext = drep.yesNoAbstain;
    expect(ext.basis).toBe('votingPower');
    expect(ext.threshold).toEqual({ numerator: 1, denominator: 2 });
    expect(ext.answered).toEqual({ count: 3, votingPower: 60 });
    expect(ext.questionAbstain).toEqual({ count: 1, votingPower: 30 });
    expect(ext.options[0].yes).toEqual({ count: 2, votingPower: 30 });
    expect(ext.options[0].abstain).toEqual({ count: 1, votingPower: 30 });
    expect(ext.options[0].thresholdReached).toBe(true);
    expect(ext.options[1].thresholdReached).toBe(false);
    expect(result.resultsByGroup.pool.yesNoAbstain.options[0].thresholdReached).toBe(false);
  });

  maybeTest('choice with a threshold: thresholdResult per group', async () => {
    const ballot = await Ballot.create(makeBallot(BALLOT_TITLE_PREFIX + runId + ' threshold'));
    const proposal = await Question.create({
      ...makeProposal(ballot._id, { abstainAllowed: true }),
      threshold: { numerator: 1, denominator: 2 },
    });
    await UserCache.insertMany(
      makeUserCaches(ballot._id, [
        { userId: 'thr-1', voterGroup: 'drep', votingPower: 10 },
        { userId: 'thr-2', voterGroup: 'drep', votingPower: 10 },
        { userId: 'thr-3', voterGroup: 'drep', votingPower: 100 },
      ]),
    );
    await Vote.insertMany(
      [
        ['thr-1', [1]],
        ['thr-2', [1]],
        ['thr-3', [2]],
      ].map(([userId, v]) => ({
        ballotId: ballot._id,
        proposalId: proposal._id,
        userId,
        vote: v,
        submittedVote: v,
        submittedAt: new Date(),
      })),
    );

    await aggregateVotes();

    const result = await Result.findOne({ proposalId: proposal._id }).lean();
    const tr = result.resultsByGroup.drep.thresholdResult;
    expect(tr.basis).toBe('votingPower');
    expect(tr.threshold).toEqual({ numerator: 1, denominator: 2 });
    expect(tr.options.map((o) => o.thresholdReached)).toEqual([false, true]);
    expect(tr.options[0].share.count).toBeCloseTo(2 / 3);
    expect(tr.options[0].share.votingPower).toBeCloseTo(20 / 120);
  });
});
