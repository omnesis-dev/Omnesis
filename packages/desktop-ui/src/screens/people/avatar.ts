// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Icon } from "../../protocol/shapes.js";

const colors = [
  "#4d78c7",
  "#338c7a",
  "#a16633",
  "#8c5cab",
  "#b55466",
  "#3d85a1",
  "#7a803d",
  "#6b6b80",
] as const;

/** A person as their initials, in a colour that stays theirs everywhere. */
export function avatar(name: string): Icon {
  let hash = 5381;
  for (const character of name) hash = (Math.imul(hash, 33) + character.codePointAt(0)!) >>> 0;
  return {
    symbol: "person",
    monogram: initials(name),
    background: colors[hash % colors.length]!,
  };
}

export function initials(name: string): string {
  const letters = name
    .split(/[ .@_]/)
    .flatMap((word) => (/^\p{L}/u.test(word) ? [[...word][0]!.toUpperCase()] : []))
    .slice(0, 2);
  return letters.join("") || ([...name][0]?.toUpperCase() ?? "?");
}
