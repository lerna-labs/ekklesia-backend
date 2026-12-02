---
"ekklesia-backend": patch
---

The backend's client timeout for `POST /settle/close` to the Hydra middleware is now 30 minutes by default, set by the new `HYDRA_SETTLE_CLOSE_TIMEOUT_MS` variable, so a close that waits for the contestation deadline no longer fails on the backend side while the head still fans out. A missing, non-numeric or non-positive value uses the default. `__scripts/lifecycle/closeBallot.js` waits the same value plus 2 minutes.
