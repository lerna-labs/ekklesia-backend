// Rate limits on /api/v1/votes, driven through the real router: writes and
// reads are counted apart, per verified voter, with an IP fallback.

import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { buildApp, mintToken } from '../../test-support/adminApp.js';

const SECRET = 'vote-rate-limit-test-secret-0123456789abcdef';
process.env.JWT_SECRET = SECRET;
delete process.env.PUBLIC_GET_MAX;
delete process.env.PUBLIC_GET_WINDOW_MS;

// Every ballot lookup misses, so an authenticated request ends in 404 without a database.
await jest.unstable_mockModule('../../helper/idResolver.js', () => ({
  resolveBallot: async () => null,
  resolveProposal: jest.fn(),
}));

const { default: votes } = await import('../../routes/api/v1/votes.js');
const { publicGetLimiter } = await import('../../helper/rateLimiters.js');

const app = buildApp((a) => {
  a.set('trust proxy', 1);
  a.use('/api/v1/votes', votes);
  a.get('/public', publicGetLimiter, (req, res) => res.sendStatus(200));
});

const BASE = '/api/v1/votes/507f1f77bcf86cd799439011';

function send(method, path, { ip, token }) {
  const req = request(app)[method](`${BASE}${path}`).set('X-Forwarded-For', ip);
  return token ? req.set('Cookie', `token=${token}`) : req;
}

async function statuses(count, method, path, who) {
  const seen = new Set();
  for (let i = 0; i < count; i++) seen.add((await send(method, path, who)).status);
  return [...seen];
}

const voter = (userId) => mintToken({ userId, secret: SECRET });

describe('rate limits on /api/v1/votes', () => {
  test('two voters on one IP have separate write budgets', async () => {
    const ip = '198.51.100.1';
    const first = { ip, token: voter('drep1_first') };
    const second = { ip, token: voter('drep1_second') };

    expect(await statuses(30, 'post', '/draft', first)).toEqual([404]);
    const limited = await send('post', '/draft', first);
    expect(limited.status).toBe(429);
    expect(limited.body.message).toBe('Too many vote operations. Slow down.');

    expect((await send('post', '/draft', second)).status).toBe(404);
  });

  test('DELETE counts against the same write budget, across IPs', async () => {
    const token = voter('drep1_deleter');
    expect(await statuses(30, 'delete', '/package/abc', { ip: '198.51.100.2', token })).toEqual([
      404,
    ]);
    expect((await send('post', '/submit', { ip: '198.51.100.3', token })).status).toBe(429);
  });

  test('reads do not spend the write budget', async () => {
    const who = { ip: '198.51.100.4', token: voter('drep1_reader') };
    for (const path of ['/mine', '/packages', '/package/abc']) {
      expect(await statuses(15, 'get', path, who)).toEqual([404]);
    }
    expect(await statuses(30, 'post', '/draft', who)).toEqual([404]);
    expect((await send('get', '/mine', who)).status).toBe(404);
  });

  test('reads are limited per voter', async () => {
    const ip = '198.51.100.5';
    const busy = { ip, token: voter('drep1_busy') };
    expect(await statuses(120, 'get', '/mine', busy)).toEqual([404]);
    for (const path of ['/mine', '/packages', '/package/abc']) {
      expect((await send('get', path, busy)).status).toBe(429);
    }
    expect((await send('get', '/mine', { ip, token: voter('drep1_quiet') })).status).toBe(404);
  });

  test('vote reads and public reads do not share a counter', async () => {
    const who = { ip: '198.51.100.7' };
    expect(await statuses(120, 'get', '/mine', who)).toEqual([401]);
    expect((await send('get', '/mine', who)).status).toBe(429);
    expect((await request(app).get('/public').set('X-Forwarded-For', who.ip)).status).toBe(200);
  });

  test('missing, forged and expired tokens share the per-IP bucket', async () => {
    const ip = '198.51.100.6';
    const forged = mintToken({ userId: 'drep1_target', secret: `${SECRET}-wrong` });
    const unsigned = jwt.sign({ userId: 'drep1_target' }, null, { algorithm: 'none' });
    const expired = jwt.sign({ userId: 'drep1_target', exp: 1 }, SECRET);

    for (const token of [undefined, forged, unsigned, expired]) {
      expect(await statuses(7, 'post', '/draft', { ip, token })).toEqual([401]);
    }
    expect(await statuses(2, 'post', '/draft', { ip })).toEqual([401]);
    for (const token of [undefined, forged, unsigned, expired]) {
      expect((await send('post', '/draft', { ip, token })).status).toBe(429);
    }

    // None of them spent the budget of the voter they named.
    const target = { ip, token: voter('drep1_target') };
    expect((await send('post', '/draft', target)).status).toBe(404);
  });

  test('unauthenticated IPv6 addresses in one /56 share a bucket', async () => {
    expect(await statuses(30, 'post', '/draft', { ip: '2001:db8:0:100::1' })).toEqual([401]);
    expect((await send('post', '/draft', { ip: '2001:db8:0:1ff::2' })).status).toBe(429);
  });
});
