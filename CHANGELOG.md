# ekklesia-backend

## 1.3.0

### Minor Changes

- d594fc5: Adopt `@lerna-labs/ekklesia-helpers` 4.0.0. The multisig collector now decides whether a vote package has enough signatures with `evaluateNativeScript` in `cip88` mode, which evaluates `sig`, `all`, `any` and `atLeast` scripts at any nesting depth and counts every `before` and `after` time lock as satisfied, matching the Hydra express API. The v0 multisig checkout passes the `cip88` option to `validateScriptSignatures`, and `helper/verifySignature.js` no longer re-exports `getScriptCriteria`.
- 409e500: Add the `yes-no-abstain` vote type and an optional question `threshold`. A `yes-no-abstain` question lets a voter answer Yes, No or Abstain on each option and skip options, with value 0 for No, 1 for Yes and 2 for Abstain; it maps to the Hydra method of the same name, and `/draft` applies the same rules as Hydra. The `threshold` is an integer fraction `{numerator, denominator}` accepted on `choice` and `yes-no-abstain` questions, sent to Hydra for binary, single-choice and yes-no-abstain, and refused by the compiled-ballot validator on every other vote type. Provisional, Hydra-final and certified results of a `yes-no-abstain` question carry a `yesNoAbstain` extension on each group with Yes, No and Abstain counts and voting power per option, and a `choice` question with a threshold carries `thresholdResult`; an option passes when its share of those who took a side is strictly above the threshold. Existing vote types, results and API shapes are unchanged.

### Patch Changes

- 409e500: Compiled-ballot import now keeps `ratingRange`, `minSelections` and `maxSelections` on each imported question. Before, an imported multi-choice question lost its selection bounds and an imported likert question lost its rating grid.
- 8c6959b: Vote submission failures now return a fixed message instead of the Hydra error text, and the stored package failure reason no longer carries it.
- 06cb8b0: Vote submission now returns a Hydra refusal, such as an ineligible credential, with a 4xx status (a Hydra 401 is returned as 400), its code and its reason. Network failures, timeouts and Hydra 5xx answers still return 502.
- ccf44b4: Raise mongoose to ^9.12.2 (resolves 9.13.2), which fixes GHSA-xfcm-rmv3-crmq and GHSA-25v4-hrwm-qj9f.
- 7491497: The Hydra prepare calls, including the admin prepare route, now refuse a body whose `acceptedCredentials` lists `stake` on a testnet or `stake_test` on mainnet before it reaches Hydra. The admin route answers 400 with code `CREDENTIAL_PREFIX_NETWORK_MISMATCH`, and the message names the prefix and the network from the Koios genesis network id.
- 1ff962a: Update the locked `ws` to 7.5.14, the patched release for GHSA-37g9-w4hg-h9qr (memory exhaustion through automatic pong responses, reached through `@cardano-ogmios/client`). Update the locked `cross-spawn` to 7.1.2, the patched release for GHSA-ghv9-86vm-4v8m (command injection on Windows when spawning batch files).
- db8fb86: Hydra ballot prepare now lists `stake_test` as the accepted stake credential on testnets and `stake` on mainnet, read from the Koios genesis network id. A missing or unrecognized network id stops the prepare with an error.

## 1.2.1

### Patch Changes

- b7733be: Allow Cloudflare Web Analytics in the Content-Security-Policy: `script-src` now permits `https://static.cloudflareinsights.com/beacon.min.js/`, the script Cloudflare injects into proxied pages. The trailing slash is needed because the injected URL carries a version segment after `beacon.min.js/`. The beacon reports to the site's own `/cdn-cgi/rum`, which `connect-src` already covers through the `default-src 'self'` fallback.
- 0b0aff2: Ballot responses no longer include the ballot's Hydra endpoint. `hydra.endpoint` is removed from `GET /api/v1/ballots`, `GET /api/v1/ballots/:id` and their `/api/v1/public` equivalents, and `hydraEndpoint` is removed from `GET /api/v0/ballots` and `GET /api/v0/ballots/:ballotId`. The backend still resolves the endpoint server-side for every Hydra call, and the admin prepare response still returns `hydraEndpoint`.
- b0b3c7e: The source tarballs attached to releases and to staging release candidates now include the repository's `LICENSE` file at their top level. The tarball file lists named `LICENSE.md`, which does not exist, so the license was left out.
- c02dfed: The ballot scaffold script no longer lists `calidus` as an accepted credential for pool ballots, so the ballots it builds are no longer refused by Hydra ballot validation.
- 92da7ce: The backend's client timeout for `POST /settle/close` to the Hydra middleware is now 30 minutes by default, set by the new `HYDRA_SETTLE_CLOSE_TIMEOUT_MS` variable, so a close that waits for the contestation deadline no longer fails on the backend side while the head still fans out. A missing, non-numeric or non-positive value uses the default. `__scripts/lifecycle/closeBallot.js` waits the same value plus 2 minutes.

