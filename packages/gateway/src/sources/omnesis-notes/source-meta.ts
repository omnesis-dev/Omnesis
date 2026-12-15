// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Display identity (icon, label, colors) for the in-gateway omnesis-notes
 * source. Captured notes live in the `note_entries` ledger and are
 * projected into the document corpus by `upsert.ts`; this module only
 * owns its display identity and its document-event declaration.
 *
 * This source has no `defineSource()` descriptor, no auth flow, no sync
 * engine — it's gateway-internal. The display fields live in
 * `sync_state.icon/label/bg_color/accent_color` and are seeded directly
 * at boot rather than during a sync cycle.
 *
 * The icon is the Omnesis brand PNG (`portal/img/omnesis-logo.png`)
 * loaded from disk, base64-encoded, and run through the standard
 * `normalizeIcon` pipeline so portal / iOS / iTerm CLI inline-image
 * consumers all receive the same pre-decoded raster.
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import { normalizeIcon } from "../../icon-normalizer.js";
import { NOTE_ITEM_FLAGS } from "./render.js";
import type { WriteGate } from "../../write-gate.js";

export const OMNESIS_NOTES_SOURCE_ID = "omnesis-notes";
export const OMNESIS_NOTES_PROVIDER_ID = "system";

export const OMNESIS_NOTES_LABEL = "Notes";
/** Brand blue — matches the Omnesis mark's primary fill. */
export const OMNESIS_NOTES_ACCENT_COLOR = "#1F6FEB";
export const OMNESIS_NOTES_BG_COLOR = "#0D1117";

/**
 * Resolves the absolute path of the brand PNG, anchored on this file's
 * compiled location. Both `src/sources/omnesis-notes/source-meta.ts` and
 * `dist/sources/omnesis-notes/source-meta.js` sit four directories below
 * `packages/gateway/`, so the relative jump is the same either way.
 */
function brandPngPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "..", "..", "..", "portal", "img", "omnesis-logo.png");
}

async function readBrandIconDataUri(): Promise<string | null> {
  try {
    const bytes = await readFile(brandPngPath());
    return `data:image/png;base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * The Omnesis brand mark as a normalized source icon, for the sources the
 * gateway owns; undefined when the PNG is missing.
 */
export async function omnesisBrandIcon(): Promise<string | undefined> {
  const raw = await readBrandIconDataUri();
  return raw ? ((await normalizeIcon(raw)) ?? undefined) : undefined;
}

/**
 * Idempotent boot-time seed. `setSourceMeta` COALESCEs each field, so
 * repeated calls never clobber state. Safe to invoke on every gateway
 * start.
 */
export async function seedOmnesisNotesSourceMeta(writeGate: WriteGate): Promise<void> {
  await writeGate.upsertSourceDocumentProfiles(
    [
      {
        sourceType: OMNESIS_NOTES_SOURCE_ID,
        profile: {
          documentTypes: ["note"],
          personRoles: ["author", "recipient"],
          metadataFields: [],
          // One item per captured note. Notes answer nothing, so none names a parent.
          items: { noun: "note", authored: true, threaded: false, flags: [...NOTE_ITEM_FLAGS] },
        },
      },
    ],
    Date.now(),
  );
  const icon = await omnesisBrandIcon();
  await writeGate.setSourceMeta(OMNESIS_NOTES_SOURCE_ID, {
    icon,
    label: OMNESIS_NOTES_LABEL,
    bgColor: OMNESIS_NOTES_BG_COLOR,
    accentColor: OMNESIS_NOTES_ACCENT_COLOR,
  });
}
