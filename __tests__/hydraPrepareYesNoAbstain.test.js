import { proposalToQuestion } from '../__scripts/scaffold/common/hydraPrepare.js';

function proposal(overrides = {}) {
  return {
    _id: { toString: () => 'q1' },
    title: 'Question',
    summary: 'Pick',
    requireAnswer: false,
    voteType: 'yes-no-abstain',
    voteOptions: [
      { id: 0, label: 'Research' },
      { id: 1, label: 'Tooling' },
    ],
    ...overrides,
  };
}

describe('proposalToQuestion: yes-no-abstain', () => {
  test('maps to the yes-no-abstain method with options and requireAnswer', () => {
    const q = proposalToQuestion(proposal({ requireAnswer: true }));
    expect(q.method).toBe('yes-no-abstain');
    expect(q.options).toEqual([
      { label: 'Research', value: 0 },
      { label: 'Tooling', value: 1 },
    ]);
    expect(q.requireAnswer).toBe(true);
    expect(q).not.toHaveProperty('threshold');
    expect(q).not.toHaveProperty('minSelections');
  });

  test('sends threshold with fixed key order when set', () => {
    const q = proposalToQuestion(
      proposal({ threshold: { denominator: 3, numerator: 2, _id: 'x' } }),
    );
    expect(JSON.stringify(q.threshold)).toBe('{"numerator":2,"denominator":3}');
  });

  test('omits a null or malformed threshold', () => {
    expect(proposalToQuestion(proposal({ threshold: null }))).not.toHaveProperty('threshold');
    expect(
      proposalToQuestion(proposal({ threshold: { numerator: 2, denominator: 2 } })),
    ).not.toHaveProperty('threshold');
  });
});

describe('proposalToQuestion: threshold on choice', () => {
  const choice = (overrides) =>
    proposal({
      voteType: 'choice',
      voteOptions: [
        { id: 1, label: 'Yes' },
        { id: 2, label: 'No' },
      ],
      ...overrides,
    });

  test('binary and single-choice carry the threshold when set', () => {
    const t = { numerator: 1, denominator: 2 };
    expect(proposalToQuestion(choice({ threshold: t }))).toMatchObject({
      method: 'binary',
      threshold: t,
    });
    const three = choice({
      threshold: t,
      voteOptions: [1, 2, 3].map((id) => ({ id, label: `o${id}` })),
    });
    expect(proposalToQuestion(three)).toMatchObject({ method: 'single-choice', threshold: t });
  });

  test('a choice question without a threshold keeps its existing shape', () => {
    const q = proposalToQuestion(choice({}));
    expect(q).not.toHaveProperty('threshold');
    expect(q.method).toBe('binary');
  });

  test.each(['multi-choice', 'weighted', 'ranked'])('never sends a threshold on %s', (voteType) => {
    const q = proposalToQuestion(
      proposal({ voteType, voterBudget: 5, threshold: { numerator: 1, denominator: 2 } }),
    );
    expect(q).not.toHaveProperty('threshold');
  });
});
