---
"omnesis": minor
---

The browser extension now follows your gateway to its other addresses. When the gateway gets a Tailscale name or an address on the Omnesis relay after you paired the browser, the extension learns it by itself, uses it when the address you paired with cannot be reached, and goes back when that one answers again. There is nothing to pair again, and an address must prove that it is your gateway before the extension sends it anything private. This needs both the new gateway and the new extension; an older one on either side works as before.
