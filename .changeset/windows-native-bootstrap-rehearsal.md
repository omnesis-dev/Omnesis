---
"@omnesis/platform": patch
---

The first Windows native operation on a computer that has not yet set up the protected helper for this version now loads the files that setup reads, under its own 30-second allowance and before the operation's deadline starts. On a freshly provisioned machine those reads could take the whole initialization allowance and refuse the operation. An initialization timeout now also states how long that load took.
