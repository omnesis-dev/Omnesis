---
"omnesis": patch
---

Two updates that start at the same moment on a host whose previous update was interrupted no longer fail with a "no such file or directory" error, or both proceed. One clears the interrupted update's lock and runs; the other reports that another update is running, or waits for it when asked to. This applies to `omnesis update`, to a source install's launcher and to the installer.
