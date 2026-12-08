---
"ekklesia-backend": minor
---

Adopt `@lerna-labs/ekklesia-helpers` 4.0.0. The multisig collector now decides whether a vote package has enough signatures with `evaluateNativeScript` in `cip88` mode, which evaluates `sig`, `all`, `any` and `atLeast` scripts at any nesting depth and counts every `before` and `after` time lock as satisfied, matching the Hydra express API. The v0 multisig checkout passes the `cip88` option to `validateScriptSignatures`, and `helper/verifySignature.js` no longer re-exports `getScriptCriteria`.
