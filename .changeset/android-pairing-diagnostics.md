---
"omnesis": patch
---

Show a safe diagnostic reference when Android pairing fails, identifying device preparation, gateway exchange, credential storage, or session startup. Check that a newly created StrongBox encryption key works before using it, and fall back to the ordinary Android Keystore if it does not. Recover a stranded unusable key from a failed first pairing when no encrypted values or legacy migration remain, preserving keys that protect saved data.
