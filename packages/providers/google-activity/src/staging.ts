// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { readSecretJsonFile, writeSecretJsonFile } from "@omnesis/core";
import { SyncError } from "@omnesis/types";
import { localFault } from "./archive.js";
import type { StagedRecord } from "./families.js";

/** How many records one staged file, and so one sync page, holds. */
export const STAGE_CHUNK_EVENTS = 1000;

/**
 * Where a downloaded export waits between being read and being stored.
 *
 * An export can hold years of activity, far more than one sync page should
 * carry. So it is read once, straight after the download, into numbered files
 * of normalized records; each later page stores one file and the cursor counts
 * them off. A page that fails is repeated from the same file, and a sync that
 * is cut short resumes where the cursor says, without downloading again.
 *
 * The files go through the install's secret-file store, so they are encrypted
 * wherever the rest of the account's state is.
 */
export class Staging {
  private readonly root: string;

  constructor(
    stateDir: string,
    private readonly configDir: string,
  ) {
    this.root = join(stateDir, "staging");
  }

  private dir(stageId: string): string {
    return join(this.root, stageId);
  }

  private chunkPath(stageId: string, index: number): string {
    return join(this.dir(stageId), `chunk-${String(index).padStart(6, "0")}.json`);
  }

  /** A writer that fills numbered files of at most {@link STAGE_CHUNK_EVENTS} records. */
  async writer(stageId: string): Promise<StageWriter> {
    await rm(this.dir(stageId), { recursive: true, force: true });
    await mkdir(this.dir(stageId), { recursive: true, mode: 0o700 });
    return new StageWriter((index, events) =>
      writeSecretJsonFile(this.chunkPath(stageId, index), events, { configDir: this.configDir }),
    );
  }

  async readChunk(stageId: string, index: number): Promise<StagedRecord[]> {
    const events = await readSecretJsonFile<StagedRecord[]>(this.chunkPath(stageId, index), {
      configDir: this.configDir,
    });
    if (!events) throw new Error(`Staged export ${stageId} is missing part ${index}.`);
    return events;
  }

  async remove(stageId: string): Promise<void> {
    await rm(this.dir(stageId), { recursive: true, force: true });
  }

  /** Remove every staged export except the ones still being stored. */
  async removeAllExcept(keep: ReadonlySet<string>): Promise<void> {
    const entries = await readdir(this.root).catch(() => [] as string[]);
    await Promise.all(
      entries.filter((entry) => !keep.has(entry)).map((entry) => this.remove(entry)),
    );
  }
}

export class StageWriter {
  private buffer: StagedRecord[] = [];
  private written = 0;
  private pending: Promise<unknown> = Promise.resolve();
  private failure: unknown;

  constructor(
    private readonly writeChunk: (index: number, events: StagedRecord[]) => Promise<unknown>,
  ) {}

  /** Add one record. Synchronous, so a stream parser can call it per record. */
  add(event: StagedRecord): void {
    this.buffer.push(event);
    if (this.buffer.length >= STAGE_CHUNK_EVENTS) this.flush();
  }

  private flush(): void {
    if (this.buffer.length === 0) return;
    const events = this.buffer;
    const index = this.written++;
    this.buffer = [];
    this.pending = this.pending
      .then(() => this.writeChunk(index, events))
      .catch((err: unknown) => {
        this.failure ??= err;
      });
  }

  /** Resolves once every file handed over so far is on disk. */
  async drain(): Promise<void> {
    await this.pending;
  }

  /**
   * Write what is left and return how many files were written. A file that
   * could not be written says nothing about the export, so it fails the sync
   * as something to try again.
   */
  async finish(): Promise<number> {
    this.flush();
    await this.pending;
    if (this.failure) {
      throw (
        localFault(this.failure) ??
        new SyncError("transient", "The export could not be stored on this computer.", {
          cause: this.failure,
        })
      );
    }
    return this.written;
  }
}
