// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Reads how current every configured source is. Metadata only, never the corpus. */

import { listDevices } from "../data/repositories/DeviceRepository.js";
import { isDeviceForgotten } from "../data/repositories/DeviceRetirementRepository.js";
import { listSourceFrontiers } from "../data/repositories/SourceFrontierRepository.js";
import {
  listAllSourceMembers,
  listSources,
  type SourceRecord,
} from "../data/repositories/SourceRepository.js";
import { sourceCurrency, speaksFor, type SourceCurrency } from "./currency.js";
import type { DeviceId } from "@omnesis/types";
import type { StoredSourceFrontier } from "../data/repositories/SourceFrontierRepository.js";
import type { Db } from "../data/types.js";

export interface SourceWithCurrency {
  source: SourceRecord;
  currency: SourceCurrency;
}

export type LeaseHolderOf = (sourceId: string) => DeviceId | null;

export function readSourceCurrencies(
  db: Db,
  leaseHolderOf: LeaseHolderOf = () => null,
  /** Read one source instead of all of them. */
  only?: string,
): SourceWithCurrency[] {
  const devices = new Map(listDevices(db).map((device) => [device.id as string, device]));
  const membersOf = listAllSourceMembers(db);
  const rowsOf = new Map<string, StoredSourceFrontier[]>();
  for (const row of listSourceFrontiers(db, only)) {
    rowsOf.set(row.sourceId, [...(rowsOf.get(row.sourceId) ?? []), row]);
  }
  const sources = listSources(db).filter((source) => only === undefined || source.id === only);
  return sources.map((source) => {
    const owner = isDeviceForgotten(db, source.deviceId) ? [] : [source.deviceId];
    const frontiers = rowsOf.get(source.id) ?? [];
    const members = membersOf.get(source.id) ?? [];
    const reporters = frontiers.flatMap((row): DeviceId[] => {
      const device = devices.get(row.deviceId);
      return device &&
        speaksFor(source, device, members.includes(device.id), devices.get(source.deviceId))
        ? [device.id]
        : [];
    });
    return {
      source,
      currency: sourceCurrency({
        source,
        members: [...new Set([...owner, ...members, ...reporters])],
        devices,
        frontiers,
        leaseHolder: leaseHolderOf(source.id),
      }),
    };
  });
}
