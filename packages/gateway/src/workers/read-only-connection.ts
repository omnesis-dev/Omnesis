// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The read-only SQLite connection a worker thread opens onto a gateway store.
 * Shared by the io workers and the `POST /sql` worker so both open the store
 * the same way: through the cipher build when it is keyed, with the same
 * read-only pragmas.
 */

import Database from "better-sqlite3";
import { openEncryptedSqlite } from "../sqlite-encryption.js";

type Db = Database.Database;

/** The page-cache budget the io workers use when none is configured: 64 MiB. */
export const DEFAULT_WORKER_READ_CACHE_BYTES = 64 * 1024 * 1024;

/**
 * A read-only connection to `path`, through the cipher build when the file is
 * keyed or `cipherBuild` asks for it, with the pragmas every worker read
 * connection shares: `query_only`, and no memory-mapped reads.
 */
export function openWorkerReadOnly(path: string, keyHex?: string, cipherBuild = false): Db {
  // Read-only on a WAL DB opens a snapshot — never touches -shm writes.
  // fileMustExist:true catches mis-configured paths early instead of
  // silently creating an empty DB the rest of the gateway doesn't see.
  const db =
    keyHex || cipherBuild
      ? (openEncryptedSqlite(path, {
          ...(keyHex ? { key: Buffer.from(keyHex, "hex") } : {}),
          readonly: true,
          fileMustExist: true,
          migratePlaintext: false,
        }) as unknown as Db)
      : new Database(path, { readonly: true, fileMustExist: true });
  try {
    // query_only is belt-and-suspenders on top of the readonly flag —
    // SQLite refuses any statement that would mutate state. Cheap.
    db.exec("PRAGMA query_only = ON");
    // Disable mmap for the same belt-and-suspenders reason as elsewhere
    // in the codebase (see writer-worker openWriteConn header).
    db.exec("PRAGMA mmap_size = 0");
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/** A page-cache budget in KiB, defaulting to 64 MiB. */
export function workerCacheKib(cacheSizeBytes?: number): number {
  return Math.max(2, Math.floor((cacheSizeBytes ?? DEFAULT_WORKER_READ_CACHE_BYTES) / 1024));
}