## 1.2.0

### Minor Changes

- 296c84d: Add `WALLETSIGNER_USER_TYPES`, `WALLETSIGNER_USER_DEFAULT` and `WALLETSIGNER_MULTISIG` settings. `GET /api/v1/config` returns the effective values as a `walletSigner` object (`userTypes`, `userDefault`, `multisig`), and login answers a disabled signer type, or a multisig login while multisig is off, with a 403 naming what is disabled. An unknown type, a default outside the list or a non-boolean multisig value stops startup. With none set, login accepts what it accepted before: `drep`, `stake` and `pool`, with `stake` as the default and multisig on.

### Patch Changes

- e1f03b5: Add supertest and a shared test helper for exercising admin routes over HTTP, with a smoke test against the admin status route.
- 583d59c: Enable the Content-Security-Policy header on served responses. It had been disabled outright; it now runs on helmet's secure defaults (`default-src`, `base-uri`, `form-action`, and `frame-ancestors` scoped to `'self'`, `object-src 'none'`) with two additions the served frontend build needs: `script-src` allows inline scripts for the SPA's per-build bootstrap loader, and `img-src` allows any HTTPS host because proposal option images are admin-supplied and not limited to this origin.

  backup/restore.js no longer logs the mongorestore command, which carried the MongoDB password in clear text.

- 498e359: Validate several user-supplied values against their expected type and shape before they reach a Mongo query filter, instead of relying only on a truthiness check. `helper/compiledBallot/writer.js` now requires `source.moduleId` and `source.externalBallotId` to be non-empty strings before building the ballot upsert filter. `PUT /api/v0/dashboard/:ballotId/checkout` and its `/checkout/multisig` sibling now require the submitted `data` (merkle root) to be a string matching the "0x" + 64 hex char shape the backend itself produces. `POST /api/v1/votes/:ballotId/signature` and `POST /api/v1/votes/:ballotId/submit` now require `packageId` to be a 24-char hex Mongo ObjectId string; `/submit` previously had no check on `packageId` at all. Each affected filter value is also wrapped in `$eq` so the query can only ever match it as a literal.
- 6bb9008: Move rate limiting from a single app-wide mount on `/api` to a limiter applied directly in each route file. Effective limits on existing routes are unchanged: the v0 proposal read endpoints, the dashboard, admin, and public API-key routes all keep the same `publicGetLimiter` budget they shared under the old mount; only where the limiter is mounted changes.

  The `/api/v1/public/ballots` and `/api/v1/public/results` API-key lookup now runs behind a limiter ahead of `requireApiKey`, so an unauthenticated database lookup can no longer run unbounded before the per-key limiter takes over.

  Two surfaces sit outside `/api` and so were never covered by the old app-wide mount: the root-mounted `/health` status endpoint, and the dynamic OpenGraph card image routes and SPA fallback in `server.js`. Those now share one rate limiter.

  Every request, across both `/api` and non-`/api` surfaces, also now passes a 1000-requests-per-minute per-IP baseline limit on top of the router-specific ones above.

