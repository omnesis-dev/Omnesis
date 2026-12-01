---
"omnesis": patch
---

The Brain's knowledge saves no longer stall for minutes on a claim that contains a `#` or a word such as `some_name`. Before a save, each claim's sentence is searched for related knowledge, and that text was read as a typed query. A `#word` in it became a tag filter, which switched off the ranker's narrowing by document type, so the search ranked the whole corpus, widened, and ended in a scan that could not match, because knowledge pages carry no tags. A word that splits into several tokens was read as a phrase, which the in-memory ranker cannot serve, so the whole query fell back to ranking in SQLite. Both held the shared search workers for minutes, and unrelated searches waited behind them. The related-knowledge search now matches its text as it stands, word by word, and any search with a tag filter keeps narrowing by its source, type and date filters while it ranks.
