import {
  computeThresholdResult,
  deriveYesNoAbstainResults,
  exceedsThreshold,
  normalizeThreshold,
} from '../helper/results/yesNoAbstainStats.js';

const proposal = {
  _id: 'q1',
  voteType: 'yes-no-abstain',
  requireAnswer: false,
  threshold: null,
  voteOptions: [
    { id: 0, label: 'Research' },
    { id: 1, label: 'Tooling' },
  ],
};

const yes = (option) => ({ option, value: 1 });
const no = (option) => ({ option, value: 0 });
const abs = (option) => ({ option, value: 2 });

function metaMap(rows) {
  return new Map(
    rows.map(([userId, voterGroup, votingPower]) => [userId, { userId, voterGroup, votingPower }]),
  );
}

function derive(votes, voters, { p = proposal, ballot = { voteWeighted: false } } = {}) {
  return deriveYesNoAbstainResults({ ballot, proposal: p, votes, votersByUserId: metaMap(voters) });
}

describe('normalizeThreshold', () => {
  test('keeps a well-formed fraction with fixed key order', () => {
    expect(Object.keys(normalizeThreshold({ denominator: 3, numerator: 2, extra: 1 }))).toEqual([
      'numerator',
      'denominator',
    ]);
  });

  test.each([
    [null],
    [undefined],
    [{ numerator: 1 }],
    [{ numerator: 1.5, denominator: 2 }],
    [{ numerator: 1, denominator: 0 }],
    [{ numerator: 2, denominator: 2 }],
    [{ numerator: -1, denominator: 2 }],
  ])('rejects %j', (t) => {
    expect(normalizeThreshold(t)).toBeNull();
  });
});

describe('exceedsThreshold', () => {
  const half = { numerator: 1, denominator: 2 };

  test('is strictly above: exactly at the threshold fails', () => {
    expect(exceedsThreshold(1, 2, half)).toBe(false);
    expect(exceedsThreshold(2, 3, half)).toBe(true);
  });

  test('a zero total never passes', () => {
    expect(exceedsThreshold(1, 0, { numerator: 0, denominator: 1 })).toBe(false);
  });

  test('uses exact integer arithmetic beyond 2^53', () => {
    const t = { numerator: 1, denominator: 3 };
    // 3 * part is 2^53 + 1: Number arithmetic rounds it to 2^53 and says false.
    expect(exceedsThreshold(3_002_399_751_580_331, 9_007_199_254_740_992, t)).toBe(true);
    // Exactly one third is not strictly above.
    expect(exceedsThreshold(3_002_399_751_580_330, 9_007_199_254_740_990, t)).toBe(false);
  });
});

