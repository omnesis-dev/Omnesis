---
"omnesis": minor
---

Browser capture skips more private pages and redacts credentials. The extension now skips pages with a one-time-code or payment-card field (including inside open shadow roots), multi-factor, API-key, token, Cloudflare Access and token-link paths, and a built-in list of mail, messaging and password-manager sites that applies before any collector connects. Bearer tokens, JWTs, private keys, API keys with a known prefix, and credential-looking values assigned to a credential's name (`password: …`, `DB_PASSWORD=…`) shown on a page are replaced with `[redacted]` in the browser, and again by the gateway on ingest.

The gateway also judges every captured page and visit against the capture settings on ingest and redacts their titles, text, addresses and metadata, so an older extension cannot store what a current one would skip or redact. Pages and visits stored before this release are left as they are.
