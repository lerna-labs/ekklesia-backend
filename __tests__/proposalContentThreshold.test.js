import { buildProposalContentBlob } from '../helper/proposalContent.js';

const ballot = { _id: 'b1', title: 'Ballot' };

function blobFor(overrides) {
  return buildProposalContentBlob(
    {
      _id: 'q1',
      title: 'Question',
      requireAnswer: false,
      voteType: 'yes-no-abstain',
      voteOptions: [{ id: 0, label: 'Research' }],
      ...overrides,
    },
    ballot,
  );
}

describe('voteRules in the proposal content blob', () => {
  test('yes-no-abstain exposes its threshold', () => {
    const blob = blobFor({ threshold: { numerator: 1, denominator: 2 } });
    expect(blob.method).toBe('yes-no-abstain');
    expect(blob.voteRules).toEqual({
      requireAnswer: false,
      threshold: { numerator: 1, denominator: 2 },
    });
  });

  test('choice exposes a threshold only when one is set', () => {
    expect(blobFor({ voteType: 'choice', threshold: null }).voteRules).toEqual({
      requireAnswer: false,
      minSelections: 1,
      maxSelections: 1,
    });
    expect(
      blobFor({ voteType: 'choice', threshold: { numerator: 2, denominator: 3 } }).voteRules
        .threshold,
    ).toEqual({ numerator: 2, denominator: 3 });
  });

  test('other voteTypes never expose a threshold', () => {
    const blob = blobFor({ voteType: 'ranked', threshold: { numerator: 1, denominator: 2 } });
    expect(blob.voteRules).not.toHaveProperty('threshold');
  });
});
