---
"omnesis": patch
---

The portal can show its interface in Italian as well as English. A browser follows its own language preferences until a language is chosen under Settings → Language, which that browser remembers. The new `locale` config key (`auto`, `en` or `it`) sets the default for every browser that has not chosen and is advertised on `GET /status`. Relative times, dates and numbers in the portal follow the chosen language. Text without a translation stays in English.
