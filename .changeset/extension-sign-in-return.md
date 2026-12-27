---
"omnesis": minor
---

The browser extension can bring a provider's sign-in back to the portal while the experimental **Sign in from any device** feature is on. When the sign-in ends on a `localhost` page that does not open on your computer, the extension passes its address to the portal it is paired with. It uses Chrome's `webNavigation` permission, limited to `localhost` pages that failed to load.
