// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

/** What `/status` says about finding pictures by what they show. */
export const pictureSearchStatus = z.looseObject({
  /** `off`, `indexing`, `ready` or `unavailable`. */
  state: z.string(),
  images: z.number().default(0),
  embedded: z.number().default(0),
  failed: z.number().default(0),
});

/** What `/status` says about describing pictures. An older library leaves out `failed` and `waiting`. */
export const pictureDescriptionStatus = z.looseObject({
  /** `off`, `describing`, `ready` or `unavailable`. */
  state: z.string(),
  images: z.number().default(0),
  described: z.number().default(0),
  /** Pictures the model had nothing to say about. */
  nothing: z.number().default(0),
  failed: z.number().default(0),
  waiting: z.number().default(0),
});
type Descriptions = z.infer<typeof pictureDescriptionStatus>;

/**
 * How far describing is. Every picture the model answered or failed on is done, so this ends also
 * when some got no description. While only new pictures are described, the others are left out.
 */
export function describingProgress({ described, nothing, failed, waiting, images }: Descriptions) {
  const done = described + nothing + failed;
  return { done, total: waiting > 0 ? done + waiting : images };
}

export interface PictureWork {
  readonly kind: "reading" | "describing";
  /** From 0 to 100, rounded down, so it only says 100 once all is done. */
  readonly percent: number;
}

const work = (kind: PictureWork["kind"], done: number, total: number): PictureWork => ({
  kind,
  percent: total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 0,
});

/** The work on pictures under way: reading them comes first, then describing them. */
export function pictureWork(
  search: z.infer<typeof pictureSearchStatus> | null | undefined,
  descriptions: Descriptions | null | undefined,
): PictureWork | undefined {
  if (search?.state === "indexing") {
    return work("reading", search.embedded + search.failed, search.images);
  }
  if (descriptions?.state === "describing") {
    const { done, total } = describingProgress(descriptions);
    return work("describing", done, total);
  }
  return undefined;
}
