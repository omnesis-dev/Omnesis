// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { z } from "zod";
import { Model } from "../runtime/model.js";
import { svgOn } from "./adaptive-svg.js";
import { isAbort, type LibraryApi } from "./api.js";
import type { App } from "../app/app.js";
import type { Icon } from "../protocol/shapes.js";

const catalogEntry = z.looseObject({
  label: z.string().nullish(),
  icon: z.string().nullish(),
  accentColor: z.string().nullish(),
  bgColor: z.string().nullish(),
});
type CatalogEntry = z.infer<typeof catalogEntry>;

const RETRY_MS = 60_000;

export const sourceTypeOf = (sourceId: string): string => sourceId.split(":", 1)[0]!;

/** "apple-health" as "Apple Health", for a source the library does not describe. */
const readableType = (type: string): string =>
  type
    .split("-")
    .map((word) => word.slice(0, 1).toUpperCase() + word.slice(1))
    .join(" ");

const DATA_URI = /^data:([^;,]+);base64,(.+)$/s;
const HEX_COLOUR = /^#[0-9a-f]{6}$/i;

interface CatalogImage {
  readonly id: string;
  readonly mime: string;
  readonly data: Uint8Array;
}

interface Described {
  readonly name: string;
  readonly image: CatalogImage | undefined;
  readonly icon: Icon;
}

const colour = (value: string | null | undefined): string | undefined =>
  value && HEX_COLOUR.test(value) ? value : undefined;

function imageOf(
  uri: string | null | undefined,
  background: string | undefined,
): CatalogImage | undefined {
  const match = DATA_URI.exec(uri ?? "");
  if (!match) return undefined;
  const mime = match[1]!;
  let data = Buffer.from(match[2]!, "base64");
  if (mime === "image/svg+xml" && background) {
    data = Buffer.from(svgOn(data.toString("utf8"), background));
  }
  return {
    id: `source-icon-${createHash("sha256").update(data).digest("hex").slice(0, 24)}`,
    mime,
    data,
  };
}

/** The name and icon of every source, as the library's source registry gives them. */
export class SourceCatalog extends Model {
  #entries: Readonly<Record<string, CatalogEntry>> = {};
  /** What the kinds of source say about themselves, for those the library holds nothing of yet. */
  #declared: Readonly<Record<string, CatalogEntry>> = {};
  readonly #described = new Map<string, Described>();
  #loaded = false;

  constructor(api: LibraryApi) {
    super();
    this.every(RETRY_MS, async () => {
      if (this.#loaded) return;
      try {
        this.#entries = await api.json(
          "GET",
          "/portal/source-meta.json",
          z.record(z.string(), catalogEntry),
        );
        this.#loaded = true;
        this.#described.clear();
      } catch (error) {
        // Names fall back to the readable type until the next attempt.
        if (isAbort(error) || this.disposed) return;
      }
      this.changed();
    });
  }

  declare(entries: Readonly<Record<string, CatalogEntry>>): void {
    this.#declared = entries;
    this.#described.clear();
    this.changed();
  }

  /** An account's own entry, such as the bank behind a connection, comes before that of its type. */
  describe(sourceId: string): Described {
    const known = this.#described.get(sourceId);
    if (known) return known;
    const type = sourceTypeOf(sourceId);
    const entry = this.#entries[sourceId] ?? this.#entries[type] ?? this.#declared[type];
    const color = colour(entry?.accentColor);
    const background = colour(entry?.bgColor);
    const image = imageOf(entry?.icon, background);
    const described: Described = {
      name: entry?.label || readableType(type),
      image,
      icon: {
        symbol: "source",
        ...(image ? { asset: image.id } : {}),
        ...(color ? { color } : {}),
        ...(background ? { background } : {}),
      },
    };
    this.#described.set(sourceId, described);
    return described;
  }
}

export interface SourceIdentity {
  readonly name: string;
  readonly icon: Icon;
}

/** How a source, given by its id or its type, is named and drawn everywhere. */
export function sourceIdentity(app: App, sourceId: string): SourceIdentity {
  const { name, image, icon } = app.library.catalog.describe(sourceId);
  if (image) app.runtime.asset(image.mime, image.data, image.id);
  return { name, icon };
}
