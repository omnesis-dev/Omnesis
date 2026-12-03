---
"omnesis": patch
---

Keep existing collectors syncing through upgrades and malformed attachments. iMessage history verification skips gaps in message IDs, respects date cutoffs for older databases, and refreshes reactions changed in place. Existing sync positions from older releases are retained; an upgrade verifies history in yielding batches instead of starting over. Collector updates on macOS preserve the installed LaunchAgent's resource class.

Shared attachment parsers handle long whitespace runs and malformed PowerPoint and Excel files without quadratic work or unbounded column allocation. Office archive decompression is capped, and complex attachment parsing runs in a subprocess with time and JavaScript heap limits that override inherited collector flags so one file cannot freeze the collector's event loop. These protections apply to every source that uses the shared extractor. iMessage, Gmail, Google Drive, Outlook and OneDrive enforce actual content byte limits even when a file's advertised size is smaller.

Transcriber status checks the runtime as well as installed model weights, reports why it cannot run, and retries unavailable runtime loads. The CLI also uses the runtime verdict offered by older gateways, and existing source transcription retry state remains intact.

Fresh deletion confirmations continue on quiet syncs for affected Apple sources and OneDrive, so a collector restart or an unchanged source cannot leave confirmed deletions permanently indexed. Transient and authentication failures while downloading Google and Microsoft attachments retain the page for retry instead of silently advancing past it.

Snapshot-based deletion respects import-only age limits, including pending and replicated deletion evidence. Completed raw inventories can certify membership across all ages, so genuinely removed older items still earn deletion through the normal corroboration and delay safeguards. Filtered or legacy observations cannot borrow that authority, including across collector upgrades and gateway restarts. Narrowing an import window keeps existing history, and configuration changes revoke stale queued deletion work. Membership projection stays off the gateway writer.

Android Health Connect recovers deletions missed after expired change tokens through complete authorized table inventories, with daily then weekly confirmation. Incomplete permissions, reads or oversized inventories preserve existing rows. Interrupted ordinary history pagination keeps its checkpoint, and health sync and membership encoding run off the UI thread.
