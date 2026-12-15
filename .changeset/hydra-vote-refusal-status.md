---
"ekklesia-backend": patch
---

Vote submission now returns a Hydra refusal, such as an ineligible credential, with its 4xx status, code and reason. Network failures, timeouts and Hydra 5xx answers still return 502.
