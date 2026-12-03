---
"ekklesia-backend": patch
---

Update the locked `ws` to 7.5.14, the patched release for GHSA-37g9-w4hg-h9qr (memory exhaustion through automatic pong responses, reached through `@cardano-ogmios/client`). Update the locked `cross-spawn` to 7.1.2, the patched release for GHSA-ghv9-86vm-4v8m (command injection on Windows when spawning batch files).
