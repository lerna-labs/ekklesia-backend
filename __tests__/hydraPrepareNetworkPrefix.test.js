// The Hydra client and the admin prepare route refuse a stake prefix from the other network.

import { jest } from '@jest/globals';
import request from 'supertest';
import { buildApp, mintToken } from '../test-support/adminApp.js';

process.env.HYDRA_ALLOWED_ENDPOINTS = 'http://hydra.example';
process.env.HYDRA_API_KEY_HTTP_HYDRA_EXAMPLE = 'test-api-key';
const SECRET = 'prefix-test-secret-at-least-32-characters-long';
process.env.JWT_SECRET = SECRET;
process.env.ADMIN_USER_IDS = 'addr_test1admin';

const genesis = { networkId: 'Testnet' };
await jest.unstable_mockModule('../helper/cardanoEpochs.js', () => ({
  loadGenesis: async () => genesis,
}));

await jest.unstable_mockModule('../helper/idResolver.js', () => ({
  resolveBallot: async (id) => ({ doc: { _id: id }, source: 'internal' }),
  resolveProposal: jest.fn(),
}));

const { forEndpoint } = await import('../helper/hydraClient.js');
const { Ballot } = await import('../schema/Ballot.js');
const { default: adminBallots } = await import('../routes/api/v1/admin/ballots.js');

const bodyWith = (acceptedCredentials) => ({ ballot: { ekklesia: { acceptedCredentials } } });
const fetchSpy = jest.fn();

beforeEach(() => {
  fetchSpy.mockReset();
  fetchSpy.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ status: 'SUCCESS', data: { txHash: 'abc' } }),
    text: async () => '{}',
  });
  global.fetch = fetchSpy;
});

const cases = [
  ['Testnet', ['stake'], 'stake', 'stake_test'],
  ['Mainnet', ['drep', 'stake_test'], 'stake_test', 'stake'],
];

describe.each(['prepare', 'prepareUpdate'])('client.%s', (method) => {
  test.each(cases)('%s refuses %j before calling Hydra', async (net, list, wrong, right) => {
    genesis.networkId = net;
    const err = await forEndpoint('http://hydra.example')
      [method](bodyWith(list))
      .catch((e) => e);
    expect(err.status).toBe(400);
    expect(err.code).toBe('CREDENTIAL_PREFIX_NETWORK_MISMATCH');
    expect(err.message).toContain(`"${wrong}"`);
    expect(err.message).toContain(`"${right}"`);
    expect(err.message).toContain(net);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test.each([
    ['Testnet', ['drep', 'pool']],
    ['Mainnet', ['drep', 'pool']],
    ['Testnet', ['stake_test']],
    ['Mainnet', ['stake']],
  ])('%s passes %j', async (net, list) => {
    genesis.networkId = net;
    await forEndpoint('http://hydra.example')[method](bodyWith(list));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/v1/admin/ballots/:id/prepare', () => {
  const app = buildApp((a) => a.use('/api/v1/admin/ballots', adminBallots));
  const cookie = `token=${mintToken({ userId: 'addr_test1admin', secret: SECRET })}`;
  const post = (body) =>
    request(app)
      .post('/api/v1/admin/ballots/507f1f77bcf86cd799439011/prepare')
      .set('Cookie', cookie)
      .send({ endpoint: 'http://hydra.example', ...body });

  beforeEach(() => {
    jest.spyOn(Ballot, 'findById').mockResolvedValue({ _id: 'b1', save: async () => {} });
  });
  afterEach(() => jest.restoreAllMocks());

  test.each(cases)('%s answers 400 for %j', async (net, list, wrong, right) => {
    genesis.networkId = net;
    const res = await post(bodyWith(list));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('CREDENTIAL_PREFIX_NETWORK_MISMATCH');
    expect(res.body.message).toContain(`"${wrong}"`);
    expect(res.body.message).toContain(`"${right}"`);
    expect(res.body.message).toContain(net);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test.each(['Testnet', 'Mainnet'])('%s forwards a drep and pool body', async (net) => {
    genesis.networkId = net;
    const res = await post(bodyWith(['drep', 'pool']));
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
