import { deriveProposalTally } from '../helper/results/hydraTally.js';
import { deriveYesNoAbstainResults } from '../helper/results/yesNoAbstainStats.js';

// ---------------------------------------------------------------------------
// Minimal fixtures. Ballot is just `{voteWeighted: boolean}`; proposal
// provides the voteType + voteOptions the downstream helpers read.
// ---------------------------------------------------------------------------

function makeAudit(voters) {
  return { voters };
}
function answer(questionId, selection) {
  return { questionId, selection };
}
function answerAbstain(questionId) {
  return { questionId, abstain: true };
}
function voter(id, hrp, answers) {
  return {
    voterId: id,
    credentialHrp: hrp,
    evidence: { specVersion: 'ekklesia/1.0', responderRole: hrp, answers },
  };
}
function voterMeta(userId, voterGroup, votingPower = 1) {
  return [userId, { userId, voterGroup, votingPower }];
}

// ---------------------------------------------------------------------------
// §Acceptance #2 — range {-2, 0, 0, 3, 5} over a -5..5 grid → mean 1.2,
// median 0. Single voter group so resultsByGroup.drep carries the stats.
// ---------------------------------------------------------------------------

describe('deriveProposalTally — range (scale) §Acceptance #2', () => {
  const proposal = {
    _id: 'q-scale',
    voteType: 'scale',
    voteOptions: [
      { id: -5, label: '-5' },
      { id: 5, label: '5' },
    ],
    voteIncrement: 1,
    requireAnswer: false,
  };
  const ballot = { voteWeighted: false };

  test('mean 1.2, median 0 for {-2, 0, 0, 3, 5}', () => {
    const auditFull = makeAudit([
      voter('drep1a', 'drep', [answer('q-scale', [-2])]),
      voter('drep1b', 'drep', [answer('q-scale', [0])]),
      voter('drep1c', 'drep', [answer('q-scale', [0])]),
      voter('drep1d', 'drep', [answer('q-scale', [3])]),
      voter('drep1e', 'drep', [answer('q-scale', [5])]),
    ]);
    const votersByUserId = new Map([
      voterMeta('drep1a', 'drep'),
      voterMeta('drep1b', 'drep'),
      voterMeta('drep1c', 'drep'),
      voterMeta('drep1d', 'drep'),
      voterMeta('drep1e', 'drep'),
    ]);

    const { resultsByGroup, proposalParticipation } = deriveProposalTally({
      ballot,
      proposal,
      auditFull,
      votersByUserId,
    });

    const drep = resultsByGroup.drep;
    expect(drep).toBeDefined();
    expect(drep.scale).toBeDefined();
    expect(drep.scale.stats.count).toBe(5);
    expect(drep.scale.stats.mean).toBeCloseTo(1.2, 10);
    expect(drep.scale.stats.median).toBe(0);
    expect(drep.scale.stats.min).toBe(-2);
    expect(drep.scale.stats.max).toBe(5);
    expect(drep.totalVotes).toBe(5);
    expect(proposalParticipation.voterCount.drep).toBe(5);
  });

  test('abstain rows surface but do not flow into stats.distribution', () => {
    const auditFull = makeAudit([
      voter('drep1a', 'drep', [answer('q-scale', [1])]),
      voter('drep1b', 'drep', [answerAbstain('q-scale')]),
    ]);
    const votersByUserId = new Map([voterMeta('drep1a', 'drep'), voterMeta('drep1b', 'drep')]);
    const { results, resultsByGroup, proposalParticipation } = deriveProposalTally({
      ballot,
      proposal,
      auditFull,
      votersByUserId,
    });
    // Top-level results carries an Abstain row with count=1
    const abstainTop = results.find((r) => r.id === 'abstain');
    expect(abstainTop).toBeDefined();
    expect(abstainTop.count).toBe(1);
    // Per-group stats exclude abstainers
    expect(resultsByGroup.drep.scale.stats.count).toBe(1);
    expect(resultsByGroup.drep.scale.stats.mean).toBe(1);
    // Participation counts only non-abstain voters
    expect(proposalParticipation.voterCount.drep).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Likert — distribution + majority-judgment sanity check.
// ---------------------------------------------------------------------------

describe('deriveProposalTally — likert', () => {
  const proposal = {
    _id: 'q-likert',
    voteType: 'likert',
    voteOptions: [
      { id: 1, label: 'Option A' },
      { id: 2, label: 'Option B' },
    ],
    ratingRange: { min: 1, max: 5, step: 1 },
    requireAnswer: true,
  };
  const ballot = { voteWeighted: false };

  test('per-option distribution + stats land on resultsByGroup.likert', () => {
    const auditFull = makeAudit([
      voter('drep1a', 'drep', [
        answer('q-likert', [
          { option: 1, value: 4 },
          { option: 2, value: 2 },
        ]),
      ]),
      voter('drep1b', 'drep', [
        answer('q-likert', [
          { option: 1, value: 5 },
          { option: 2, value: 3 },
        ]),
      ]),
      voter('drep1c', 'drep', [
        answer('q-likert', [
          { option: 1, value: 3 },
          { option: 2, value: 1 },
        ]),
      ]),
    ]);
    const votersByUserId = new Map([
      voterMeta('drep1a', 'drep'),
      voterMeta('drep1b', 'drep'),
      voterMeta('drep1c', 'drep'),
    ]);
    const { resultsByGroup } = deriveProposalTally({
      ballot,
      proposal,
      auditFull,
      votersByUserId,
    });
    const drep = resultsByGroup.drep;
    expect(drep.likert).toBeDefined();
    expect(drep.likert.ratingRange).toEqual({ min: 1, max: 5, step: 1 });
    expect(drep.likert.options).toHaveLength(2);
    const opt1 = drep.likert.options.find((o) => o.id === 1);
    expect(opt1.stats.count).toBe(3);
    // ratings {4,5,3} → mean 4
    expect(opt1.stats.mean).toBe(4);
    expect(opt1.stats.median).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Weighted — totalPoints per option, mean-per-option sanity check.
// ---------------------------------------------------------------------------

describe('deriveProposalTally — weighted', () => {
  const proposal = {
    _id: 'q-weighted',
    voteType: 'weighted',
    voteOptions: [
      { id: 1, label: 'Option A' },
      { id: 2, label: 'Option B' },
    ],
    voterBudget: 10,
    requireAnswer: false,
  };
  const ballot = { voteWeighted: false };

  test('totalPoints aggregates across ballots', () => {
    const auditFull = makeAudit([
      voter('drep1a', 'drep', [
        answer('q-weighted', [
          { option: 1, value: 7 },
          { option: 2, value: 3 },
        ]),
      ]),
      voter('drep1b', 'drep', [
        answer('q-weighted', [
          { option: 1, value: 5 },
          { option: 2, value: 5 },
        ]),
      ]),
    ]);
    const votersByUserId = new Map([voterMeta('drep1a', 'drep'), voterMeta('drep1b', 'drep')]);
    const { resultsByGroup } = deriveProposalTally({
      ballot,
      proposal,
      auditFull,
      votersByUserId,
    });
    const drep = resultsByGroup.drep;
    expect(drep.weighted).toBeDefined();
    expect(drep.weighted.budget).toBe(10);
    expect(drep.weighted.answeringBallots).toBe(2);
    const opt1 = drep.weighted.results.find((r) => r.option === 1);
    expect(opt1.totalPoints).toBe(12);
    // mean per option = totalPoints / answeringBallots
    expect(opt1.mean).toBeCloseTo(6, 10);
  });
});

// ---------------------------------------------------------------------------
// Ranked — per-rank counts + rankDepth preserved.
// ---------------------------------------------------------------------------

describe('deriveProposalTally — ranked', () => {
  const proposal = {
    _id: 'q-ranked',
    voteType: 'ranked',
    voteOptions: [
      { id: 1, label: 'Option A' },
      { id: 2, label: 'Option B' },
      { id: 3, label: 'Option C' },
    ],
    requireAnswer: true,
  };
  const ballot = { voteWeighted: false };

  test('rows carry per-rank counts', () => {
    const auditFull = makeAudit([
      voter('drep1a', 'drep', [answer('q-ranked', [1, 2, 3])]),
      voter('drep1b', 'drep', [answer('q-ranked', [2, 1, 3])]),
      voter('drep1c', 'drep', [answer('q-ranked', [1, 3, 2])]),
    ]);
    const votersByUserId = new Map([
      voterMeta('drep1a', 'drep'),
      voterMeta('drep1b', 'drep'),
      voterMeta('drep1c', 'drep'),
    ]);
    const { resultsByGroup } = deriveProposalTally({
      ballot,
      proposal,
      auditFull,
      votersByUserId,
    });
    expect(resultsByGroup.drep.ranked).toBeDefined();
    expect(resultsByGroup.drep.ranked.rankDepth).toBe(3);
    const opt1Row = resultsByGroup.drep.ranked.rows.find((r) => r.id === 1);
    expect(opt1Row.counts[0]).toBe(2); // first-pref count for option 1
    expect(opt1Row.counts[1]).toBe(1); // second-pref count for option 1
  });
});

// ---------------------------------------------------------------------------
// participatingAbstainers — the pool ∩ proposal-abstainers intersection used
// by resultsCalculationMode: "participation". An all-abstain voter is NOT in
// the pool, so must not be subtracted; a no-answer voter is "did not vote",
// not an abstainer.
// ---------------------------------------------------------------------------

describe('deriveProposalTally — participatingAbstainers intersection', () => {
  const proposal = {
    _id: 'q-choice',
    voteType: 'choice',
    voteOptions: [
      { id: 1, label: 'Yes' },
      { id: 2, label: 'No' },
    ],
    requireAnswer: false,
  };
  const ballot = { voteWeighted: true };

  test('counts only pool members who abstained on this proposal', () => {
    const auditFull = makeAudit([
      // A: voted Yes here → in pool, not an abstainer here
      voter('A', 'drep', [answer('q-choice', [1])]),
      // B: abstained here but voted on another proposal → in pool, abstainer here
      voter('B', 'drep', [answerAbstain('q-choice'), answer('q-other', [1])]),
      // C: abstained on everything → NOT in pool, must be excluded
      voter('C', 'drep', [answerAbstain('q-choice'), answerAbstain('q-other')]),
      // D: no answer for this proposal → "did not vote", not an abstainer
      voter('D', 'drep', [answer('q-other', [2])]),
    ]);
    const votersByUserId = new Map([
      voterMeta('A', 'drep', 100),
      voterMeta('B', 'drep', 200),
      voterMeta('C', 'drep', 100),
      voterMeta('D', 'drep', 100),
    ]);

    const { ballotParticipation, proposalParticipation, participatingAbstainers } =
      deriveProposalTally({ ballot, proposal, auditFull, votersByUserId });

    // Pool = A, B, D (each cast ≥1 non-abstain somewhere); C excluded.
    expect(ballotParticipation.voterCount.drep).toBe(3);
    expect(ballotParticipation.totalVotingPower.drep).toBe(400);
    // Non-abstain voters on this proposal = A only.
    expect(proposalParticipation.voterCount.drep).toBe(1);
    // Pool ∩ abstainers-on-q-choice = B only (C not in pool, D no answer).
    expect(participatingAbstainers.voterCount.drep).toBe(1);
    expect(participatingAbstainers.totalVotingPower.drep).toBe(200);

    // Denominator the frontend renders in participation mode.
    const denom = ballotParticipation.voterCount.drep - participatingAbstainers.voterCount.drep;
    expect(denom).toBe(2); // A (yes) + D (did-not-vote-here)
  });

  test('empty when the only abstainers never voted anywhere', () => {
    const auditFull = makeAudit([
      voter('A', 'drep', [answer('q-choice', [1])]),
      voter('C', 'drep', [answerAbstain('q-choice')]),
    ]);
    const votersByUserId = new Map([voterMeta('A', 'drep', 100), voterMeta('C', 'drep', 100)]);
    const { participatingAbstainers } = deriveProposalTally({
      ballot,
      proposal,
      auditFull,
      votersByUserId,
    });
    expect(participatingAbstainers.voterCount.drep).toBeUndefined();
    expect(participatingAbstainers).toEqual({ totalVotingPower: {}, voterCount: {} });
  });
});

// ---------------------------------------------------------------------------
// Multi-group reconciliation — totalVotes must be distinct-voter, not unwound.
// ---------------------------------------------------------------------------

describe('deriveProposalTally — group separation + reconciliation', () => {
  const proposal = {
    _id: 'q-choice',
    voteType: 'choice',
    voteOptions: [
      { id: 1, label: 'Yes' },
      { id: 2, label: 'No' },
    ],
    requireAnswer: false,
  };
  const ballot = { voteWeighted: false };

  test('drep and pool groups tracked independently', () => {
    const auditFull = makeAudit([
      voter('drep1a', 'drep', [answer('q-choice', [1])]),
      voter('drep1b', 'drep', [answer('q-choice', [2])]),
      voter('pool1a', 'pool', [answer('q-choice', [1])]),
      voter('pool1b', 'pool', [answer('q-choice', [1])]),
    ]);
    const votersByUserId = new Map([
      voterMeta('drep1a', 'drep', 100),
      voterMeta('drep1b', 'drep', 200),
      voterMeta('pool1a', 'pool', 1),
      voterMeta('pool1b', 'pool', 1),
    ]);
    const { results, resultsByGroup, proposalParticipation } = deriveProposalTally({
      ballot,
      proposal,
      auditFull,
      votersByUserId,
    });
    // Top-level Yes count = 3 across both groups
    const yes = results.find((r) => r.id === 1);
    expect(yes.count).toBe(3);
    expect(yes.votingPower).toBe(100 + 1 + 1); // drep1a + pool1a + pool1b
    // Per-group buckets are isolated
    expect(resultsByGroup.drep.totalVotes).toBe(2);
    expect(resultsByGroup.pool.totalVotes).toBe(2);
    expect(proposalParticipation.voterCount.drep).toBe(2);
    expect(proposalParticipation.voterCount.pool).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// yes-no-abstain and choice thresholds
// ---------------------------------------------------------------------------

describe('deriveProposalTally: yes-no-abstain', () => {
  const proposal = {
    _id: 'q-yna',
    voteType: 'yes-no-abstain',
    requireAnswer: false,
    threshold: { numerator: 1, denominator: 2 },
    voteOptions: [
      { id: 0, label: 'Research' },
      { id: 1, label: 'Tooling' },
    ],
  };
  const ballot = { voteWeighted: true };
  const auditFull = makeAudit([
    voter('drep1a', 'drep', [
      answer('q-yna', [
        { option: 0, value: 1 },
        { option: 1, value: 0 },
      ]),
    ]),
    voter('drep1b', 'drep', [answer('q-yna', [{ option: 0, value: 1 }])]),
    voter('drep1c', 'drep', [answerAbstain('q-yna')]),
    voter('pool1a', 'pool', [
      answer('q-yna', [
        { option: 0, value: 0 },
        { option: 1, value: 2 },
      ]),
    ]),
  ]);
  const votersByUserId = new Map([
    voterMeta('drep1a', 'drep', 10),
    voterMeta('drep1b', 'drep', 20),
    voterMeta('drep1c', 'drep', 30),
    voterMeta('pool1a', 'pool', 5),
  ]);

  test('writes generic rows plus the yesNoAbstain extension per group', () => {
    const { results, resultsByGroup } = deriveProposalTally({
      ballot,
      proposal,
      auditFull,
      votersByUserId,
    });
    expect(results).toEqual([
      { id: 0, label: 'Research', count: 2, votingPower: 30 },
      { id: 1, label: 'Tooling', count: 0, votingPower: 0 },
      { id: 'abstain', label: 'Abstain', count: 1, votingPower: 30 },
    ]);
    const drep = resultsByGroup.drep;
    expect(drep.results).toHaveLength(3);
    // totalVotes is the distinct non-abstain voter count (existing reconciliation).
    expect(drep.totalVotes).toBe(2);
    const ext = drep.yesNoAbstain;
    expect(ext.basis).toBe('votingPower');
    expect(ext.answered).toEqual({ count: 3, votingPower: 60 });
    expect(ext.questionAbstain).toEqual({ count: 1, votingPower: 30 });
    expect(ext.options[0].yes).toEqual({ count: 2, votingPower: 30 });
    expect(ext.options[0].abstain).toEqual({ count: 1, votingPower: 30 });
    expect(ext.options[0].thresholdReached).toBe(true);
    expect(ext.options[1].yesShare).toEqual({ count: 0, votingPower: 0 });
    expect(ext.options[1].thresholdReached).toBe(false);
    expect(resultsByGroup.pool.yesNoAbstain.options[0].thresholdReached).toBe(false);
    expect(resultsByGroup.pool.thresholdResult).toBeUndefined();
  });

  test('final tally equals the provisional computation for the same votes', () => {
    const final = deriveProposalTally({ ballot, proposal, auditFull, votersByUserId });
    // The provisional cron feeds Vote rows (submittedVote) through the same helper.
    const rows = [
      {
        userId: 'drep1a',
        vote: [
          { option: 0, value: 1 },
          { option: 1, value: 0 },
        ],
      },
      { userId: 'drep1b', vote: [{ option: 0, value: 1 }] },
      { userId: 'drep1c', vote: ['abstain'] },
      {
        userId: 'pool1a',
        vote: [
          { option: 0, value: 0 },
          { option: 1, value: 2 },
        ],
      },
    ];
    const provisional = deriveYesNoAbstainResults({
      ballot,
      proposal,
      votes: rows,
      votersByUserId,
    });
    expect(final.results).toEqual(provisional.results);
    for (const g of Object.keys(provisional.resultsByGroup)) {
      expect(final.resultsByGroup[g].results).toEqual(provisional.resultsByGroup[g].results);
      expect(final.resultsByGroup[g].yesNoAbstain).toEqual(
        provisional.resultsByGroup[g].yesNoAbstain,
      );
    }
  });
});

describe('deriveProposalTally: choice threshold', () => {
  const base = {
    _id: 'q-ch',
    voteType: 'choice',
    requireAnswer: false,
    voteOptions: [
      { id: 1, label: 'Yes' },
      { id: 2, label: 'No' },
    ],
  };
  const auditFull = makeAudit([
    voter('d1', 'drep', [answer('q-ch', [1])]),
    voter('d2', 'drep', [answer('q-ch', [1])]),
    voter('d3', 'drep', [answer('q-ch', [2])]),
    voter('d4', 'drep', [answerAbstain('q-ch')]),
  ]);
  const votersByUserId = new Map([
    voterMeta('d1', 'drep', 1),
    voterMeta('d2', 'drep', 1),
    voterMeta('d3', 'drep', 10),
    voterMeta('d4', 'drep', 1),
  ]);

  test('adds thresholdResult to each group when a threshold is set', () => {
    const proposal = { ...base, threshold: { numerator: 1, denominator: 2 } };
    const { resultsByGroup } = deriveProposalTally({
      ballot: { voteWeighted: false },
      proposal,
      auditFull,
      votersByUserId,
    });
    const tr = resultsByGroup.drep.thresholdResult;
    expect(tr.basis).toBe('count');
    expect(tr.options[0]).toEqual({
      id: 1,
      label: 'Yes',
      share: { count: 2 / 3, votingPower: 2 / 12 },
      thresholdReached: true,
    });
    expect(tr.options[1].thresholdReached).toBe(false);
    const weighted = deriveProposalTally({
      ballot: { voteWeighted: true },
      proposal,
      auditFull,
      votersByUserId,
    });
    expect(
      weighted.resultsByGroup.drep.thresholdResult.options.map((o) => o.thresholdReached),
    ).toEqual([false, true]);
  });

  test('leaves the group shape unchanged without a threshold', () => {
    const { resultsByGroup } = deriveProposalTally({
      ballot: { voteWeighted: false },
      proposal: { ...base, threshold: null },
      auditFull,
      votersByUserId,
    });
    expect(Object.keys(resultsByGroup.drep).sort()).toEqual(['results', 'totalVotes']);
  });
});
