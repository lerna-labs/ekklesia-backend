// Per-option Yes / No / Abstain aggregation for `yes-no-abstain` questions,
// plus the threshold verdict shared with `choice` questions.
//
// One implementation feeds the provisional cron (Vote rows), the Hydra-final
// derivation (`hydraTally.js`, evidence) and certification (which reuses
// `deriveProposalTally`), so the three paths agree for the same votes.
//
// Vote shape per voter: `{option, value}[]` with value 0 = No, 1 = Yes,
// 2 = Abstain, or `['abstain']` for a whole-question abstain. Options a voter
// left out count neither way. A whole-question abstainer counts as Abstain on
// every option (outside the Yes/No ratio) and once as having declined the
// question.
//
// Threshold rule: an option passes when its share of those who took a side is
// strictly above numerator/denominator. The comparison is integer
// cross-multiplication in BigInt, because a lovelace total times a
// denominator can pass 2^53.

export const YES_NO_ABSTAIN_CODES = Object.freeze({ NO: 0, YES: 1, ABSTAIN: 2 });

/**
 * Return `{numerator, denominator}` (that key order) when `t` is a well-formed
 * threshold, otherwise null.
 */
export function normalizeThreshold(t) {
  if (!t || typeof t !== 'object') return null;
  const { numerator, denominator } = t;
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator)) return null;
  if (denominator < 1 || numerator < 0 || numerator >= denominator) return null;
  return { numerator, denominator };
}

/** 'votingPower' on a weighted ballot, otherwise 'count'. */
export function thresholdBasis(ballot) {
  return ballot?.voteWeighted ? 'votingPower' : 'count';
}

function toBig(n) {
  const x = Number(n);
  return Number.isFinite(x) ? BigInt(Math.round(x)) : 0n;
}

/**
 * True when `part / total` is strictly above the threshold. False when
 * `total` is not positive.
 */
export function exceedsThreshold(part, total, threshold) {
  const t = toBig(total);
  if (t <= 0n) return false;
  return toBig(part) * BigInt(threshold.denominator) > BigInt(threshold.numerator) * t;
}

function ratio(part, total) {
  return total > 0 ? part / total : null;
}

function powerOf(meta) {
  return typeof meta?.votingPower === 'number' ? meta.votingPower : 1;
}

function declaredOptions(proposal) {
  return (proposal.voteOptions || []).filter((o) => o.id !== 'abstain');
}

function emptyTally() {
  return { count: 0, votingPower: 0 };
}

function addTo(tally, power) {
  tally.count += 1;
  tally.votingPower += power;
}

/**
 * Threshold verdict for a `choice` question's group. Each option's share is
 * its count (or power) over the sum of all declared options, the Abstain row
 * excluded. Returns null when the question is not a `choice` question or has
 * no threshold.
 *
 * @param {object} args
 * @param {object} args.ballot
 * @param {object} args.proposal
 * @param {Array<{id, count, votingPower}>} args.rows  group `results` rows
 */
export function computeThresholdResult({ ballot, proposal, rows }) {
  if (proposal?.voteType !== 'choice') return null;
  const threshold = normalizeThreshold(proposal.threshold);
  if (!threshold) return null;
  const basis = thresholdBasis(ballot);
  const options = declaredOptions(proposal);
  const byId = new Map((rows || []).map((r) => [String(r.id), r]));
  const hits = options.map((o) => byId.get(String(o.id)));
  let sumCount = 0;
  let sumPower = 0;
  for (const h of hits) {
    sumCount += h?.count || 0;
    sumPower += h?.votingPower || 0;
  }
  const sum = basis === 'votingPower' ? sumPower : sumCount;
  return {
    basis,
    threshold,
    options: options.map((o, i) => {
      const count = hits[i]?.count || 0;
      const power = hits[i]?.votingPower || 0;
      return {
        id: o.id,
        label: o.label,
        share: { count: ratio(count, sumCount), votingPower: ratio(power, sumPower) },
        thresholdReached: exceedsThreshold(basis === 'votingPower' ? power : count, sum, threshold),
      };
    }),
  };
}

/**
 * Classify one voter's stored vote. Returns `{abstain: true}`, or
 * `{answers: Map<optionId, code>}` of the valid entries (first entry per
 * option wins; undeclared options and unknown codes are ignored), or null
 * when the vote carries no usable answer.
 */
function classifyVote(vote, optionIds) {
  if (!Array.isArray(vote) || vote.length === 0) return null;
  if (vote[0] === 'abstain') return { abstain: true };
  const answers = new Map();
  for (const e of vote) {
    if (!e || typeof e !== 'object') continue;
    const option = Number(e.option);
    if (!optionIds.has(option) || answers.has(option)) continue;
    if (
      e.value !== YES_NO_ABSTAIN_CODES.NO &&
      e.value !== YES_NO_ABSTAIN_CODES.YES &&
      e.value !== YES_NO_ABSTAIN_CODES.ABSTAIN
    ) {
      continue;
    }
    answers.set(option, e.value);
  }
  return answers.size > 0 ? { answers } : null;
}

