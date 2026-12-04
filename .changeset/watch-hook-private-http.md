---
"@omnesis/gateway": patch
---

Require every resolved address of an owner-entered plain HTTP watch hook to be private, loopback, link-local or Tailscale. Refuse public mapped IPv4 and other special-purpose addresses before sending; HTTPS remains available for public hooks.
