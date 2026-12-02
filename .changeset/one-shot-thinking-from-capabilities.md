---
"omnesis": patch
---

Single-shot features on the Anthropic API (the entailment verifier and other one-shot completions) now ask each model not to think in the form it accepts, read from the Models API: thinking disabled, thinking between tools only, or, on a model that cannot stop thinking, the lowest effort with room for the answer. A model whose capabilities are unknown is still followed through its refusals. Their token usage is now recorded as spend.
