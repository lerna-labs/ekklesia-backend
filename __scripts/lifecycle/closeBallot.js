// Close a Hydra ballot via the canonical stepped settlement sequence:
//   1. POST /settle/burn (loops until remaining === 0)
//   2. POST /settle/finalize
//   3. POST /settle/close
//
// Usage:
//   node __scripts/lifecycle/closeBallot.js --ballotId 69... --closeToken shutitdown
//
// Flags:
//   --ballotId           required
//   --closeToken         required (matches Hydra's CLOSE_TOKEN env)
//   --backend            backend base URL (default http://localhost:$SERVER_PORT, or :3000)
//   --jwtUserId          admin user id (uses ADMIN_USER_IDS[0] when unset)
//   --maxBurnRounds      safety cap on /settle/burn iterations (default 20)

import process from 'process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import { parseArgs } from '../scaffold/common/env.js';
import { loadLocalOverrides } from '../../helper/envOverlay.js';
import { longFetch } from '../../helper/longFetch.js';
import { settleCloseTimeoutMs } from '../../helper/hydraTimeouts.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const envName = process.env.NODE_ENV || 'development';
dotenv.config({ path: join(repoRoot, `.env.${envName}`) });
loadLocalOverrides(repoRoot);

const { flags } = parseArgs();
if (!flags.ballotId) {
  console.error('Missing --ballotId');
  process.exit(1);
}
if (!flags.closeToken) {
  console.error('Missing --closeToken');
  process.exit(1);
}
const backend = flags.backend || `http://localhost:${process.env.SERVER_PORT || 3000}`;
const maxBurnRounds = Number(flags.maxBurnRounds || 20);

const secret = process.env.JWT_SECRET;
if (!secret) {
  console.error('JWT_SECRET missing from env');
  process.exit(1);
}
const adminId =
  flags.jwtUserId ||
  (process.env.ADMIN_USER_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)[0];
if (!adminId) {
  console.error('No admin userId — pass --jwtUserId or set ADMIN_USER_IDS');
  process.exit(1);
}
const adminJwt = jwt.sign({ userId: adminId, signType: 'stake', multiSig: false }, secret, {
  expiresIn: process.env.JWT_MAX_AGE || '1h',
});

// Per-path timeout for the outbound POST. Must be >= the backend's own
// timeout to Hydra (hydraClient POST_TIMEOUTS_MS) so we don't abort
// while the backend is still waiting on Hydra. /settle/close uses the
// backend's own timeout (HYDRA_SETTLE_CLOSE_TIMEOUT_MS) plus 2 minutes.
const PATH_TIMEOUTS_MS = {
  '/settle/burn': 12 * 60_000,
  '/settle/finalize': 7 * 60_000,
  '/settle/close': settleCloseTimeoutMs() + 2 * 60_000,
};
function timeoutForPath(path) {
  for (const [prefix, ms] of Object.entries(PATH_TIMEOUTS_MS)) {
    if (path.endsWith(prefix)) return ms;
  }
  return 60_000;
}

async function post(path, body) {
  const res = await longFetch(
    `${backend}${path}`,
    {
      method: 'POST',
      headers: {
        cookie: `token=${adminJwt}`,
        'content-type': 'application/json',
      },
      body: body === undefined ? '{}' : JSON.stringify(body),
    },
    { timeoutMs: timeoutForPath(path) },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status === 'error') {
    throw new Error(`${path} failed: ${JSON.stringify(data)}`);
  }
  return data;
}

