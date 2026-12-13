// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile } from "@omnesis/core";
import { localFilesStateSpec } from "./state.js";
import type { LocalFileState } from "./types.js";

interface Publication {
  generation: number;
  tail: Promise<void>;
}

// A timed-out provider instance can still finish after its replacement starts.
// Publication is shared only by instances writing the same source-owned file.
const publications = new Map<string, Publication>();

/** Identity survives a cursor reset; extraction checkpoints still belong to the gateway. */
export class FileIdentityStore {
  private memory: Record<string, LocalFileState> = {};
  private readonly publication: Publication;

  constructor(private readonly directory: string | undefined) {
    this.publication = (directory && publications.get(directory)) || {
      generation: 0,
      tail: Promise.resolve(),
    };
    if (directory) publications.set(directory, this.publication);
  }

  async begin(): Promise<{ generation: number; fileMap: Record<string, LocalFileState> }> {
    const generation = ++this.publication.generation;
    await this.publication.tail;
    return { generation, fileMap: await this.read() };
  }

  async read(): Promise<Record<string, LocalFileState>> {
    if (!this.directory) return this.memory;
    let raw: string;
    try {
      raw = await readFile(join(this.directory, "file-identities.json"), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
    const state = localFilesStateSpec.decode(JSON.parse(raw) as unknown);
    // Corrupt identity state must never quietly mint replacement documents.
    if (!state)
      throw new Error("Local file identity state is unreadable; restore it before resyncing");
    return state.fileMap;
  }

  async write(
    fileMap: Record<string, LocalFileState>,
    generation = this.publication.generation,
  ): Promise<void> {
    const write = this.publication.tail.then(async () => {
      if (generation !== this.publication.generation) {
        throw new Error("Local file sync was superseded by a newer read");
      }
      if (!this.directory) {
        this.memory = structuredClone(fileMap);
        return;
      }
      await atomicWriteFile(
        join(this.directory, "file-identities.json"),
        JSON.stringify({ version: 1, fileMap }),
        { mode: 0o600, ensureDir: true },
      );
    });
    this.publication.tail = write.catch(() => {});
    await write;
  }
}
