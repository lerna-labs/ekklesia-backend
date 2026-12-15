---
"ekklesia-backend": patch
---

The Hydra prepare calls, including the admin prepare route, now refuse a body whose `acceptedCredentials` lists `stake` on a testnet or `stake_test` on mainnet before it reaches Hydra. The admin route answers 400 with code `CREDENTIAL_PREFIX_NETWORK_MISMATCH`, and the message names the prefix and the network from the Koios genesis network id.
