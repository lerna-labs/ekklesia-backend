// Native-script signature aggregation for multisig voter DReps.
//
// Evaluates a portable NativeScript definition against the collected
// signers with @lerna-labs/ekklesia-helpers/crypto.evaluateNativeScript,
// which applies nested all/any/atLeast clauses as the ledger does. Time
// locks (before/after) count as satisfied, the same rule the Hydra
// middleware applies when it re-checks a submitted package.
//
// Notes on delegation:
//   - `validateScriptSignatures` in the shared lib takes a required fifth
//     `options` argument, and its `script_body` is the provider's
//     `{ type: 'timelock', value }` record rather than the portable
//     NativeScript shape the broker sees. The broker does its own
//     signature-counting here with `evaluateNativeScript`.
//   - COSE witness *validity* (signature matches COSE key → keyHash)
//     is a separate concern handled by crypto.verifySignature on each
//     incoming witness before it ever reaches this collector.

import {
  evaluateNativeScript,
  nativeScriptKeyHashes,
  NativeScriptError,
} from '@lerna-labs/ekklesia-helpers/crypto';

const TIME_LOCK_RULE = { mode: 'cip88' };
const KEY_HASH = /^[0-9a-f]{56}$/;

export class MultisigError extends Error {
  constructor(message, { code } = {}) {
    super(message);
    this.name = 'MultisigError';
    this.code = code;
  }
}

function normalizeKey(k) {
  return (k || '').toLowerCase();
}

function keyHashesOf(signatures = []) {
  return new Set(
    signatures.map((s) => normalizeKey(s.key || s.keyHash)).filter((k) => KEY_HASH.test(k)),
  );
}

// Fewest signatures that could satisfy the script, or Infinity when none can.
// Time locks need no signer. A key that appears in more than one branch is
// counted once per place, so this can exceed the fewest distinct signers. It
// is reported as `required` only; `satisfied` comes from evaluateNativeScript.
function minSigners(script) {
  switch (script.type) {
    case 'sig':
      return 1;
    case 'all':
      return script.scripts.reduce((sum, s) => sum + minSigners(s), 0);
    case 'any':
      return Math.min(Infinity, ...script.scripts.map(minSigners));
    case 'atLeast': {
      const n = Math.max(0, Number(script.required));
      const costs = script.scripts.map(minSigners).sort((a, b) => a - b);
      return n > costs.length ? Infinity : costs.slice(0, n).reduce((sum, c) => sum + c, 0);
    }
    default:
      return 0;
  }
}

/**
 * @param {object} nativeScript  — portable NativeScript definition with a
 *                                 root of type "all" | "any" | "atLeast".
 *                                 A bare {type:"sig"} at the root is not
 *                                 multisig and shouldn't land here.
 * @param {Array<object>} signatures — collected witnesses so far.
 * @returns {{ required: number, eligibleKeys: string[], outstandingKeys: string[], satisfied: boolean }}
 */
export function status(nativeScript, signatures = []) {
  if (!nativeScript) throw new MultisigError('nativeScript required', { code: 'BAD_INPUT' });
  if (!Array.isArray(nativeScript.scripts)) {
    throw new MultisigError(
      'nativeScript must have a nested scripts array (type: all|any|atLeast)',
      { code: 'UNSUPPORTED_SCRIPT' },
    );
  }

  let eligibleKeys;
  let satisfied;
  let required;
  const supplied = keyHashesOf(signatures);
  try {
    eligibleKeys = nativeScriptKeyHashes(nativeScript);
    satisfied = evaluateNativeScript(nativeScript, supplied, TIME_LOCK_RULE);
    required = minSigners(nativeScript);
  } catch (err) {
    if (err instanceof NativeScriptError || err instanceof RangeError) {
      throw new MultisigError(`nativeScript is not a valid native script: ${err.message}`, {
        code: 'UNSUPPORTED_SCRIPT',
      });
    }
    throw err;
  }
  if (!Number.isFinite(required)) required = eligibleKeys.length;

  const outstandingKeys = eligibleKeys.filter((k) => !supplied.has(k));

  return { required, eligibleKeys, outstandingKeys, satisfied };
}

export function thresholdMet(nativeScript, signatures) {
  return status(nativeScript, signatures).satisfied;
}

/**
 * Deduplicate collected signatures by keyHash. Later entries replace
 * earlier ones (the caller typically appends and then dedupes).
 */
export function dedupeSignatures(signatures = []) {
  const seen = new Map();
  for (const sig of signatures) {
    const key = normalizeKey(sig.key || sig.keyHash);
    if (!key) continue;
    seen.set(key, sig);
  }
  return Array.from(seen.values());
}
