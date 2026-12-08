---
"omnesis": patch
---

Show each source only the settings that do something for it. A source a phone or the browser extension pushes no longer offers "Sync every" or attachment settings, only the age limit the gateway applies to what it receives. Sources that also fill analytics tables, such as banking, Slack or Paperless, offer the age limit again, and contacts sources no longer offer one. While a source's collector is offline, its settings are shown as that collector last described them.

Saving settings now behaves as expected in several cases:

- "Save and resync" reads every affected device again when shared and per-device settings change together.
- A refused or pending resync is reported beside the saved values instead of as a failed save.
- A source paused while its settings changed resumes with the new settings.
- A source's own interval, such as twelve hours for bank accounts, applies unless one is set for that source or its type, including when an interval is set for all sources; clearing "Sync every" returns to it.
- An account no longer borrows a sibling account's interval.
- Editing a shared setting of an older source keeps its devices' own folder paths.
- Google Calendar and the Omamobile sources honour their own age limit.
- "Sync every" requires a unit.
