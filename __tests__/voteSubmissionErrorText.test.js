// A failed Hydra submission that is not a Hydra refusal must not put the ballot's
// Hydra endpoint, or any other upstream error text, into a voter-facing response.

import { jest } from '@jest/globals';
import request from 'supertest';
import { buildApp } from '../test-support/adminApp.js';

const ENDPOINT = 'http://203.0.113.7:3030';
const BALLOT_ID = '507f1f77bcf86cd799439011';
const PACKAGE_ID = '507f1f77bcf86cd799439012';

const mocks = {
  forBallot: jest.fn(),
  store: null,
};

await jest.unstable_mockModule('../helper/verifyToken.js', () => ({
  verifyToken: () => ({ status: 'success', userId: 'drep1_voter' }),
}));
await jest.unstable_mockModule('../helper/idResolver.js', () => ({
  resolveBallot: async () => ({
    doc: { _id: BALLOT_ID, source: 'hydra', hydraEndpoint: ENDPOINT },
    source: 'internal',
  }),
  resolveProposal: jest.fn(),
}));
await jest.unstable_mockModule('../helper/hydraClient.js', () => ({
  forBallot: (...args) => mocks.forBallot(...args),
  HydraClientError: class HydraClientError extends Error {},
}));
await jest.unstable_mockModule('../helper/nonceManager.js', () => ({
  commit: jest.fn(),
  release: jest.fn(),
}));
await jest.unstable_mockModule('../helper/coseWitness.js', () => ({
  CoseWitnessError: class CoseWitnessError extends Error {},
  normalizeWitness: (w) => w,
  verifyWitnessAgainstMerkleRoot: () => ({ ok: true }),
}));
await jest.unstable_mockModule('../schema/VotePackage.js', () => ({
  VotePackage: {
    findOne: () =>
      Object.assign(Promise.resolve(mocks.store), { lean: async () => ({ ...mocks.store }) }),
    findById: () => ({ lean: async () => ({ ...mocks.store }) }),
  },
}));

const { default: votes } = await import('../routes/api/v1/votes.js');

function makePackage(status) {
  return {
    _id: PACKAGE_ID,
    userId: 'drep1_voter',
    status,
    nonce: 1,
    signingPayload: { votes: [] },
    signatures: [{ key: 'aa', signature: 'bb' }],
    save: async () => {},
  };
}

describe('vote submission failures do not return upstream error text', () => {
  const app = buildApp((a) => a.use('/api/v1/votes', votes));

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mocks.forBallot.mockRejectedValue(
      new Error(`Hydra POST /vote failed: 502 upstream ${ENDPOINT} unreachable`),
    );
  });
  afterEach(() => jest.restoreAllMocks());

  test('POST /submit 502 body and its package view omit the endpoint', async () => {
    mocks.store = makePackage('awaiting-submission');
    const res = await request(app)
      .post(`/api/v1/votes/${BALLOT_ID}/submit`)
      .send({ packageId: PACKAGE_ID });
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain(ENDPOINT);
    expect(console.error).toHaveBeenCalled();
  });

  test('POST /signature 502 body and its package view omit the endpoint', async () => {
    mocks.store = makePackage('awaiting-signatures');
    const res = await request(app)
      .post(`/api/v1/votes/${BALLOT_ID}/signature`)
      .send({ packageId: PACKAGE_ID, witness: { key: 'aa', signature: 'bb' } });
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain(ENDPOINT);
  });

  test('GET package view of a failed package omits the endpoint', async () => {
    mocks.store = makePackage('awaiting-submission');
    await request(app).post(`/api/v1/votes/${BALLOT_ID}/submit`).send({ packageId: PACKAGE_ID });
    const res = await request(app).get(`/api/v1/votes/${BALLOT_ID}/package/${PACKAGE_ID}`);
    expect(res.status).toBe(200);
    expect(res.body.package.status).toBe('failed');
    expect(JSON.stringify(res.body)).not.toContain(ENDPOINT);
  });
});
