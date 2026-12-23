// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** What the row reader pool, its threads and the search workers exchange. */

/** What a search worker needs to share its rows with the readers. */
export interface RowReaderLink {
  /** Name of the `BroadcastChannel` every live reader takes jobs from. */
  channel: string;
  /** One `Int32`: how many readers are up. The pool writes it. */
  live: SharedArrayBuffer;
}

export interface RowReaderInit {
  channel: string;
  indexDbPath: string;
  /** Hex encryption key for `index.db` under storage encryption (omitted when off). */
  indexDbKeyHex?: string;
  backgroundWorkerNice: number;
}

/** The reader has its handle open and takes jobs. */
export type RowReaderToMain = "ready";

/** Close the handle and exit. */
export type MainToRowReader = "stop";
