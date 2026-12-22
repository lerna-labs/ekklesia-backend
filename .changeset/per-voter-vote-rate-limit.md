---
"ekklesia-backend": patch
---

Vote rate limits under `/api/v1/votes` are counted per signed-in voter instead of per IP address, so voters behind one address no longer share a budget. Reading vote packages now counts against the public read limit instead of the 30-a-minute write limit.
