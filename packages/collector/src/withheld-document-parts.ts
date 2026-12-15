// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync, createLogger } from "@omnesis/core";
import type { WithheldDocumentParts } from "@omnesis/gateway-client";

const log = createLogger("collector:withheld-parts");

/** The file, in the collector's config directory, that holds the record. */
export const WITHHELD_PARTS_FILE = "withheld-document-parts.json";

interface WithheldPartsFile {
  version: 1;
  /** By source: the external ids of the later parts withheld from the gateway. */
  sources: Record<string, string[]>;
}

/**
 * The later parts of split documents this collector withheld from a gateway
 * that does not store them, by source. Ids only, persisted in the config
 * directory so a restart keeps them.
 *
 * A gateway without `documentItems` receives each split whole as its first
 * part (see `legacyDocuments`). Once a gateway that stores parts is reached,
 * each source named here reads everything again in place — its cursor set
 * aside for one run, nothing deleted — so its whole documents are written,
 * and the record of that source is settled when that run completes. A part
 * withheld again during the run keeps the source named.
 */
export class WithheldDocumentPartsLedger implements WithheldDocumentParts {
  private readonly path: string;
  private readonly sources = new Map<string, Set<string>>();
  /** Bumped by every new record of a source, so a re-read settles only what preceded it. */
  private readonly generations = new Map<string, number>();

  constructor(configDir: string) {
    this.path = join(configDir, WITHHELD_PARTS_FILE);
    for (const [sourceId, ids] of Object.entries(this.read().sources)) {
      this.sources.set(sourceId, new Set(ids));
      this.generations.set(sourceId, 0);
    }
  }

  record(sourceId: string, externalIds: readonly string[]): void {
    if (externalIds.length === 0) return;
    const ids = this.sources.get(sourceId) ?? new Set<string>();
    const before = ids.size;
    for (const id of externalIds) ids.add(id);
    // Any withholding, of a part already named or not, means a re-read in
    // progress did not write it.
    this.generations.set(sourceId, (this.generations.get(sourceId) ?? 0) + 1);
    if (ids.size === before && this.sources.has(sourceId)) return;
    this.sources.set(sourceId, ids);
    log.info(
      `Withheld ${ids.size - before} later part(s) of ${sourceId} from a gateway that does not store document parts; they are written once it does`,
    );
    this.persist();
  }

  ids(sourceId: string): ReadonlySet<string> {
    return this.sources.get(sourceId) ?? new Set();
  }

  /** The sources whose later parts are still withheld. */
  pendingSources(): string[] {
    return [...this.sources.keys()];
  }

  /**
   * A token for a re-read of `sourceId` starting now, or `undefined` when
   * nothing of it is withheld. Pass it to {@link settle} once the re-read
   * completes.
   */
  beginReread(sourceId: string): number | undefined {
    return this.sources.has(sourceId) ? (this.generations.get(sourceId) ?? 0) : undefined;
  }

  /**
   * Forget what was withheld from `sourceId` once a re-read begun with
   * `token` has written everything again, unless more was withheld since.
   */
  settle(sourceId: string, token: number): void {
    if (!this.sources.has(sourceId) || this.generations.get(sourceId) !== token) return;
    this.sources.delete(sourceId);
    this.generations.delete(sourceId);
    log.info(`Wrote the withheld later parts of ${sourceId} again in place`);
    this.persist();
  }

  private read(): WithheldPartsFile {
    if (!existsSync(this.path)) return { version: 1, sources: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as unknown;
      if (isWithheldPartsFile(parsed)) return parsed;
      log.warn(`Ignoring ${WITHHELD_PARTS_FILE}: not a record this build reads`);
    } catch (err) {
      log.warn(
        `Ignoring ${WITHHELD_PARTS_FILE}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return { version: 1, sources: {} };
  }

  private persist(): void {
    const file: WithheldPartsFile = {
      version: 1,
      sources: Object.fromEntries([...this.sources].map(([id, ids]) => [id, [...ids]])),
    };
    try {
      atomicWriteFileSync(this.path, JSON.stringify(file), { mode: 0o600, ensureDir: true });
    } catch (err) {
      log.warn(
        `Could not save ${WITHHELD_PARTS_FILE}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

function isWithheldPartsFile(value: unknown): value is WithheldPartsFile {
  if (typeof value !== "object" || value === null) return false;
  const file = value as Record<string, unknown>;
  if (file.version !== 1) return false;
  const sources = file.sources;
  if (typeof sources !== "object" || sources === null || Array.isArray(sources)) return false;
  return Object.values(sources).every(
    (ids) => Array.isArray(ids) && ids.every((id) => typeof id === "string"),
  );
}
