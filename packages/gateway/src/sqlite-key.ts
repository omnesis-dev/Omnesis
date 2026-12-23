// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Give a freshly opened handle the key of an encrypted Omnesis SQLite store, in hex. */
export function applySqliteKey(db: { pragma(source: string): unknown }, keyHex: string): void {
  db.pragma("cipher='sqlcipher'");
  db.pragma("legacy=4");
  db.pragma(`key='${keyHex}'`);
}
