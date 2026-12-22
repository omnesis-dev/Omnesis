// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { appendFileSync } from "node:fs";
import { json } from "node:stream/consumers";
import { DESKTOP_ARCHITECTURES, desktopArtifactName } from "../release/desktop-artifacts.mjs";
import { compareStableVersions, STABLE_TAG } from "../release/highest-version.mjs";

const origin = "https://github.com/omnesis-dev/Omnesis/releases/download/";

// A tag push starts the site before signing finishes. Only published pairs can
// move these pointers. Older maintenance releases must never move them back.
export function desktopRedirects(releases) {
  let best;
  for (const release of releases) {
    const { tag_name: tag, assets, draft, prerelease } = release;
    if (draft !== false || !Array.isArray(assets) || typeof tag !== "string") continue;
    const preview = prerelease === true && tag.startsWith("desktop-preview-");
    if (!preview && prerelease !== false) continue;
    const version = preview ? tag.slice("desktop-preview-".length) : tag.slice(1);
    if (!STABLE_TAG.test(preview ? "v" + version : tag)) continue;
    // Keep 0.10 desktop previews off the site even when both DMGs are public.
    if (version.startsWith("0.10.")) continue;
    const order = best ? compareStableVersions(version, best.version) : 1;
    if (order < 0 || (order === 0 && preview)) continue;
    const lines = [];
    for (const arch of DESKTOP_ARCHITECTURES) {
      const name = desktopArtifactName(version, arch);
      const url = origin + tag + "/" + name;
      const matches = assets.filter((asset) => asset.name === name);
      const [asset] = matches;
      if (
        matches.length !== 1 ||
        asset.state !== "uploaded" ||
        !Number.isSafeInteger(asset.size) ||
        asset.size <= 0 ||
        !/^sha256:[a-f0-9]{64}$/u.test(asset.digest) ||
        asset.browser_download_url !== url
      )
        break;
      lines.push(`/download/mac/${arch}.dmg ${url} 302`);
    }
    if (lines.length === DESKTOP_ARCHITECTURES.length) best = { version, lines };
  }
  return best?.lines ?? [];
}

if (import.meta.main) {
  const releases = await json(process.stdin);
  const lines = desktopRedirects(releases.flat());
  if (lines.length) appendFileSync("dist/site/_redirects", "\n" + lines.join("\n") + "\n");
}
