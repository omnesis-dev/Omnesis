// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Reads how current every configured source is. Metadata only, never the corpus. */

import { DeviceId } from "@omnesis/types";
import { listDevices } from "../data/repositories/DeviceRepository.js";
import { isDeviceForgotten } from "../data/repositories/DeviceRetirementRepository.js";
import { listSourceFrontiers } from "../data/repositories/SourceFrontierRepository.js";
import {
  listAllSourceMembers,
  listSources,
  type SourceRecord,
} from "../data/repositories/SourceRepository.js";
import { sourceCurrency, type SourceCurrency } from "./currency.js";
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
): SourceWithCurrency[] {
  const devices = new Map(listDevices(db).map((device) => [device.id as string, device]));
  const membersOf = listAllSourceMembers(db);
  const rowsOf = new Map<string, StoredSourceFrontier[]>();
  for (const row of listSourceFrontiers(db)) {
    rowsOf.set(row.sourceId, [...(rowsOf.get(row.sourceId) ?? []), row]);
  }
  return listSources(db).map((source) => {
    const owner = isDeviceForgotten(db, source.deviceId) ? [] : [source.deviceId];
    const frontiers = rowsOf.get(source.id) ?? [];
    // Several browsers or phones can feed a source only one of them owns.
    const reporters =
      source.multiDeviceMode === "exclusive" ? frontiers.map((row) => DeviceId(row.deviceId)) : [];
    return {
      source,
      currency: sourceCurrency({
        source,
        members: [...new Set([...owner, ...(membersOf.get(source.id) ?? []), ...reporters])],
        devices,
        frontiers,
        leaseHolder: leaseHolderOf(source.id),
      }),
    };
  });
}
