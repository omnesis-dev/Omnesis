// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Previews admitted for a source with no registration of its own.
 *
 * A phone sends the previews of the documents it pushes, so an upload from a
 * phone is admitted when that phone hosts the source, while the Image
 * Understanding experiment is on.
 *
 * A source that makes preview images for its documents says so in its
 * descriptor (`documentPreviews`, or `pictureCopies` for one that makes them
 * only for that experiment), and the collector hosting it reports its
 * descriptors to the gateway when it connects. An upload is admitted here
 * when the device that sent it is a collector whose current descriptors
 * declare previews for the uploaded source's type. One that declares
 * `attachmentPreviews` makes them only while the owner has it save them; the
 * collector acts on that setting, and an upload that crosses a change of it is
 * kept like any saved before. Nothing else about the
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
import { keepsPictureCopies } from "@omnesis/source-sdk";
import { getSource, isSourceMember } from "../data/repositories/SourceRepository.js";
import type Database from "better-sqlite3";
import type { CollectorDescriptorCache } from "../http/services/CollectorDescriptorCache.js";

type Db = Database.Database;

export type DeclaredPreviewVerdict = "accepted" | "not-declared" | "pending";

export interface DeclaredPreviewAdmission {
  check(sourceId: string, deviceId: DeviceId | null | undefined): Promise<DeclaredPreviewVerdict>;
  /**
   * Whether the previews of this source are there only for the Image
   * Understanding experiment and it is off, so that they are kept unseen. One
   * from a source no collector has described yet is shown, and so are those of
   * a source whose owner has decided on attachment previews: turned off again,
   * the saved ones stay.
   */
  hides(sourceId: string): boolean;
}

export function createDeclaredPreviewAdmission(deps: {
  db: Db;
  descriptors: Pick<CollectorDescriptorCache, "descriptorsFor" | "allLastReported">;
  /** Whether the Image Understanding experiment is on. */
  imageUnderstanding: () => boolean;
  /** The source's `attachmentPreviews` setting as it applies; undefined when nothing sets it. */
  attachmentPreviews: (sourceId: string) => boolean | undefined;
}): DeclaredPreviewAdmission {
  const deviceKind = (deviceId: DeviceId): string | undefined =>
    deps.db
      .prepare<[string], { kind: string }>("SELECT kind FROM devices WHERE id = ?")
      .get(deviceId)?.kind;
  return {
    hides(sourceId) {
      if (deps.imageUnderstanding()) return false;
      const id = trySourceId(sourceId);
      const source = id ? getSource(deps.db, id) : null;
      if (!source) return false;
      for (const descriptors of deps.descriptors.allLastReported().values()) {
        const described = descriptors.find((d) => d.id === source.type);
        if (!described) continue;
        const asked =
          described.attachmentPreviews === true && deps.attachmentPreviews(sourceId) !== undefined;
        return !asked && !keepsPictureCopies(described, false);
      }
      const kind = source.deviceId ? deviceKind(source.deviceId) : undefined;
      return kind === "ios" || kind === "android";
    },
    async check(sourceId, deviceId) {
      if (!deviceId) return "not-declared";
      const id = trySourceId(sourceId);
      const source = id ? getSource(deps.db, id) : null;
      if (!source) return "not-declared";
      const kind = deviceKind(deviceId);
      if (kind === "ios" || kind === "android") {
        if (!deps.imageUnderstanding()) return "not-declared";
        return source.deviceId === deviceId || isSourceMember(deps.db, source.id, deviceId)
          ? "accepted"
          : "not-declared";
      }
      if (kind !== "collector") return "not-declared";
      const descriptors = await deps.descriptors.descriptorsFor(deviceId);
      if (!descriptors) return "pending";
      return descriptors.some(
        (d) =>
          d.id === source.type &&
          (d.attachmentPreviews === true || keepsPictureCopies(d, deps.imageUnderstanding())),
      )
        ? "accepted"
        : "not-declared";
    },
  };
}
