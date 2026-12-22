// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Logos of providers the Models.dev catalog does not list, by brand id. The
 * gateway serves them on the same route as the ones it fetches, so every
 * client shows them. Drawn in `currentColor`, like the Models.dev logos.
 *
 * AssemblyAI: from Lobe Icons (MIT, see THIRD_PARTY_NOTICES.md). The mark
 * belongs to AssemblyAI.
 */
const BUNDLED_LOGOS: ReadonlyMap<string, string> = new Map([
  [
    "assemblyai",
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 28 28" fill="currentColor" fill-rule="evenodd"><path d="M10.595 1.5a3.695 3.695 0 00-3.444 2.355L0 22.26h5.432l5.629-14.486h.002a.96.96 0 011.782 0h.75V4.835h-1.393L13.498 1.5h-2.902z"/><path d="M7.151 3.855a3.695 3.695 0 013.26-2.35l-.002-.005H13.405c1.524 0 2.893.936 3.444 2.355L24 22.26h-5.525L11.54 4.413a2.528 2.528 0 00-4.609.006l.22-.564z"/></svg>`,
  ],
]);

/** The logo shipped with the gateway for a provider, if there is one. */
export function bundledLogo(providerId: string): Buffer | undefined {
  const svg = BUNDLED_LOGOS.get(providerId);
  return svg === undefined ? undefined : Buffer.from(svg, "utf8");
}
