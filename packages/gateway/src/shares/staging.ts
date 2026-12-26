// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes, subtle } from "node:crypto";
import { mkdir, open, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type Database from "better-sqlite3";

// A fresh one-use key lives only in the pending database row. Temporary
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
  async discard(id: string) {
    // A deletion marker can originate from an imported historical note.
    if (!/^[a-f0-9-]{36}$/.test(id)) return;
    await rm(join(this.dir, id), { force: true });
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
    const pending = db.prepare(
      "SELECT 1 FROM note_share_items WHERE item_key=? AND secret IS NOT NULL",
    );
    for (const id of names) {
      if (/^[a-f0-9-]{36}$/.test(id) && !pending.get(id)) await this.discard(id);
    }
  }
}
