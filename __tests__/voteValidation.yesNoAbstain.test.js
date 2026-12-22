import { validateVoteSelections, VoteValidationError } from '../helper/voteValidation.js';

const QID = 'q1';

function proposal(overrides = {}) {
  return {
    _id: QID,
    voteType: 'yes-no-abstain',
    requireAnswer: false,
    voteOptions: [
      { id: 0, label: 'Research' },
      { id: 1, label: 'Tooling' },
      { id: 2, label: 'Outreach' },
    ],
    ...overrides,
  };
}

function check(selection, p = proposal()) {
  return validateVoteSelections([{ questionId: QID, selection }], [p]);
}

function expectRefused(selection, p, pattern) {
  let caught;
  try {
    check(selection, p);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(VoteValidationError);
  if (pattern) expect(caught.message).toMatch(pattern);
}

describe('validateVoteSelections: yes-no-abstain', () => {
  test('accepts Yes, No and Abstain entries on declared options', () => {
    expect(() =>
      check([
        { option: 0, value: 1 },
        { option: 1, value: 0 },
        { option: 2, value: 2 },
      ]),
    ).not.toThrow();
  });

  test('allows skipping options', () => {
    expect(() => check([{ option: 1, value: 1 }])).not.toThrow();
  });

  test('accepts option id 0', () => {
    expect(() => check([{ option: 0, value: 0 }])).not.toThrow();
  });

  test('refuses an empty selection', () => {
    expectRefused([], undefined, /at least one/);
  });

  test('refuses an undeclared option', () => {
    expectRefused([{ option: 9, value: 1 }], undefined, /not in voteOptions/);
  });

  test('refuses two entries for the same option', () => {
    expectRefused(
      [
        { option: 1, value: 1 },
        { option: 1, value: 0 },
      ],
      undefined,
      /duplicate/,
    );
  });

  test('refuses a value outside 0, 1, 2', () => {
    expectRefused([{ option: 1, value: 3 }], undefined, /0 \(No\), 1 \(Yes\) or 2/);
    expectRefused([{ option: 1, value: -1 }]);
    expectRefused([{ option: 1, value: 1.5 }]);
  });

  test('refuses plain number entries', () => {
    expectRefused([1], undefined, /\{option, value\}/);
  });

  test('refuses a per-option Abstain when requireAnswer is set', () => {
    const p = proposal({ requireAnswer: true });
    expectRefused([{ option: 1, value: 2 }], p, /requires an answer/);
    expect(() => check([{ option: 1, value: 1 }], p)).not.toThrow();
  });

  test('requireAnswer does not force every option', () => {
    const p = proposal({ requireAnswer: true });
    expect(() => check([{ option: 0, value: 0 }], p)).not.toThrow();
  });

  test('whole-question abstain is allowed by default and refused under requireAnswer', () => {
    expect(() =>
      validateVoteSelections([{ questionId: QID, abstain: true }], [proposal()]),
    ).not.toThrow();
    let caught;
    try {
      validateVoteSelections(
        [{ questionId: QID, abstain: true }],
        [proposal({ requireAnswer: true })],
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(VoteValidationError);
  });
});
