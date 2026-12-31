// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { canCollect } from "./identity.js";
import type { DeviceRow, SourceRow } from "../../library/library.js";

/** What can be done with a source, given which devices still collect it. */
export interface SourcePolicy {
  /** The devices that collect it now, without those that left the library. */
  readonly members: readonly string[];
  /** Nothing collects it any more; what it collected stays. */
  readonly historical: boolean;
  /** The members that can collect at this moment, as far as the library knows. */
  readonly eligible: readonly string[];
  /** Omnesis goes and reads it, instead of an app sending items. */
  readonly pulled: boolean;
  readonly shared: boolean;
  readonly canSync: boolean;
  readonly canResume: boolean;
  /** Devices that could start collecting it too. */
  readonly joinable: readonly string[];
  readonly detachable: readonly string[];
  /** The library says it can read it again and keep what it has. */
  readonly canReadAgain: boolean;
  readonly startsOver: boolean;
  /** One of its computers can read what it collects again without the others. */
  readonly readsAgainAlone: boolean;
  /** That computer has items of its own, which it can delete or read by kind. */
  readonly keepsItsOwn: boolean;
}

const SHARED_MODES = ["replicated", "partitioned", "handoff"];

export function sourcePolicy(source: SourceRow, devices: readonly DeviceRow[]): SourcePolicy {
  const archived = new Set((source.archivedDevices ?? []).map(({ deviceId }) => deviceId));
  const named = source.members ?? (source.archived ? [] : [source.deviceId]);
  const members = named.filter((id) => !archived.has(id)).toSorted();
  const historical = source.archived === true || (members.length === 0 && archived.size > 0);
  const dormant = new Set(source.dormantHosts ?? []);
  const device = (id: string): DeviceRow | undefined => devices.find((row) => row.id === id);
  const eligible = historical
    ? []
    : members.filter((id) => !dormant.has(id) && canCollect(device(id)));
  const shared = SHARED_MODES.includes(source.multiDeviceMode ?? "");
  const pulled = source.pushBased !== true && !historical;
  const canReadAgain = pulled && (source.resyncModes ?? []).includes("in-place");
  const keepsItsOwn = source.multiDeviceMode === "partitioned";
  return {
    members,
    historical,
    eligible,
    pulled,
    shared,
    canSync: pulled && source.enabled && eligible.length > 0,
    canResume: !historical && eligible.length > 0,
    joinable:
      shared && !historical
        ? (source.joinCandidates ?? []).filter((id) => {
            const row = device(id);
            return canCollect(row) && row?.online !== false && !members.includes(id);
          })
        : [],
    detachable: shared && members.length > 1 ? members : [],
    canReadAgain,
    startsOver: (source.resyncModes ?? []).includes("from-scratch"),
    readsAgainAlone:
      canReadAgain &&
      members.length > 1 &&
      (keepsItsOwn || source.multiDeviceMode === "replicated"),
    keepsItsOwn,
  };
}
