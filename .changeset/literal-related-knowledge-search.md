---
"omnesis": patch
---

The Brain's knowledge saves no longer stall for minutes when a claim contains a `#`. Before a save, each claim's sentence is searched for related knowledge, and that text was read as a typed query: a `#word` in it became a tag filter. A tag filter switched off the ranker's narrowing by document type, so the search ranked the whole corpus, widened, and ended in a scan that could not match, because knowledge pages carry no tags. Those scans also held the shared search workers, so unrelated searches waited behind them. The related-knowledge search now matches its text as it stands, and any search with a tag filter keeps narrowing by its source, type and date filters while it ranks.
