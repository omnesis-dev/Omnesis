---
"omnesis": minor
---

Browser capture skips more private pages and redacts credentials. The extension now skips pages with a one-time-code or payment-card field (including inside open shadow roots), multi-factor, API-key, token, Cloudflare Access and token-link paths, and a built-in list of mail, messaging and password-manager sites that applies before any collector connects. Bearer tokens, JWTs, private keys, API keys with a known prefix, and credential-looking values assigned to a credential's name (`password: …`, `DB_PASSWORD=…`) shown on a page are replaced with `[redacted]` in the browser, and again by the gateway on ingest.

The gateway independently checks every captured page and visit against URL, host and capture-policy restrictions on ingest and redacts their titles, text, addresses and metadata, including submissions from older extensions. Sensitive-form checks require an updated extension because only the browser can inspect the page DOM; these checks include accessible open shadow roots. Pages and visits stored before this release are left as they are.
