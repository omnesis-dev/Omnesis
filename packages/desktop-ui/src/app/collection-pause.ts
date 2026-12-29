// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Model } from "../runtime/model.js";
import { LibraryRefusal, pathPart } from "../library/api.js";
import type { Library, SourceRow } from "../library/library.js";
import type { Preferences } from "./preferences.js";

const PREFERENCE = "pausedSources";
const pausedSources = z.record(z.string(), z.array(z.string()));

/**
 * The sources only this computer collects. A source that others collect too is left out: pausing it
 * would stop them as well.
 */
export function ownSources(
  sources: readonly SourceRow[],
  collector: string | undefined,
): SourceRow[] {
  if (collector === undefined) return [];
  return sources.filter(
    ({ deviceId, members }) =>
      deviceId === collector && (members ?? []).every((member) => member === collector),
  );
}

/**
 * Pauses collecting on this computer, and remembers which sources it paused for each library, so
 * that resuming turns on exactly those and leaves alone the ones the owner paused one by one.
 */
export class CollectionPause extends Model {
  readonly #preferences: Preferences;
  readonly #record: (error: unknown) => void;
  readonly #note: (line: string) => void;
  #working = false;

  /** `note` hears what each pause and resume did, as counts of sources only. */
  constructor(
    preferences: Preferences,
    record: (error: unknown) => void,
    note: (line: string) => void = () => {},
  ) {
    super();
    this.#preferences = preferences;
    this.#record = record;
    this.#note = note;
  }

  get working(): boolean {
    return this.#working;
  }

  /** Whether something it paused is still paused. */
  isPaused(installation: string | undefined, sources: readonly SourceRow[]): boolean {
    return installation !== undefined && this.#stillPaused(installation, sources).length > 0;
  }

  /** Returns how many sources the library refused to pause. */
  async pause(installation: string, library: Library): Promise<number> {
    if (this.#working) {
      this.#note("pause: ignored, a change is under way");
      return 0;
    }
    const sources = library.sources ?? [];
    const before = this.#stillPaused(installation, sources);
    const targets = ownSources(sources, library.api.connection.collectorDeviceId)
      .filter(({ enabled }) => enabled)
      .map(({ id }) => id);
    // Recorded first, so that quitting halfway still lets the owner resume them.
    this.#remember(installation, [...before, ...targets]);
    const { changed, refused } = await this.#change(library, targets, false);
    this.#note(`pause: ${changed.size} of ${targets.length} sources paused`);
    this.#remember(installation, [...before, ...targets.filter((id) => !refused.has(id))]);
    await library.refresh();
    return refused.size;
  }

  /** Returns how many sources the library refused to turn on again. */
  async resume(installation: string, library: Library): Promise<number> {
    if (this.#working) {
      this.#note("resume: ignored, a change is under way");
      return 0;
    }
    const targets = this.#stillPaused(installation, library.sources ?? []);
    const { changed, refused } = await this.#change(library, targets, true);
    this.#note(`resume: ${changed.size} of ${targets.length} sources resumed`);
    this.#remember(
      installation,
      targets.filter((id) => !changed.has(id)),
    );
    await library.refresh();
    return refused.size;
  }

  /** A source that was turned on again elsewhere no longer belongs to this pause. */
  #stillPaused(installation: string, sources: readonly SourceRow[]): string[] {
    const paused = this.#preferences.get(PREFERENCE, pausedSources, {})[installation] ?? [];
    return sources.filter(({ id, enabled }) => !enabled && paused.includes(id)).map(({ id }) => id);
  }

  /** A change that got no answer is neither: it may have reached the library. */
  async #change(library: Library, ids: readonly string[], enabled: boolean) {
    const changed = new Set<string>();
    const refused = new Set<string>();
    this.#working = true;
    this.changed();
    try {
      for (const id of ids) {
        try {
          await library.api.send("PATCH", `/admin/sources/${pathPart(id)}`, { body: { enabled } });
          changed.add(id);
        } catch (error) {
          if (library.disposed) break;
          if (error instanceof LibraryRefusal) refused.add(id);
          this.#record(error);
        }
      }
    } finally {
      this.#working = false;
      this.changed();
    }
    return { changed, refused };
  }

  #remember(installation: string, ids: readonly string[]): void {
    const { [installation]: _, ...others } = this.#preferences.get(PREFERENCE, pausedSources, {});
    this.#preferences.set(
      PREFERENCE,
      ids.length === 0 ? others : { ...others, [installation]: [...new Set(ids)].sort() },
    );
  }
}
