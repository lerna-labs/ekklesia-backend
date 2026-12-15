import { buildProposalDoc } from '../helper/compiledBallot/writer.js';

const BALLOT_ID = 'ballot-1';

function proposal(overrides = {}) {
  return {
    title: 'Question',
    voteType: 'choice',
    voteOptions: [
      { id: 1, label: 'Yes' },
      { id: 2, label: 'No' },
    ],
    ...overrides,
  };
}

describe('buildProposalDoc', () => {
  test('copies threshold, ratingRange, minSelections and maxSelections', () => {
    const doc = buildProposalDoc(
      proposal({
        voteType: 'multi-choice',
        minSelections: 2,
        maxSelections: 3,
        ratingRange: { min: 0, max: 10, step: 5 },
        threshold: { numerator: 2, denominator: 3 },
      }),
      BALLOT_ID,
    );
    expect(doc.minSelections).toBe(2);
    expect(doc.maxSelections).toBe(3);
    expect(doc.ratingRange).toEqual({ min: 0, max: 10, step: 5 });
    expect(doc.threshold).toEqual({ numerator: 2, denominator: 3 });
  });

  test('defaults the four fields to null when the payload omits them', () => {
    const doc = buildProposalDoc(proposal(), BALLOT_ID);
    expect(doc.minSelections).toBeNull();
    expect(doc.maxSelections).toBeNull();
    expect(doc.ratingRange).toBeNull();
    expect(doc.threshold).toBeNull();
  });

  test('carries a yes-no-abstain question', () => {
    const doc = buildProposalDoc(
      proposal({
        voteType: 'yes-no-abstain',
        voteOptions: [{ id: 0, label: 'Research' }],
        threshold: { numerator: 1, denominator: 2 },
      }),
      BALLOT_ID,
    );
    expect(doc.voteType).toBe('yes-no-abstain');
    expect(doc.voteOptions).toEqual([{ id: 0, label: 'Research' }]);
  });
});