- 2668516: Update `body-parser` to 2.4.0 and raise the `undici` override floor to 6.29.1, the patched releases for the advisories affecting the versions previously resolved.
- d47b835: Raise `@lerna-labs/ekklesia-helpers` to `^2.1.0`. Chain data provider failures on the login and checkout signature routes (standard login, multisig login, checkout signing, and the signature check and completeness check of multisig checkout signing) now answer 503 with a fixed generic message instead of 400, 403 or 502. The provider's own message is kept in the server log. A rejected provider credential also logs an error line tagged `ALERT:PROVIDER_CREDENTIAL_REJECTED`, and a throttling response passes the provider's retry delay through on `Retry-After` when one is given. The server now exits with status 1 when a route file fails to load, instead of staying up without listening.
- 7bedd5b: Raise the `ip-address` override floor to 10.7.4, the first release outside GHSA-rxp7-6hxx-x8q5, which affects 10.7.3 and earlier.
- 78f5c1d: Raise the `ip-address` override floor to 10.7.1, the first release outside GHSA-j6r3-76f7-8jcv and GHSA-h3mg-xc3c-68pw, which affect 10.7.0 and earlier.
- 918cac9: Raise mongoose to ^9.11.4 (resolves 9.12.1), the patched release for GHSA-gg4r-jv3p-qx3c, GHSA-8332-j7wj-wjw4, GHSA-6972-9mcm-vhwj and GHSA-wr5m-5jph-8m96.
- 668b7fe: Raise Satori to ^0.33.5, which fixes improper escaping in Satori-generated SVG (GHSA-wx4j-mvgx-mqwp) in the OG image cards. Satori pins fflate 0.7.3, inside GHSA-px8p-9vwx-vf98, so an override resolves fflate to ^0.7.5.
- e5c5d3b: Raise the `undici` override floor to 6.28.1 and the `ip-address` override floor to 10.5.1, the patched releases for the advisories affecting the versions previously resolved.
- 4254108: Refresh the lockfile to `axios` 1.20.0 and `brace-expansion` 5.0.12, 2.1.7 and 1.1.21, the patched releases for the advisories affecting the versions previously resolved.
- 2d66a1b: Update the locked `follow-redirects` to 1.16.2, the patched release for GHSA-mrwp-f3q8-3g9p.
- dbd85b1: Update the locked `follow-redirects` to 1.16.1, the patched release for GHSA-8r9p-f939-6h3c and GHSA-q3jh-wrc6-jgq8.
- de2018f: Update the locked `proxy-addr` to 2.0.8 and `pbkdf2` to 3.1.7, the patched releases for GHSA-jqcg-44mw-7w3h and GHSA-477h-4r7f-fvrx.
- f9f0398: `PUT /api/v0/session` now refuses a DRep login, standalone or multisig with a drep script address, when the DRep is not registered, answering 403 once the signature has verified. A registered DRep that is inactive can still log in. When the chain data provider fails during the registration check the route answers 503 with `Retry-After` where the provider gave one, never 403. The Calidus key lookup on the pool nonce request (`POST /api/v0/session`) and on checkout (`POST /api/v0/dashboard/:ballotId/checkout`) now uses `@lerna-labs/ekklesia-helpers`. A pool with no Calidus key still answers 400 `Pool not found or no calidus key registered`, and a provider failure answers 503 instead of the same 400. Address validation (`helper/validateAddress.js`) now re-exports the helpers implementation, which also rejects a pool ID that is not 28 bytes and a Calidus ID or stake address that is not 29 bytes. The unused Koios functions `fetchDrepName`, `validateDrep`, `fetchHandle`, `getScript` and `fetchCalidusKey` are removed from `helper/koios.js`. The DRep voter validation no longer reads the `registered` field Koios stopped returning.
- 0e85f81: Sign-in no longer accepts a DRep ID whose key or script credential is not exactly 28 bytes. Previously a crafted DRep ID holding two key hashes passed address validation, and the signature check then accepted it because the credential contained the signer's key hash. Such IDs, and IDs with a shorter credential or an unknown header byte, are now rejected with an error.
- 556aefb: Remove the request to the Hydra middleware's `/register` endpoint that was sent on every voter and multisig login. The request never succeeded: it sent `userId` where the middleware reads `voterId`, and the helper read the response from a variable that was never assigned. Voters are registered in the head on their first vote, so login behavior is unchanged.
- 0d4241e: Rename the internal Mongoose model for ballot questions from `Proposal` to `Question`. It stays pinned to the existing `proposals` collection, so stored data, field names and API responses are unchanged.

