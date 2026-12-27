// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes, subtle } from "node:crypto";
import { mkdir, open, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { RenderedDocumentPreview } from "@omnesis/source-sdk";
import type Database from "better-sqlite3";

const COPY_SUFFIX = ".copy";

// A fresh one-use key lives only in the unfinished database row. Temporary
// pixels never enter the corpus database, its journal or a database backup.
export class ShareStaging {
  constructor(private readonly dir: string) {}
  async put(id: string, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const secret = randomBytes(32);
    const key = await subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt"]);
    const iv = randomBytes(12);
    const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const f = await open(join(this.dir, id), "wx", 0o600);
    try {
      await f.writeFile(Buffer.concat([iv, Buffer.from(ciphertext)]));
      await f.sync();
    } finally {
      await f.close();
    }
    return secret.toString("base64");
  }
  async get(id: string, secret: string): Promise<Uint8Array> {
    const bytes = await readFile(join(this.dir, id));
    const key = await subtle.importKey("raw", Buffer.from(secret, "base64"), "AES-GCM", false, [
      "decrypt",
    ]);
    return new Uint8Array(
      await subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12) }, key, bytes.subarray(12)),
    );
  }
  // The small copy waits beside the upload it was made from, under its own
  // key, until the document it belongs to is written.
  async putCopy(id: string, copy: RenderedDocumentPreview): Promise<string> {
    const name = id + COPY_SUFFIX;
    await rm(join(this.dir, name), { force: true });
    const { bytes, ...shape } = copy;
    return this.put(name, Buffer.concat([Buffer.from(JSON.stringify(shape) + "\n"), bytes]));
  }
  async getCopy(id: string, secret: string): Promise<RenderedDocumentPreview> {
    const staged = await this.get(id + COPY_SUFFIX, secret);
    const end = staged.indexOf(0x0a);
    const shape = JSON.parse(new TextDecoder().decode(staged.subarray(0, end))) as Omit<
      RenderedDocumentPreview,
      "bytes"
    >;
    return { ...shape, bytes: staged.subarray(end + 1) };
  }
  async discard(id: string) {
    // A deletion marker can originate from an imported historical note.
    if (!/^[a-f0-9-]{36}$/.test(id)) return;
    await rm(join(this.dir, id), { force: true });
  }
  async discardCopy(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) return;
    await rm(join(this.dir, id + COPY_SUFFIX), { force: true });
  }
  // Run before admitting any new uploads, to avoid sweeping a file between
  // its fsync and the commit that gives it an owner.
  async reconcile(db: Database.Database) {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
    // An upload belongs to an item still to be read, a copy to one already read.
    const owner = db.prepare(
      "SELECT 1 FROM note_share_items WHERE item_key=? AND pending=? AND secret IS NOT NULL",
    );
    for (const name of names) {
      const copy = name.endsWith(COPY_SUFFIX);
      const id = copy ? name.slice(0, -COPY_SUFFIX.length) : name;
      if (owner.get(id, copy ? 0 : 1)) continue;
      await (copy ? this.discardCopy(id) : this.discard(id));
    }
  }
}
