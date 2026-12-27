---
"omnesis": minor
"@omnesis/collector": minor
"@omnesis/core": minor
"@omnesis/gateway": minor
"@omnesis/provider-google": minor
"@omnesis/provider-google-activity": minor
"@omnesis/provider-notion": minor
"@omnesis/provider-outlook": patch
"@omnesis/provider-strava": minor
"@omnesis/source-sdk": minor
---

Setting up Google is now one short step per Google page, each with its link, the exact field names, and every value on its own line with a copy button. Notion and Strava guides are rewritten the same way. When a provider refuses the client ID or secret, Omnesis asks for them again instead of stopping there, and declining a sign-in reads as cancelled rather than as an error. With **Sign in from any device** turned on in Omnesis Lab, a sign-in that did not come back lists every way it can, so you pick one.
