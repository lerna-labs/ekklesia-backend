import { status, thresholdMet, dedupeSignatures } from '../helper/multisigCollector.js';

const script2of3 = {
  type: 'atLeast',
  required: 2,
  scripts: [
    { type: 'sig', keyHash: 'aa'.repeat(28) },
    { type: 'sig', keyHash: 'bb'.repeat(28) },
    { type: 'sig', keyHash: 'cc'.repeat(28) },
  ],
};

const scriptAll = {
  type: 'all',
  scripts: [
    { type: 'sig', keyHash: 'aa'.repeat(28) },
    { type: 'sig', keyHash: 'bb'.repeat(28) },
  ],
};

function sig(keyHash) {
  return {
    key: keyHash,
    coseSign1Hex: 'deadbeef',
    coseKeyHex: '',
    signature: '',
  };
}

describe('multisigCollector.status', () => {
  test('reports unsatisfied with empty signatures', () => {
    const s = status(script2of3, []);
    expect(s.satisfied).toBe(false);
    expect(s.required).toBe(2);
    expect(s.outstandingKeys).toHaveLength(3);
  });

  test('satisfied once threshold is met on atLeast', () => {
    const s = status(script2of3, [sig('aa'.repeat(28)), sig('bb'.repeat(28))]);
    expect(s.satisfied).toBe(true);
    expect(s.outstandingKeys).toEqual(['cc'.repeat(28)]);
  });

  test('all-type script needs every key', () => {
    const partial = status(scriptAll, [sig('aa'.repeat(28))]);
    expect(partial.satisfied).toBe(false);
    const complete = status(scriptAll, [sig('aa'.repeat(28)), sig('bb'.repeat(28))]);
    expect(complete.satisfied).toBe(true);
  });

  test('case-insensitive key matching', () => {
    const s = status(script2of3, [sig('AA'.repeat(28)), sig('BB'.repeat(28))]);
    expect(s.satisfied).toBe(true);
  });
});

describe('multisigCollector.thresholdMet', () => {
  test('mirrors status().satisfied', () => {
    expect(thresholdMet(scriptAll, [])).toBe(false);
    expect(thresholdMet(scriptAll, [sig('aa'.repeat(28)), sig('bb'.repeat(28))])).toBe(true);
  });
});

describe('multisigCollector.dedupeSignatures', () => {
  test('collapses duplicate keys (later wins)', () => {
    const first = { key: 'aa'.repeat(28), signature: 'v1' };
    const second = { key: 'aa'.repeat(28), signature: 'v2' };
    const other = { key: 'bb'.repeat(28), signature: 'other' };
    const result = dedupeSignatures([first, second, other]);
    expect(result).toHaveLength(2);
    expect(result.find((s) => s.key === 'aa'.repeat(28)).signature).toBe('v2');
  });

  test('silently drops entries with no key', () => {
    const result = dedupeSignatures([{ signature: 'no-key' }, sig('aa'.repeat(28))]);
    expect(result).toHaveLength(1);
  });
});

describe('multisigCollector nested scripts', () => {
  const k = (c) => c.repeat(28);
  const [k1, k2, k3, k4] = [k('a1'), k('b2'), k('c3'), k('d4')];
  const leaf = (h) => ({ type: 'sig', keyHash: h });
  const met = (script, ...keys) => thresholdMet(script, keys.map(sig));

  const anyOfAllOrKey = {
    type: 'any',
    scripts: [{ type: 'all', scripts: [leaf(k1), leaf(k2)] }, leaf(k3)],
  };

  test('any [all [k1, k2], k3]: k1 alone is not enough', () => {
    expect(met(anyOfAllOrKey, k1)).toBe(false);
    expect(met(anyOfAllOrKey, k2)).toBe(false);
  });

  test('any [all [k1, k2], k3]: k1 and k2 together are enough', () => {
    expect(met(anyOfAllOrKey, k1, k2)).toBe(true);
  });

  test('any [all [k1, k2], k3]: k3 alone is enough', () => {
    expect(met(anyOfAllOrKey, k3)).toBe(true);
  });

  test('any [all [k1, k2], k3]: reports the smallest signer set as required', () => {
    const s = status(anyOfAllOrKey, []);
    expect(s.required).toBe(1);
    expect(s.eligibleKeys).toEqual([k1, k2, k3]);
  });

  const allOfAny = {
    type: 'all',
    scripts: [
      { type: 'any', scripts: [leaf(k1), leaf(k2)] },
      { type: 'any', scripts: [leaf(k3), leaf(k4)] },
    ],
  };

  test('all [any [k1, k2], any [k3, k4]]: one key from each group is enough', () => {
    expect(met(allOfAny, k1, k3)).toBe(true);
    expect(met(allOfAny, k2, k4)).toBe(true);
  });

  test('all [any [k1, k2], any [k3, k4]]: both keys of one group are not enough', () => {
    expect(met(allOfAny, k1, k2)).toBe(false);
    expect(met(allOfAny, k3, k4)).toBe(false);
  });

  test('all [any [k1, k2], any [k3, k4]]: reports two as required', () => {
    expect(status(allOfAny, []).required).toBe(2);
  });

  test('a before or after lock counts as satisfied', () => {
    const locked = {
      type: 'all',
      scripts: [leaf(k1), { type: 'after', slot: 99999999999 }, { type: 'before', slot: 1 }],
    };
    expect(met(locked)).toBe(false);
    expect(met(locked, k1)).toBe(true);
  });

  test('a lock inside an any does not stand in for a required signer', () => {
    const script = {
      type: 'all',
      scripts: [leaf(k1), { type: 'any', scripts: [leaf(k2), { type: 'before', slot: 5 }] }],
    };
    expect(met(script, k1)).toBe(true);
    expect(met(script, k2)).toBe(false);
  });

  test('atLeast counts satisfied children, including nested ones', () => {
    const script = {
      type: 'atLeast',
      required: 2,
      scripts: [leaf(k1), { type: 'all', scripts: [leaf(k2), leaf(k3)] }, leaf(k4)],
    };
    expect(met(script, k1, k4)).toBe(true);
    expect(met(script, k1, k2)).toBe(false);
    expect(met(script, k1, k2, k3)).toBe(true);
  });

  test('signer keys that are not key hashes are ignored', () => {
    expect(thresholdMet(anyOfAllOrKey, [sig('zz'), sig(k3)])).toBe(true);
    expect(thresholdMet(anyOfAllOrKey, [sig('zz')])).toBe(false);
  });

  test('a malformed script is rejected as unsupported', () => {
    const bad = { type: 'all', scripts: [{ type: 'sig', keyHash: 'abc' }] };
    expect(() => status(bad, [])).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_SCRIPT' }));
    const unknown = { type: 'all', scripts: [{ type: 'nope' }] };
    expect(() => status(unknown, [])).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_SCRIPT' }),
    );
  });
});
