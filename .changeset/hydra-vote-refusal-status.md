---
"ekklesia-backend": patch
---

Vote submission now returns a Hydra refusal, such as an ineligible credential, with a 4xx status (a Hydra 401 is returned as 400), its code and its reason. Network failures, timeouts and Hydra 5xx answers still return 502.
