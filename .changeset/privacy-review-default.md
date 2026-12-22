---
"omnesis": minor
---

Privacy review now uses the Agent model when no reviewer is assigned, including on existing installations. Reviews still run separately without tools. Choose a Privacy reviewer in Settings → Models to override the default, or clear the override to follow the Agent model again. If a selected reviewer is unavailable, Omnesis will not switch providers or release answers automatically.

Brain agent, Watch compiler, Watch judge and Entailment verifier also follow Agent unless individually overridden. Existing overrides stay in place. Brain and Watches still require their respective Omnesis Lab opt-ins. To stop either feature, turn it off in Lab. Clearing its model restores the Agent default.
