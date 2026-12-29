---
"omnesis": minor
---

With Image Understanding on in Omnesis Lab, the Immich source can keep small copies of your photos, and of a still from each video, so they are found by what they show and can be described. It is off for each source until you turn on **Keep small image copies** in its settings, and needs an Immich API key with the `asset.view` permission. Without it the source reads text and metadata only, as before.

Every source that keeps small copies also has a **Describe pictures** setting. Turned off, none of its pictures are sent to the image description model; they are still found by what they show, and descriptions the source provides itself, such as those in Immich, are still read.
