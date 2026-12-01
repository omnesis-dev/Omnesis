---
"omnesis": patch
---

A fleet update of an OpenClaw or Hermes integration is no longer left reading "dispatched" for an hour when the gateway restarts while the integration updates. The plugin keeps a result it could not send and reports it, with the update it is running, when it reconnects, and the device's row is settled on that connection: installed when the harness runs the requested build, failed when it has neither an update running nor a result. The plugin also reports failure, and leaves the harness running, when `omnesis update` left its plugin unchanged: an update a plugin runs for itself now exits non-zero when that plugin's refresh fails or the host's update has no such integration to refresh. A gateway or plugin from before this change keeps the previous behaviour.
