// acceptedCredentialsFor picks the stake HRP from the Koios genesis network id.

import { jest } from '@jest/globals';

jest.unstable_mockModule('../schema/Question.js', () => ({ Question: {} }));
jest.unstable_mockModule('../helper/cardanoEpochs.js', () => ({
  epochForDate: async () => 1,
  loadGenesis: async () => ({}),
}));

const { acceptedCredentialsFor } = await import('../__scripts/scaffold/common/hydraPrepare.js');

const groups = { voterGroups: [{ group: 'stake' }] };
const legacy = { voterType: 'stakeholder' };

describe('acceptedCredentialsFor', () => {
  test.each([
    ['voterGroups', groups],
    ['voterType', legacy],
  ])('mainnet stake ballot lists stake (%s)', (_n, ballot) => {
    expect(acceptedCredentialsFor(ballot, 'Mainnet')).toEqual(['stake']);
  });

  test.each([
    ['voterGroups', groups],
    ['voterType', legacy],
  ])('testnet stake ballot lists stake_test (%s)', (_n, ballot) => {
    expect(acceptedCredentialsFor(ballot, 'Testnet')).toEqual(['stake_test']);
  });

  test('drep and pool entries are the same on both networks', () => {
    const b = { voterGroups: [{ group: 'drep' }, { group: 'pool' }] };
    for (const net of ['Mainnet', 'Testnet']) {
      expect(acceptedCredentialsFor(b, net)).toEqual(['drep', 'pool']);
    }
  });

  test.each([undefined, null, '', 'preprod', 'mainnet'])('unknown network %p throws', (net) => {
    expect(() => acceptedCredentialsFor(groups, net)).toThrow(/Unrecognized Cardano network id/);
  });
});
