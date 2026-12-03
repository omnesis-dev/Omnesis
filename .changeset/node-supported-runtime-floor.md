---
"@omnesis/cli": patch
"@omnesis/core": patch
"@omnesis/gateway": patch
"@omnesis/agent-integration": patch
---

Require Node 24.22.1 or newer within Node 24, or Node 26.12.1 or newer, matching mandatory confidential-inference dependencies. Installation preflight also refuses an unsupported Node when npm engine checks are disabled. The installer selects a supported Node before updating; source and package update preflights refuse unsupported targets before changing packages, the checkout, or services. Managed service runtimes are checked alongside the interactive runtime where their selection can be read. Application startup refuses unsupported Node before loading configuration, so older package updaters cannot silently restart an unqualified target. Upgrade Node in both your terminal and service runtime selections before using an older updater.