## 1.1.0

### Minor Changes

- d95b81b: Resolve Hydra endpoints against an explicit allowlist and use the configured value for outbound requests.

  `HYDRA_ALLOWED_ENDPOINTS` is a new comma-separated list of the Hydra instance origins a deployment may call. An endpoint supplied by an admin on `POST /:id/prepare`, or stamped on a ballot, now selects an entry from that list, and it is the configured entry that is used to build the outbound request rather than the supplied value. Previously the supplied value was validated and then used directly, so the string that was checked and the string that was used were assembled separately and could differ.

  Deployments calling more than one Hydra instance must set `HYDRA_ALLOWED_ENDPOINTS` to the origins they already have `HYDRA_API_KEY_<SLUG>` variables for. Where it is unset, `HYDRA_DEFAULT_ENDPOINT` serves as a single-entry allowlist, so a single-instance deployment needs no change. An endpoint that is not on the list fails with `ENDPOINT_NOT_ALLOWED`; one that is on the list but has no key fails with `ENDPOINT_NOT_CONFIGURED`, which replaces the previous use of `ENDPOINT_NOT_ALLOWED` for that case.

### Patch Changes

- 6cc2dd1: Bump mongoose to ^9.9.4 and @babel/core to ^7.29.7, and update @babel/preset-env so it pulls a patched @babel/plugin-transform-modules-systemjs. Update qs, form-data, fflate, path-to-regexp, and body-parser to their patched versions in the lockfile. Convert the undici override from an exact pin to a caret floor at ^6.28.0 so future patch releases apply automatically, add picomatch@2 and picomatch@4 overrides covering both resolved major lines, and override hyperid to ^4.0.0 so it stops pulling a vulnerable uuid. Closes the outstanding Dependabot alerts against fflate, qs, undici, mongoose, body-parser, @babel/core, form-data, uuid, @babel/plugin-transform-modules-systemjs, picomatch, and path-to-regexp.
- 3e3e186: Pin transitive dependencies undici, nanoid, ip-address, and brace-expansion to patched versions via npm overrides, closing the outstanding high-severity Dependabot alerts for each.
- 8f0140c: Fix environment variable precedence so a real environment variable supplied by the runtime (container `environment:`/`env_file:`, Kubernetes, CI) always wins over a checked-out `.env.local`. Previously `.env.local` was loaded with `override: true` unconditionally, so a `.env.local` left in a mounted checkout could silently replace a value the container was explicitly configured with, including the database host. `.env.local` still fills in any value the runtime does not set, and still takes precedence over the base `.env.${NODE_ENV}` file, so local development workflows are unaffected.
- cbab5e6: Stop logging an error on every request to `GET /api/v0/status` when `public/version.json` is absent. A missing file is expected for any deployment that serves the frontend as its own container or from a CDN rather than co-located with this backend; the endpoint now reports the frontend version as `unknown` in that case without logging anything. A `version.json` that is present but unreadable or fails to parse still logs an error, since that points at a real build artifact problem. The file is now read once per process and cached instead of on every request.
- 55b222b: Validate the Hydra endpoint an admin supplies to `POST /:id/prepare` against the operator's configured Hydra instances before making any outbound request to it.
- cc1aa16: Update js-yaml to 3.15.2 (under @istanbuljs/load-nyc-config and read-yaml-file) and 4.3.2 (under @changesets/parse) in the lockfile, closing GHSA-2883-xcg3-v3hh. No override is added; the consumers' own declared ranges (`^3.13.1`, `^3.6.1`, `^4.1.1`) already permitted the patched releases, so only the lockfile needed to move.
- 49de5ca: Fix `PUT /api/v0/dashboard/:ballotId/checkout/multisig` treating a chain data provider failure as a complete multisig. `validateScriptSignatures` returns either a boolean or an `{ error }` object, and the route tested the result with `if (!multisigComplete)`, which is false for any object, including an error one, so a failed signature-completeness check fell through into the branch that finalizes votes. The route now requires the result to be strictly `true` before treating the multisig as complete, and returns a 502 without changing the transaction's status when the check itself fails, instead of the previous 200 `pending` response that recorded a provider outage as a genuine incomplete multisig.
- f53cbfc: Update browserslist to 4.28.7, fixing GHSA-73wf-gq98-2v4g (CVE-2026-73088), a crash and prototype write reachable through an untrusted browserslist-stats.json custom stats file; the existing caret ranges on @babel/helper-compilation-targets and core-js-compat already permitted the patched release, so only the lockfile needed to move.

  Remove the exact-pinned js-yaml (3.15.1 and, under @changesets/parse, 4.3.1) overrides: consumers' own declared ranges (`^3.13.1`, `^3.6.1`, and `^4.1.1`) already permit newer releases without any forcing, so the pins added nothing the declared ranges did not already allow. Remove the nanoid override for the same reason; @cardano-ogmios/client's own range already lands on the patched 3.3.18. Remove the brace-expansion override: it was a single exact pin forcing every occurrence of the package to 2.1.4 regardless of major line, which meant eslint's and nodemon's minimatch (needing brace-expansion 5.x) and test-exclude's minimatch (needing brace-expansion 1.x) were silently running on a cross-major-incompatible version; each of those subtrees already resolves on its own to a patched release (1.1.18, 2.1.4, and 5.0.9) once nothing forces them onto 2.1.4.

  Convert the ip-address override from an exact 10.3.1 pin to a caret floor at ^10.3.1. This one stays: without it, the tree resolves ip-address down to 9.0.5 (via an older @cardano-sdk/core) and 10.1.0 (via express-rate-limit's own declared dependency), both inside GHSA-mwp4-54f8-5fhr's vulnerable range of anything before 10.3.1. The caret lets a future ip-address patch apply on the next install instead of requiring another manual pin bump.

- 2f64a4c: Remove the JWT `role: "admin"` claim as an admin-grant mechanism. `helper/verifyToken.js` never returned a `role` field from a decoded token, so the branch in `helper/adminAuth.js` that checked for it could never be reached; membership in the `ADMIN_USER_IDS` allowlist is now the only documented and functioning way to gain admin access, matching what already worked in practice. `docs/openapi.yaml` and the dev/ops scripts that minted tokens now describe and use only the allowlist mechanism.
- c2068a2: Reject a repeated `search` query parameter with a 400 on the ballot listing (`GET /api/v1/ballots`, `GET /api/v1/public/ballots`) and voter directory (`GET /api/v0/voters`) endpoints, instead of letting the array value reach string handling downstream.

## 1.0.0

### Major Changes

- 1812bdf: First stable release of the Ekklesia Voting API.

  The API is now published as open source under the Apache License 2.0, alongside
  the rest of the Ekklesia platform. This release incorporates the changes made in
  response to the independent security audit of the platform, including verified
  multi-signature co-signer signatures, a whole-package signature check before a
  vote package is submitted, the shared canonical JSON encoding used by every
  component that publishes vote evidence, and a canonicalised signing payload so
  that any implementation derives the same ballot hash for a given voter and set
  of selections.

  Vote evidence and results are published under protocol version ekklesia/2.0.
  Ballots that settled under the previous protocol version keep their original
  version string and remain verifiable exactly as they were, because the earlier
  verification path is retained rather than replaced.

## 0.9.2

### Patch Changes

- 0c82be5: Update dependencies: Mongoose to 9.3.0, Day.js to 1.11.20, and the Mesh SDK core and common packages to 1.9.0-beta.101. Declare a Node 20 floor in package.json.

## 0.9.1

### Patch Changes

- f78d055: Publish a versioned source tarball with each GitHub Release, containing just the files needed to run the server in production. Pushes to staging also publish a rolling preprod build so the testnet can track the release candidate.
- 9d9cde5: Bring Dependabot to the shared standard: weekly npm/github-actions/docker updates, a 3/7/14-day patch/minor/major cooldown, and development as the target branch.
