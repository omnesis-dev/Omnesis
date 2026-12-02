---
"omnesis": patch
---

`omnesis devices pair --ttl` mints a pairing code that lasts from one minute to two hours, and the gateway refuses a code lifetime outside that range. `omnesis pair --code-file <file>` (or `-` for standard input) redeems a code read from an owner-only file, and the installer's `--collector --code-file <file>` or `OMNESIS_PAIRING_CODE_FILE` keeps the code off every command line.
