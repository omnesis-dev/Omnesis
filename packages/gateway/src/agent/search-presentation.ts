// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { DocRef } from "@omnesis/core";

/** Sent with results that hold a picture match: the model reads text, never the picture. */
const IMAGE_MATCH_NOTE =
  "An image model judged the pictures of hits with imageMatch similar to the query; it can be " +
  "wrong, and you cannot see them. Say that they may show it, and do not describe what is in " +
  "them beyond what an image description of the document says. The user sees a picture only when " +
  "you cite its document: where you have annotate_many, cite each picture you mention with a " +
  "short note and no quote, also when its document has little or no text.";

/**
 * What the model must know about the pictures among its hits. Their sources are
 * named here, beside the hits, because a request often names a place and a model
 * readily takes a picture from a chat for one of the phone's own photos.
 */
export function pictureNote(results: readonly DocRef[], imagesOnly: boolean): { note?: string } {
  const matched = results.some((ref) => ref.imageMatch);
  const pictures = imagesOnly ? results : results.filter((ref) => ref.imageMatch);
  if (pictures.length === 0) return {};
  const counts = new Map<string, number>();
  for (const { sourceType } of pictures) counts.set(sourceType, (counts.get(sourceType) ?? 0) + 1);
  const origins = [...counts].map(([type, count]) => `${humaniseSlug(type)} (${count})`).join(", ");
  const origin =
    `These pictures come from: ${origins}. A picture from a chat, an email or a file belongs to ` +
    "that source: never call it a photo from the user's phone or its photo library, even if it " +
    "was sent from or received on a phone. When the user names a place, a picture there that " +
    "does not show what they asked for is not a match. If only another source has a match, say " +
    "you found none in the place they named, then show the match and name the source it is " +
    "from, in the answer and in any citation note.";
  return { note: matched ? `${IMAGE_MATCH_NOTE} ${origin}` : origin };
}

export function humaniseSlug(slug: string): string {
  return slug
    .split("-")
    .map((w) => (w.length === 0 ? w : w[0]!.toUpperCase() + w.slice(1)))
    .join(" ");
}
