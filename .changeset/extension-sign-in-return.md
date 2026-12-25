---
"omnesis": minor
---

The browser extension brings a provider's sign-in back to the portal. When the sign-in ends on a `localhost` page that does not open on your computer, the extension passes its address to the portal it is paired with, and the tab says "Signed in". It uses Chrome's `webNavigation` permission, limited to `localhost` pages that failed to load.
