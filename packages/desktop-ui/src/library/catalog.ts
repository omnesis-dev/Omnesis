// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { z } from "zod";
import { Model } from "../runtime/model.js";
import { isAbort, type LibraryApi } from "./api.js";
import { fillsSquare } from "./logo.js";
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
/** The longest wait between two looks for a source that the registry may never describe. */
const LONGEST_WAIT_MS = 60 * 60_000;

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

const LIGHTEST_DARK = 0x60;
const PAPER = "#ffffff";
const NIGHT = "#0d1117";
const TINT = 0.12;

const channels = (hex: string): number[] =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** A surface with a little of a colour in it. */
function tinted(surface: string, color: string): string {
  const over = channels(color);
  const mixed = channels(surface).map((channel, at) =>
    Math.round(channel + (over[at]! - channel) * TINT)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${mixed.join("")}`;
}

/** How strongly one colour stands out on another, from 1 to 21, as WCAG 2 measures it. */
function contrast(one: string, other: string): number {
  const light = (hex: string): number => {
    const [red, green, blue] = channels(hex).map((channel) => {
      const part = channel / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05;
  };
  const [low, high] = [light(one), light(other)].sort((a, b) => a - b) as [number, number];
  return high / low;
}

/** Below these a logo in its source's own colour is lost on its square. */
const SEEN_ON_LIGHT = 1.35;
const SEEN_ON_DARK = 2.5;

/**
 * The one square behind a source's logo: the one that the source declares, where the logo shows on
 * it. A declared square dark enough to be a hole in a light page is for a dark page only, so there
 * a logo stands on a pale tint of the source's own colour instead. A source that declares none has
 * a tint on both, so that logos beside each other have one size.
 */
function badgeOf(accent: string | undefined, declared: string | undefined): Partial<Icon> {
  if (declared && Math.max(...channels(declared)) >= LIGHTEST_DARK) return { background: declared };
  if (!declared && !accent) return {};
  const color = accent ?? "#808080";
  const pale = tinted(PAPER, color);
  const dark = declared ?? tinted(NIGHT, color);
  if (accent && contrast(accent, pale) < SEEN_ON_LIGHT) return { background: dark };
  if (accent && contrast(accent, dark) < SEEN_ON_DARK) return { background: pale };
  return { background: pale, darkBackground: dark };
}

/** A logo on its own, without its square, unless it needs that square to be seen on some page. */
export function bareIcon(icon: Icon): Icon {
  if (!icon.darkBackground) return icon;
  const { background: _light, darkBackground: _dark, ...bare } = icon;
  return bare;
}

function imageOf(uri: string | null | undefined): CatalogImage | undefined {
  const match = DATA_URI.exec(uri ?? "");
  if (!match) return undefined;
  return {
    id: `source-icon-${createHash("sha256").update(match[2]!).digest("hex").slice(0, 24)}`,
    mime: match[1]!,
    data: Buffer.from(match[2]!, "base64"),
  };
}

/** The name and icon of every source, as the library's source registry gives them. */
export class SourceCatalog extends Model {
  #entries: Readonly<Record<string, CatalogEntry>> = {};
  /** What the kinds of source say about themselves, for those the library holds nothing of yet. */
  #declared: Readonly<Record<string, CatalogEntry>> = {};
  readonly #described = new Map<string, Described>();
  /** Whether each image has a square of its own, by its id. */
  readonly #filled = new Map<string, boolean>();
  /** What the registry last said, to tell whether it says anything new. */
  #read: string | undefined;
  #wait = RETRY_MS;
  #next = 0;
  /** The sources in the library, which its registry may describe only once they were first collected. */
  #held: readonly string[] = [];

  constructor(api: LibraryApi) {
    super();
    this.every(RETRY_MS, async () => {
      const complete = this.#held.every((id) => this.#entry(id));
      if (this.#read !== undefined && (complete || Date.now() < this.#next)) return;
      try {
        const entries = await api.json(
          "GET",
          "/portal/source-meta.json",
          z.record(z.string(), catalogEntry),
        );
        const read = JSON.stringify(entries);
        const news = read !== this.#read;
        // The registry holds every icon, so it is not read each minute for a source it leaves out.
        this.#wait = news ? RETRY_MS : Math.min(this.#wait * 2, LONGEST_WAIT_MS);
        this.#next = Date.now() + this.#wait;
        if (!news) return;
        this.#read = read;
        this.#entries = entries;
        this.#described.clear();
      } catch (error) {
        // Names fall back to the readable type until the next attempt.
        if (isAbort(error) || this.disposed) return;
      }
      this.changed();
    });
  }

  hold(sourceIds: readonly string[]): void {
    // A source added since is likely to be described soon.
    if (sourceIds.some((id) => !this.#held.includes(id))) {
      this.#wait = RETRY_MS;
      this.#next = 0;
    }
    this.#held = sourceIds;
  }

  #entry(sourceId: string): CatalogEntry | undefined {
    return this.#entries[sourceId] ?? this.#entries[sourceTypeOf(sourceId)];
  }

  /** A kind that no connected computer offers any more keeps what it said. */
  declare(entries: Readonly<Record<string, CatalogEntry>>): void {
    this.#declared = { ...this.#declared, ...entries };
    this.#described.clear();
    this.changed();
  }

  /** An account's own entry, such as the bank behind a connection, comes before that of its type. */
  describe(sourceId: string): Described {
    const known = this.#described.get(sourceId);
    if (known) return known;
    const type = sourceTypeOf(sourceId);
    const entry = this.#entry(sourceId) ?? this.#declared[type];
    const image = imageOf(entry?.icon);
    const color = colour(entry?.accentColor);
    const described: Described = {
      name: entry?.label || readableType(type),
      image,
      icon: {
        symbol: "source",
        ...(image ? { asset: image.id } : {}),
        ...(color ? { color } : {}),
        ...(image && this.#fills(image) ? { tile: true } : badgeOf(color, colour(entry?.bgColor))),
      },
    };
    this.#described.set(sourceId, described);
    return described;
  }

  #fills({ id, mime, data }: CatalogImage): boolean {
    const known = this.#filled.get(id);
    if (known !== undefined) return known;
    const fills = fillsSquare(mime, data);
    this.#filled.set(id, fills);
    return fills;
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
