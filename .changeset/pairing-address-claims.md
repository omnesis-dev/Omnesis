---
"omnesis": patch
---

Pairing instructions and the Connect an agent dialog only offer addresses that work. The Devices page and `omnesis devices pair` pick an address the new device can reach and trust, add the gateway's certificate fingerprint where it is needed, and explain why other addresses are left out. An address Tailscale Funnel opens to the Internet is described as working from anywhere, and Antigravity is no longer sent to an address whose certificate it refuses. A gateway that listens only on its own computer (`OMNESIS_BIND=127.0.0.1`) is offered at the address of its reverse proxy, never at home-network or Tailscale addresses nothing answers on.
