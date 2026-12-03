---
"omnesis": patch
---

Android no longer deletes a voice recording made in the running app when it clears leftover audio before saving a note. The cleanup used to judge recordings by file timestamps, so a recording whose timestamp read earlier than the app's start, for example after the phone's clock stepped back, could be removed before its note was saved and the dictation lost.
