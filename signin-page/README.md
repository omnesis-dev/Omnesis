# Sign-in page

`https://signin.omnesis.app` is where Google, Notion and Strava can send a browser at the end of a
sign-in, for people who sign in from a browser tab on a computer other than the collector. It is
optional: a sign-in that ends on `localhost` works without it.

- `/start` notes in the browser's own storage which gateway began the sign-in, then opens the provider.
- `/return` finds that entry, deletes it and sends the browser to `<gateway>/oauth/callback`.

These are static files. The host sees the provider's one-time code in the request for `/return`, but
not the gateway's address, and the code is worthless without the client secret,
which stays on the collector. Outlook does not use the page because its client has no secret.

`public/providers.js` lists the only sign-in pages it opens. To host your own copy, serve `public/`
over https and enter its `/return` address in the provider's credentials in Omnesis and in the
provider's console. The host has to answer `/start` with `start.html` and `/return` with
`return.html`, and send the headers in `public/_headers`, a format Cloudflare reads and other hosts
may not.

`npx wrangler deploy --config signin-page/wrangler.jsonc` publishes it. The `signin-page` workflow
checks it on pull requests and deploys only when started by hand.
