// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** The part of yauzl this package uses; the library ships no types of its own. */
declare module "yauzl" {
  import type { EventEmitter } from "node:events";
  import type { Readable } from "node:stream";

  export interface Entry {
    fileName: string;
    uncompressedSize: number;
  }

  export interface ZipFile extends EventEmitter {
    readEntry(): void;
    openReadStream(entry: Entry, callback: (err: Error | null, stream?: Readable) => void): void;
    close(): void;
  }

  export function open(
    path: string,
    options: { lazyEntries: boolean; autoClose?: boolean },
    callback: (err: Error | null, zipfile?: ZipFile) => void,
  ): void;

  export function fromBuffer(
    buffer: Buffer,
    options: { lazyEntries: boolean },
    callback: (err: Error | null, zipfile?: ZipFile) => void,
  ): void;

  const yauzl: { open: typeof open; fromBuffer: typeof fromBuffer };
  export default yauzl;
}
