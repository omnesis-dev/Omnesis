// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Said wherever only the pictures or the PDFs of a source are read again. */
export const KEEPS_EVERYTHING =
  "Nothing is deleted. What can no longer be fetched keeps what Omnesis already read from it.";
/** For a source that cannot find those without reading everything. */
export const WHOLE_SOURCE = "The whole source is read again.";
/** What reading a whole source again asks of the owner. */
export const LONG_READ = "This can take long and cannot be stopped, only paused in Sources.";
/** For a service that drops files after a while. */
export const MAY_MISS = "Files the service no longer keeps cannot be fetched.";
/** For a service whose listing leaves out pictures placed inside a message. */
export const MAY_MISS_INLINE = "Pictures placed inside the text of a message can be missed.";
/** For an app that leaves some of its files in the cloud. */
export const MAY_MISS_CLOUD =
  "Files that are only in the cloud, not on the computer, can’t be fetched.";