describe('deriveYesNoAbstainResults', () => {
  test('counts Yes, No and Abstain per option with power, skipped options count nowhere', () => {
    const { results, resultsByGroup } = derive(
      [
        { userId: 'a', vote: [yes(0), no(1)] },
        { userId: 'b', vote: [yes(0), abs(1)] },
        { userId: 'c', vote: [no(0)] },
      ],
      [
        ['a', 'drep', 10],
        ['b', 'drep', 20],
        ['c', 'drep', 30],
      ],
    );
    const ext = resultsByGroup.drep.yesNoAbstain;
    const research = ext.options.find((o) => o.id === 0);
    const tooling = ext.options.find((o) => o.id === 1);
    expect(research.yes).toEqual({ count: 2, votingPower: 30 });
    expect(research.no).toEqual({ count: 1, votingPower: 30 });
    expect(research.abstain).toEqual({ count: 0, votingPower: 0 });
    expect(tooling.yes).toEqual({ count: 0, votingPower: 0 });
    expect(tooling.no).toEqual({ count: 1, votingPower: 10 });
    expect(tooling.abstain).toEqual({ count: 1, votingPower: 20 });
    expect(ext.answered).toEqual({ count: 3, votingPower: 60 });
    expect(ext.questionAbstain).toEqual({ count: 0, votingPower: 0 });
    expect(results).toEqual([
      { id: 0, label: 'Research', count: 2, votingPower: 30 },
      { id: 1, label: 'Tooling', count: 0, votingPower: 0 },
      { id: 'abstain', label: 'Abstain', count: 0, votingPower: 0 },
    ]);
    expect(resultsByGroup.drep.results).toEqual(results);
    expect(resultsByGroup.drep.totalVotes).toBe(3);
  });

  test('whole-question abstain folds into each option Abstain and the abstain row', () => {
    const { results, resultsByGroup } = derive(
      [
        { userId: 'a', vote: ['abstain'] },
        { userId: 'b', vote: [yes(0)] },
      ],
      [
        ['a', 'pool', 5],
        ['b', 'pool', 7],
      ],
    );
    const ext = resultsByGroup.pool.yesNoAbstain;
    expect(ext.questionAbstain).toEqual({ count: 1, votingPower: 5 });
    expect(ext.answered).toEqual({ count: 2, votingPower: 12 });
    for (const o of ext.options) expect(o.abstain).toEqual({ count: 1, votingPower: 5 });
    expect(results.find((r) => r.id === 'abstain')).toEqual({
      id: 'abstain',
      label: 'Abstain',
      count: 1,
      votingPower: 5,
    });
    expect(ext.options.find((o) => o.id === 0).yesShare.count).toBe(1);
  });

  test('no abstain row when requireAnswer is set', () => {
    const { results } = derive([{ userId: 'a', vote: [yes(0)] }], [['a', 'drep', 1]], {
      p: { ...proposal, requireAnswer: true },
    });
    expect(results.find((r) => r.id === 'abstain')).toBeUndefined();
  });

  test('yesShare is null when Yes plus No is 0', () => {
    const { resultsByGroup } = derive([{ userId: 'a', vote: [abs(0)] }], [['a', 'drep', 4]]);
    const research = resultsByGroup.drep.yesNoAbstain.options.find((o) => o.id === 0);
    expect(research.yesShare).toEqual({ count: null, votingPower: null });
    expect(research.thresholdReached).toBeNull();
  });

  test('thresholdReached is false when Yes plus No is 0 and a threshold is set', () => {
    const p = { ...proposal, threshold: { numerator: 0, denominator: 1 } };
    const { resultsByGroup } = derive([{ userId: 'a', vote: [abs(0)] }], [['a', 'drep', 4]], { p });
    expect(resultsByGroup.drep.yesNoAbstain.options[0].thresholdReached).toBe(false);
  });

  test('threshold is strictly above, evaluated per option on headcount when unweighted', () => {
    const p = { ...proposal, threshold: { numerator: 1, denominator: 2 } };
    const { resultsByGroup } = derive(
      [
        { userId: 'a', vote: [yes(0), yes(1)] },
        { userId: 'b', vote: [no(0), yes(1)] },
        { userId: 'c', vote: [yes(0), no(1)] },
      ],
      [
        ['a', 'drep', 1],
        ['b', 'drep', 1000],
        ['c', 'drep', 1],
      ],
      { p },
    );
    const ext = resultsByGroup.drep.yesNoAbstain;
    expect(ext.basis).toBe('count');
    expect(ext.threshold).toEqual({ numerator: 1, denominator: 2 });
    // Headcount: Research 2 Yes, 1 No and Tooling 2 Yes, 1 No, both 2/3 > 1/2.
    // On power Research would be 2/1002 and fail, so this proves the count basis.
    expect(ext.options.map((o) => o.thresholdReached)).toEqual([true, true]);

    const exact = derive(
      [
        { userId: 'a', vote: [yes(0)] },
        { userId: 'b', vote: [no(0)] },
      ],
      [
        ['a', 'drep', 1],
        ['b', 'drep', 1],
      ],
      { p },
    );
    // Exactly 1/2 is not above 1/2.
    expect(exact.resultsByGroup.drep.yesNoAbstain.options[0].thresholdReached).toBe(false);
  });

  test('weighted ballots evaluate on voting power', () => {
    const p = { ...proposal, threshold: { numerator: 1, denominator: 2 } };
    const { resultsByGroup } = derive(
      [
        { userId: 'a', vote: [yes(0)] },
        { userId: 'b', vote: [no(0)] },
        { userId: 'c', vote: [no(0)] },
      ],
      [
        ['a', 'drep', 100],
        ['b', 'drep', 40],
        ['c', 'drep', 40],
      ],
      { p, ballot: { voteWeighted: true } },
    );
    const ext = resultsByGroup.drep.yesNoAbstain;
    expect(ext.basis).toBe('votingPower');
    const research = ext.options[0];
    expect(research.yesShare.count).toBeCloseTo(1 / 3);
    expect(research.yesShare.votingPower).toBeCloseTo(100 / 180);
    // 1/3 of voters but 100 of 180 power: passes on power only.
    expect(research.thresholdReached).toBe(true);
  });

  test('a lovelace-sized total does not lose precision in the verdict', () => {
    const p = { ...proposal, threshold: { numerator: 1, denominator: 3 } };
    const { resultsByGroup } = derive(
      [
        { userId: 'a', vote: [yes(0)] },
        { userId: 'b', vote: [no(0)] },
      ],
      [
        ['a', 'drep', 3_002_399_751_580_331],
        ['b', 'drep', 6_004_799_503_160_661],
      ],
      { p, ballot: { voteWeighted: true } },
    );
    // Yes + No is exactly 2^53 and 3 * Yes is 2^53 + 1: above one third.
    expect(resultsByGroup.drep.yesNoAbstain.options[0].thresholdReached).toBe(true);
  });

  test('groups are separate and top-level results sum them', () => {
    const { results, resultsByGroup } = derive(
      [
        { userId: 'a', vote: [yes(0)] },
        { userId: 'b', vote: [yes(0)] },
        { userId: 'c', vote: [no(0)] },
      ],
      [
        ['a', 'drep', 10],
        ['b', 'pool', 3],
        ['c', 'pool', 4],
      ],
    );
    expect(Object.keys(resultsByGroup).sort()).toEqual(['drep', 'pool']);
    expect(resultsByGroup.pool.yesNoAbstain.options[0].yes).toEqual({ count: 1, votingPower: 3 });
    expect(results[0]).toEqual({ id: 0, label: 'Research', count: 2, votingPower: 13 });
  });

  test('voters without a mapping are skipped; a missing voterGroup falls back to default', () => {
    const { resultsByGroup } = derive(
      [
        { userId: 'a', vote: [yes(0)] },
        { userId: 'ghost', vote: [yes(0)] },
      ],
      [['a', undefined, 2]],
    );
    expect(Object.keys(resultsByGroup)).toEqual(['default']);
    expect(resultsByGroup.default.yesNoAbstain.answered.count).toBe(1);
  });

  test('duplicate options, undeclared options and unknown codes are ignored', () => {
    const { resultsByGroup } = derive(
      [{ userId: 'a', vote: [yes(0), no(0), yes(9), { option: 1, value: 7 }] }],
      [['a', 'drep', 1]],
    );
    const ext = resultsByGroup.drep.yesNoAbstain;
    expect(ext.options[0].yes.count).toBe(1);
    expect(ext.options[0].no.count).toBe(0);
    expect(ext.options[1]).toMatchObject({
      yes: { count: 0 },
      no: { count: 0 },
      abstain: { count: 0 },
    });
  });

  test('a vote with no usable answer is not counted as answered', () => {
    const { resultsByGroup } = derive([{ userId: 'a', vote: [yes(9)] }], [['a', 'drep', 1]]);
    expect(resultsByGroup).toEqual({});
  });
});

