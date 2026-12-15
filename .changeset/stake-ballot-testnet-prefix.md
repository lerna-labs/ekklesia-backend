---
"ekklesia-backend": patch
---

Hydra ballot prepare now lists `stake_test` as the accepted stake credential on testnets and `stake` on mainnet, read from the Koios genesis network id. A missing or unrecognized network id stops the prepare with an error.
