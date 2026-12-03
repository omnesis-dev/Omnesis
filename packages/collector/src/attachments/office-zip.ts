// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Readable } from "node:stream";
import type JSZip from "jszip";

/** Limits apply to actual inflated bytes, including archives with forged size metadata. */
export const OFFICE_ZIP_MAX_PART_BYTES = 32 * 1024 * 1024;
export const OFFICE_ZIP_MAX_TOTAL_BYTES = 128 * 1024 * 1024;

/** One extraction's running decompression budget, shared by every part it reads. */
export class OfficeZipReader {
  private remaining = OFFICE_ZIP_MAX_TOTAL_BYTES;

  constructor(private readonly zip: JSZip) {}

  async text(path: string): Promise<string | null> {
    const file = this.zip.file(path);
    if (!file) return null;
    return (await this.read(file, true)).toString("utf8");
  }

  /** Mammoth opens its own ZIP; validate every entry before handing it the same bytes. */
  async validateAll(): Promise<void> {
    for (const file of Object.values(this.zip.files)) {
      if (!file.dir) await this.read(file, false);
    }
  }

  private read(file: JSZip.JSZipObject, retain: boolean): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const stream = file.nodeStream("nodebuffer") as unknown as Readable;
      const chunks: Buffer[] = [];
      let partBytes = 0;
      let done = false;
      stream
        .on("data", (chunk: Buffer) => {
          if (done) return;
          partBytes += chunk.length;
          this.remaining -= chunk.length;
          if (partBytes > OFFICE_ZIP_MAX_PART_BYTES || this.remaining < 0) {
            done = true;
            stream.destroy();
            reject(new Error("Office archive exceeds its decompressed-byte budget"));
            return;
          }
          if (retain) chunks.push(chunk);
        })
        .on("error", (err: Error) => {
          if (done) return;
          done = true;
          reject(err);
        })
        .on("end", () => {
          if (done) return;
          done = true;
          resolve(Buffer.concat(chunks));
        });
    });
  }
}