describe('computeThresholdResult (choice)', () => {
  const choice = {
    voteType: 'choice',
    requireAnswer: false,
    threshold: { numerator: 1, denominator: 2 },
    voteOptions: [
      { id: 1, label: 'Yes' },
      { id: 2, label: 'No' },
    ],
  };

  test('is null without a threshold or for another voteType', () => {
    const rows = [{ id: 1, count: 1, votingPower: 1 }];
    expect(
      computeThresholdResult({ ballot: {}, proposal: { ...choice, threshold: null }, rows }),
    ).toBeNull();
    expect(
      computeThresholdResult({ ballot: {}, proposal: { ...choice, voteType: 'ranked' }, rows }),
    ).toBeNull();
  });

  test('shares exclude the Abstain row and the verdict is strictly above', () => {
    const rows = [
      { id: 1, label: 'Yes', count: 2, votingPower: 20 },
      { id: 2, label: 'No', count: 2, votingPower: 60 },
      { id: 'abstain', label: 'Abstain', count: 50, votingPower: 500 },
    ];
    const r = computeThresholdResult({ ballot: { voteWeighted: false }, proposal: choice, rows });
    expect(r.basis).toBe('count');
    expect(r.threshold).toEqual({ numerator: 1, denominator: 2 });
    expect(r.options[0]).toEqual({
      id: 1,
      label: 'Yes',
      share: { count: 0.5, votingPower: 0.25 },
      thresholdReached: false,
    });
    const weighted = computeThresholdResult({
      ballot: { voteWeighted: true },
      proposal: choice,
      rows,
    });
    expect(weighted.basis).toBe('votingPower');
    expect(weighted.options.map((o) => o.thresholdReached)).toEqual([false, true]);
  });

  test('an empty tally gives null shares and no pass', () => {
    const r = computeThresholdResult({ ballot: {}, proposal: choice, rows: [] });
    expect(r.options.map((o) => o.share)).toEqual([
      { count: null, votingPower: null },
      { count: null, votingPower: null },
    ]);
    expect(r.options.map((o) => o.thresholdReached)).toEqual([false, false]);
  });
});
