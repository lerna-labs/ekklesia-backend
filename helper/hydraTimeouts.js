// Client-side timeout for POST /settle/close, shared by hydraClient and
// __scripts/lifecycle/closeBallot.js. Kept import-free so a script can load it
// without pulling in the Hydra registry or Mongo schemas.
// See the '/settle/close' note in hydraClient.js for the rule the value must satisfy.

export const DEFAULT_SETTLE_CLOSE_TIMEOUT_MS = 30 * 60_000;

export function settleCloseTimeoutMs(env = process.env) {
  const n = Number(env.HYDRA_SETTLE_CLOSE_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_SETTLE_CLOSE_TIMEOUT_MS;
}
