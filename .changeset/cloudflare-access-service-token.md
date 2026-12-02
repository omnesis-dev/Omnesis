---
"omnesis": patch
---

A collector and the CLI can reach a gateway behind Cloudflare Access with a per-machine service token: `omnesis gateway access-token set|show|clear`, the installer's `--access-client-id` and `--access-client-secret-file` for `--collector`, or the `OMNESIS_ACCESS_CLIENT_ID`, `OMNESIS_ACCESS_CLIENT_SECRET` or `OMNESIS_ACCESS_CLIENT_SECRET_FILE`, and `OMNESIS_ACCESS_GATEWAY_URL` variables. The token is saved like the device token and sent only to the gateway it was set for. A refusal by Cloudflare is reported as such. Without a service token nothing changes.
