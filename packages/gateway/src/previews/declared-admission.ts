// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Previews admitted for a source with no registration of its own.
 *
 * A phone sends the previews of the documents it pushes, so an upload from a
 * phone is admitted when that phone hosts the source.
 *
 * A source that makes preview images for its documents says so in its
 * descriptor (`documentPreviews`), and the collector hosting it reports its
 * descriptors to the gateway when it connects. An upload is admitted here
 * when the device that sent it is a collector whose current descriptors
 * declare previews for the uploaded source's type. Nothing else about the
 * source matters to this rule, so no source is named in it.
 *
 * Until that collector's descriptors have arrived the answer is `pending`,
 * which the upload route turns into a retriable 503: the collector asks
 * again shortly rather than giving up on a preview it is entitled to. An
 * upload with no device behind it, from any other device, or for a source the
 * gateway does not know, is `not-declared`.
 *
 * Only reads, each one an indexed row: nothing here touches the writer.
 */

import { trySourceId, type DeviceId } from "@omnesis/types";
import { getSource, isSourceMember } from "../data/repositories/SourceRepository.js";
import type Database from "better-sqlite3";
import type { CollectorDescriptorCache } from "../http/services/CollectorDescriptorCache.js";

type Db = Database.Database;

export type DeclaredPreviewVerdict = "accepted" | "not-declared" | "pending";

export interface DeclaredPreviewAdmission {
  check(sourceId: string, deviceId: DeviceId | null | undefined): Promise<DeclaredPreviewVerdict>;
}

export function createDeclaredPreviewAdmission(deps: {
  db: Db;
  descriptors: Pick<CollectorDescriptorCache, "descriptorsFor">;
}): DeclaredPreviewAdmission {
  return {
    async check(sourceId, deviceId) {
      if (!deviceId) return "not-declared";
      const id = trySourceId(sourceId);
      const source = id ? getSource(deps.db, id) : null;
      if (!source) return "not-declared";
      const kind = deps.db
        .prepare<[string], { kind: string }>("SELECT kind FROM devices WHERE id = ?")
        .get(deviceId)?.kind;
      if (kind === "ios" || kind === "android") {
        return source.deviceId === deviceId || isSourceMember(deps.db, source.id, deviceId)
          ? "accepted"
          : "not-declared";
      }
      if (kind !== "collector") return "not-declared";
      const descriptors = await deps.descriptors.descriptorsFor(deviceId);
      if (!descriptors) return "pending";
      return descriptors.some((d) => d.id === source.type && d.documentPreviews === true)
        ? "accepted"
        : "not-declared";
    },
  };
}
