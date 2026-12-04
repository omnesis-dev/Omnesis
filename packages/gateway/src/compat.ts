// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * This gateway build's compatibility manifest. Combines the static
 * `@omnesis/core` facts (wire protocols, store policies, config generation,
 * HTTP-API policy) with the runtime facts the gateway owns — its product
 * version, the main-DB schema version and the migrations it knows. Surfaced on
 * `GET /admin/compat` (full) and a subset on `GET /health`.
 */

import { buildCompatManifest, type CompatManifest } from "@omnesis/core";
import { GATEWAY_VERSION } from "./version.js";
import { KEYED_MIGRATIONS, LATEST_SCHEMA_VERSION, LEGACY_SCHEMA_HEAD } from "./data/migrations.js";

export const GATEWAY_COMPAT: CompatManifest = buildCompatManifest({
  productVersion: GATEWAY_VERSION,
  mainDbSchemaVersion: LATEST_SCHEMA_VERSION,
  mainDbMigrations: {
    numberedHead: LEGACY_SCHEMA_HEAD,
    head: KEYED_MIGRATIONS.at(-1)?.key ?? null,
    count: KEYED_MIGRATIONS.length,
  },
});
