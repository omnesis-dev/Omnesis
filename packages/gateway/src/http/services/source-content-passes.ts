// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** What a resync of a source can be limited to, and how the passes it started stand. */

import {
  readResyncContents,
  resyncContentsOf,
  settingsKeepPictureCopies,
} from "@omnesis/source-sdk";
import {
  RESYNC_CONTENTS,
  type ContentPassState,
  type ContentPassStatus,
  type DeviceRecord,
  type ResyncContent,
  type ResyncContentNote,
  type ResyncContentSupport,
  type SourceType,
} from "@omnesis/types";
import { isWholeRead } from "../../data/repositories/SourceContentPassRepository.js";
import type { StoredContentPass } from "../../data/repositories/SourceContentPassRepository.js";
import type { CollectorDescriptor } from "./CollectorDescriptorCache.js";

/** One source whose older pictures can be read again, or are being. */
export interface OlderPictures {
  sourceId: string;
  /** Whether its pictures are read alone; of a pass under way, whether they are being. */
  narrow: boolean;
  state: ContentPassState;
  seen: number;
  added: number;
  /** Pictures the pass could not read. */
  failed: number;
  /** Of the failed ones, how many no later pass can read either. */
  gone?: number;
  /** Of a `failed` pass, why it stopped before the end. */
  reason?: string;
  /** The source is paused, so a pass goes on only once it is resumed. */
  paused?: true;
  note?: ResyncContentNote;
}

/**
 * What one device can limit a source type's resync to. A device that does not
 * announce it reads no content alone, so its descriptor says only which kinds
 * of file the source comes across, each by reading everything again.
 */
function deviceResyncContents(
  device: DeviceRecord,
  type: SourceType,
  descriptors: readonly CollectorDescriptor[] | null,
): ResyncContentSupport[] {
  if (device.kind !== "collector") return [];
  const announced = device.capabilities.resyncContents;
  if (announced) return readResyncContents(announced[type]);
  const descriptor = descriptors?.find((candidate) => candidate.id === type);
  if (!descriptor || descriptor.pushBased === true) return [];
  return resyncContentsOf({
    documentPreviews: descriptor.documentPreviews,
    pictureCopies: descriptor.pictureCopies,
    readsAttachments: descriptor.readsAttachments,
  });
}

/**
 * What a resync reaching `devices` can be limited to. A content is read alone
 * only when every one of them can, since a request is one or the other. A
 * content its settings switch off, or have not switched on where the source
 * leaves that to the owner, is not offered: the pass would find nothing it may
 * keep.
 */
export function sourceResyncContents(
  type: SourceType,
  config: Readonly<Record<string, unknown>> | null | undefined,
  devices: readonly DeviceRecord[],
  descriptorsOf: (deviceId: DeviceRecord["id"]) => readonly CollectorDescriptor[] | null,
): ResyncContentSupport[] {
  const perDevice = devices.map((device) =>
    deviceResyncContents(device, type, descriptorsOf(device.id)),
  );
  return RESYNC_CONTENTS.flatMap((content): ResyncContentSupport[] => {
    const support = perDevice.flatMap(
      (contents) => contents.find((entry) => entry.content === content) ?? [],
    );
    const switchedOff =
      content === "pictures"
        ? !settingsKeepPictureCopies(
            config,
            support.some((entry) => entry.optIn),
          )
        : config?.extractAttachments === false;
    if (switchedOff) return [];
    if (support.length === 0) return [];
    if (support.length < devices.length || support.some((entry) => !entry.narrow))
      return [{ content, narrow: false, note: "whole-source" }];
    const note = support.find((entry) => entry.note)?.note;
    return [{ content, narrow: true, ...(note ? { note } : {}) }];
  });
}

/** The state that stands for several streams' passes: the one that still wants something first. */
const STATE_ORDER: readonly ContentPassState[] = [
  "running",
  "waiting",
  "failed",
  "offered",
  "done",
];

/** A source's passes as clients see them: one per offered content, its streams together. */
export function contentPassStatuses(
  passes: readonly StoredContentPass[],
  offered: readonly ResyncContentSupport[],
): ContentPassStatus[] {
  return offered.flatMap(({ content }: { content: ResyncContent }) => {
    const streams = passes.filter((pass) => pass.content === content);
    if (streams.length === 0) return [];
    const sum = (key: "seen" | "added" | "failed" | "gone") =>
      streams.reduce((total, pass) => total + (pass[key] ?? 0), 0);
    const gone = sum("gone");
    const requestedAt = streams.flatMap((pass) => pass.requestedAt ?? []).sort()[0];
    const state = STATE_ORDER.find((candidate) =>
      streams.some((pass) => pass.state === candidate),
    )!;
    const reason = state === "failed" ? streams.flatMap((pass) => pass.reason ?? [])[0] : undefined;
    return [
      {
        content,
        state,
        ...(requestedAt ? { requestedAt } : {}),
        seen: sum("seen"),
        added: sum("added"),
        failed: sum("failed"),
        ...(gone > 0 ? { gone } : {}),
        ...(reason ? { reason } : {}),
        ...(streams.some(isWholeRead) ? { whole: true as const } : {}),
      },
    ];
  });
}