// Pre-flight: if the head is already FINAL (upstream finalized without
// us stamping the Ballot doc), skip burn + finalize — both would 500
// on a head that no longer has a snapshot. Just call /settle/close,
// which short-circuits to { status: 'FINAL', message: 'Head already
// finalized' } and lets our admin route sync the Ballot doc state.
async function get(path) {
  const res = await longFetch(
    `${backend}${path}`,
    { method: 'GET', headers: { cookie: `token=${adminJwt}` } },
    { timeoutMs: 30_000 },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} failed: ${JSON.stringify(data)}`);
  return data;
}

console.log('[closeBallot] GET /head-info (preflight)');
const headInfo = await get(`/api/v1/admin/ballots/${flags.ballotId}/head-info`);
const headStatus = headInfo?.hydra?.headStatus || headInfo?.hydra?.status || '(unknown)';
console.log(`  headStatus=${headStatus}`);

// Finalized upstream: /settle/close short-circuits, admin route stamps
// the Ballot doc via syncHeadStateToBallot.
if (['FINAL', 'Final'].includes(headStatus)) {
  console.log('[closeBallot] head already finalized upstream — syncing ballot doc and exiting.');
  const closeData = await post(`/api/v1/admin/ballots/${flags.ballotId}/settle/close`, {
    closeToken: flags.closeToken,
  });
  console.log('  ' + JSON.stringify(closeData.hydra));
  console.log(
    '[closeBallot] done — ballot marked closed, head in state ' +
      (closeData.ballot?.hydraHeadStatus || '?'),
  );
  process.exit(0);
}

// Possibly-orphaned: head-info says Idle/Unknown. But the middleware's
// hydraMonitor.headInfo can lag behind reality (WebSocket Greetings not
// yet processed), so don't jump straight to orphan-cleanup. Cross-check
// by counting confirmed VotePackages for this ballot — if any exist,
// the head MUST be live upstream and /head-info is just stale.
if (['Idle', 'Unknown', null, undefined, '(unknown)'].includes(headStatus)) {
  const { connectToDatabase, disconnectFromDatabase } = await import('../../helper/dbManager.js');
  const { VotePackage } = await import('../../schema/VotePackage.js');
  await connectToDatabase();
  const confirmedVotes = await VotePackage.countDocuments({
    ballotId: flags.ballotId,
    status: 'hydra-confirmed',
  });
  await disconnectFromDatabase();

  if (confirmedVotes > 0) {
    console.log(
      `[closeBallot] head-info says "${headStatus}" but ${confirmedVotes} ` +
        `VotePackage(s) are hydra-confirmed on this ballot — the head IS live ` +
        `and the middleware cache is stale. Proceeding with the normal ` +
        `burn → finalize → close sequence.`,
    );
    // Fall through to the normal sequence below.
  } else {
    console.log(
      "[closeBallot] head is Idle and no confirmed votes recorded — this ballot's\n" +
        '               head was truly never opened or the hydra-node was wiped.\n' +
        '               marking the Mongo ballot doc closed locally (no Hydra calls).',
    );
    const { Ballot } = await import('../../schema/Ballot.js');
    await connectToDatabase();
    const updated = await Ballot.findByIdAndUpdate(
      flags.ballotId,
      { $set: { status: 'closed', hydraHeadStatus: 'Final' } },
      { new: true },
    ).lean();
    await disconnectFromDatabase();
    if (!updated) {
      console.error(`[closeBallot] Ballot ${flags.ballotId} not found in Mongo`);
      process.exit(1);
    }
    console.log('[closeBallot] done — ballot doc marked status=closed, hydraHeadStatus=Final');
    console.log(
      '  Note: if you want to also clean up L1 tokens, call Hydra /prepare/cancel\n' +
        "  for this ballot's namespace before the timelock expires.",
    );
    process.exit(0);
  }
}

// Step 1: burn — loop until remaining === 0
for (let round = 1; round <= maxBurnRounds; round++) {
  console.log(`[closeBallot] /settle/burn (round ${round})`);
  const data = await post(`/api/v1/admin/ballots/${flags.ballotId}/settle/burn`);
  const hydra = data.hydra || {};
  console.log(
    `  burned=${hydra.burned ?? 0} failed=${hydra.failed ?? 0} remaining=${hydra.remaining ?? '?'} total=${hydra.total ?? '?'}`,
  );
  if ((hydra.remaining ?? 0) === 0) break;
  if (round === maxBurnRounds) {
    console.error(
      `[closeBallot] hit maxBurnRounds=${maxBurnRounds} with remaining=${hydra.remaining}`,
    );
    process.exit(1);
  }
}

// Step 2: finalize
console.log('[closeBallot] /settle/finalize');
const finalizeData = await post(`/api/v1/admin/ballots/${flags.ballotId}/settle/finalize`);
console.log('  ' + JSON.stringify(finalizeData.hydra));

// Step 3: close
console.log('[closeBallot] /settle/close');
const closeData = await post(`/api/v1/admin/ballots/${flags.ballotId}/settle/close`, {
  closeToken: flags.closeToken,
});
console.log('  ' + JSON.stringify(closeData.hydra));
console.log(
  '[closeBallot] done — ballot closed, head in state ' + (closeData.ballot?.hydraHeadStatus || '?'),
);
process.exit(0);