function newGroupBucket(options) {
  return {
    answered: emptyTally(),
    questionAbstain: emptyTally(),
    options: options.map((o) => ({
      id: o.id,
      label: o.label,
      yes: emptyTally(),
      no: emptyTally(),
      abstain: emptyTally(),
    })),
  };
}

function finishGroup({ bucket, proposal, ballot, threshold }) {
  const basis = thresholdBasis(ballot);
  const options = bucket.options.map((o) => {
    const sidesCount = o.yes.count + o.no.count;
    const sidesPower = o.yes.votingPower + o.no.votingPower;
    const basisYes = basis === 'votingPower' ? o.yes.votingPower : o.yes.count;
    const basisSides = basis === 'votingPower' ? sidesPower : sidesCount;
    return {
      id: o.id,
      label: o.label,
      yes: o.yes,
      no: o.no,
      abstain: o.abstain,
      yesShare: {
        count: ratio(o.yes.count, sidesCount),
        votingPower: ratio(o.yes.votingPower, sidesPower),
      },
      thresholdReached: threshold ? exceedsThreshold(basisYes, basisSides, threshold) : null,
    };
  });
  const rows = options.map((o) => ({
    id: o.id,
    label: o.label,
    count: o.yes.count,
    votingPower: o.yes.votingPower,
  }));
  if (proposal.requireAnswer !== true) {
    rows.push({
      id: 'abstain',
      label: 'Abstain',
      count: bucket.questionAbstain.count,
      votingPower: bucket.questionAbstain.votingPower,
    });
  }
  return {
    rows,
    ext: {
      basis,
      threshold,
      answered: bucket.answered,
      questionAbstain: bucket.questionAbstain,
      options,
    },
  };
}

/**
 * Build `Result.results` and `Result.resultsByGroup` for a yes-no-abstain
 * question. `results` rows carry the Yes tally per option plus an Abstain row
 * of whole-question abstainers (unless `requireAnswer`), the same generic row
 * shape every other method writes. Each group gains the `yesNoAbstain`
 * extension.
 *
 * @param {object} args
 * @param {object} args.ballot
 * @param {object} args.proposal
 * @param {{userId: string, vote: Array}[]} args.votes
 * @param {Map<string, {voterGroup: string, votingPower: number}>} args.votersByUserId
 *   voters missing from the map are skipped
 * @returns {{results: Array, resultsByGroup: object}}
 */
export function deriveYesNoAbstainResults({ ballot, proposal, votes, votersByUserId }) {
  const options = declaredOptions(proposal);
  const optionIds = new Set(options.map((o) => Number(o.id)));
  const threshold = normalizeThreshold(proposal.threshold);
  const buckets = new Map();
  for (const row of votes) {
    const meta = votersByUserId.get(row.userId);
    if (!meta) continue;
    const cls = classifyVote(row.vote, optionIds);
    if (!cls) continue;
    const group = meta.voterGroup || 'default';
    let bucket = buckets.get(group);
    if (!bucket) {
      bucket = newGroupBucket(options);
      buckets.set(group, bucket);
    }
    const power = powerOf(meta);
    addTo(bucket.answered, power);
    if (cls.abstain) {
      addTo(bucket.questionAbstain, power);
      for (const o of bucket.options) addTo(o.abstain, power);
      continue;
    }
    for (const o of bucket.options) {
      const code = cls.answers.get(Number(o.id));
      if (code === YES_NO_ABSTAIN_CODES.YES) addTo(o.yes, power);
      else if (code === YES_NO_ABSTAIN_CODES.NO) addTo(o.no, power);
      else if (code === YES_NO_ABSTAIN_CODES.ABSTAIN) addTo(o.abstain, power);
    }
  }

  const resultsByGroup = {};
  const total = new Map();
  let abstainTotal = emptyTally();
  for (const [group, bucket] of buckets.entries()) {
    const { rows, ext } = finishGroup({ bucket, proposal, ballot, threshold });
    resultsByGroup[group] = { results: rows, totalVotes: bucket.answered.count, yesNoAbstain: ext };
    for (const r of rows) {
      if (r.id === 'abstain') continue;
      const t = total.get(r.id) || emptyTally();
      t.count += r.count;
      t.votingPower += r.votingPower;
      total.set(r.id, t);
    }
    abstainTotal.count += bucket.questionAbstain.count;
    abstainTotal.votingPower += bucket.questionAbstain.votingPower;
  }
  const results = options.map((o) => ({
    id: o.id,
    label: o.label,
    count: total.get(o.id)?.count || 0,
    votingPower: total.get(o.id)?.votingPower || 0,
  }));
  if (proposal.requireAnswer !== true) {
    results.push({
      id: 'abstain',
      label: 'Abstain',
      count: abstainTotal.count,
      votingPower: abstainTotal.votingPower,
    });
  }
  return { results, resultsByGroup };
}
