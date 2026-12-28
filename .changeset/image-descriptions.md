---
"omnesis": minor
---

Omnesis can write a short description of each picture it keeps a small copy of: phone photos, picture attachments and image files. Assign the new `image-captioner` role to a chat model that reads pictures, on an HTTP backend, Anthropic, Codex or Claude Code, and the descriptions become searchable text that the agent and connected agents read with the picture, always labelled as written by AI. Every picture an agent finds comes with its description, and every picture linked to what it finds with the start of it. The role is off until you assign it. Pictures already kept are described too, newest first; set `inference.imageCaptions.describeExisting` to `false` to describe only new ones. A remote model receives the small copy of every picture it describes, with the same consent as any other remote model.
