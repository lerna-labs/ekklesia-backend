---
"ekklesia-backend": patch
---

While voting is open on a Hydra ballot with provisional results disabled, public endpoints no longer return per-option results or another voter's choices, and mark the affected response with `resultsHidden: true`. Turnout counts and a signed-in voter's view of their own vote are unchanged.
