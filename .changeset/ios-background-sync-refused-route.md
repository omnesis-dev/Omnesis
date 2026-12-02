---
"omnesis": patch
---

On an iPhone or iPad that reaches its gateway through the relay or the home network, a background sync no longer fails with "Could not connect to the server." when the app wakes after iOS suspended it. The app's local route to the gateway is repaired and the request sent again, so Apple Health, Movement and Places keep syncing in the background instead of showing "Last sync failed" until the app is opened.
