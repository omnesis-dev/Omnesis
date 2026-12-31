// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * How current a source is, combined from the devices that contribute to it.
 *
 * Each device is held to the standard it announced:
 *
 * - `vouched`: it can establish that nothing is missing, so only that counts.
 * - `read`: it can look but not prove, so having looked counts.
 * - `clock`: it announced nothing (an older build), so there is nothing to
 *   wait for and time passing is all that can be asked of it.
 */

import type { SourceRecord } from "../data/repositories/SourceRepository.js";
import type { DeviceId, DeviceRecord } from "@omnesis/types";
import type { StoredSourceFrontier } from "../data/repositories/SourceFrontierRepository.js";

export type FrontierStandard = "vouched" | "read" | "clock";

/** The two dates a device's evidence is judged on, which a reader may hold back. */
export type FrontierDates = Pick<StoredSourceFrontier, "checkedThrough" | "vouchedThrough">;

export interface FrontierContributor {
  deviceId: DeviceId;
  deviceName: string;
  /** A phone or a browser: it reports when its owner uses it, not on a schedule. */
  carried: boolean;
  standard: FrontierStandard;
  frontier: StoredSourceFrontier | null;
}

export interface SourceCurrency {
  sourceId: string;
  /** The strictest standard among the devices that count. */
  standard: FrontierStandard;
  /** Each device brings its own part, so the slowest one is how current the source is. */
  partitioned: boolean;
  /** Paired devices that contribute and are not set aside. */
  contributors: FrontierContributor[];
  setAside: FrontierContributor[];
  /** Devices reported on this source and none of them can any more. */
  orphaned: boolean;
}

/** Newer releases of these keep the same capability; the row alone speaks for a push client. */
function standardOf(
  device: DeviceRecord,
  sourceType: string,
  frontier: StoredSourceFrontier | undefined,
): FrontierStandard {
  const announced = device.capabilities.sourceFrontiers?.[sourceType];
  if (announced) return announced.vouches ? "vouched" : "read";
  // A collector that stops announcing was downgraded, and will not report again.
  if (device.kind === "collector") return "clock";
  return frontier ? "read" : "clock";
}

/**
 * Whether a device's word counts for a source: it hosts the source, or it is
 * one of several browsers, phones or agents that push into the same one. What
 * a collector reads is spoken for by its hosts alone.
 */
export function speaksFor(
  source: Pick<SourceRecord, "deviceId" | "multiDeviceMode">,
  device: Pick<DeviceRecord, "id" | "kind">,
  isMember: boolean,
  owner: Pick<DeviceRecord, "kind"> | undefined,
): boolean {
  if (isMember || source.deviceId === device.id) return true;
  return (
    source.multiDeviceMode === "exclusive" &&
    device.kind !== "collector" &&
    owner?.kind !== "collector"
  );
}

export interface CurrencyInputs {
  source: SourceRecord;
  /** The owner and every other member. */
  members: readonly DeviceId[];
  devices: ReadonlyMap<string, DeviceRecord>;
  frontiers: readonly StoredSourceFrontier[];
  /** The device whose turn it is to read a source that is handed over. */
  leaseHolder?: DeviceId | null;
}

export function sourceCurrency(input: CurrencyInputs): SourceCurrency {
  const { source } = input;
  // Several browsers can feed a source one of them owns, each with its own pages.
  const partitioned =
    source.multiDeviceMode === "partitioned" || source.multiDeviceMode === "exclusive";
  const byDevice = new Map(input.frontiers.map((row) => [row.deviceId, row]));
  const active: FrontierContributor[] = [];
  const setAside: FrontierContributor[] = [];
  // Everyone else waits for a turn, so only the device that has it says
  // anything about a source that is handed over.
  const turn =
    source.multiDeviceMode === "handoff" && input.leaseHolder ? input.leaseHolder : undefined;
  for (const id of input.members) {
    const device = input.devices.get(id);
    if (!device || device.revokedAt !== null) continue;
    const frontier = byDevice.get(id);
    const contributor: FrontierContributor = {
      deviceId: id,
      deviceName: device.name,
      carried: device.kind !== "collector",
      standard: standardOf(device, source.type, frontier),
      frontier: frontier ?? null,
    };
    if (frontier && frontier.setAsideAt !== null) setAside.push(contributor);
    else active.push(contributor);
  }
  const holder = turn === undefined ? undefined : active.find((c) => c.deviceId === turn);
  // An older build reads the same account without saying so, and what it
  // brought in cannot be dated.
  const clockOnly =
    holder?.standard === "clock" ||
    (source.multiDeviceMode === "replicated" &&
      olderMayRead({ partitioned, contributors: active }));
  const standards = new Set(active.map((c) => c.standard));
  const standard: FrontierStandard = clockOnly
    ? "clock"
    : standards.has("vouched")
      ? "vouched"
      : standards.has("read")
        ? "read"
        : "clock";
  return {
    sourceId: source.id,
    standard,
    partitioned,
    contributors: active,
    setAside,
    orphaned:
      active.length === 0 &&
      setAside.length === 0 &&
      input.frontiers.some((row) => row.checkedThrough !== null),
  };
}

/** Whether a device that reports nothing may be the one reading for all of them. */
export function olderMayRead(
  currency: Pick<SourceCurrency, "partitioned" | "contributors">,
): boolean {
  return !currency.partitioned && currency.contributors.some((c) => c.standard === "clock");
}

/** The date one device's evidence reaches, by its own standard. Infinite when only the clock counts. */
export function reaches(
  contributor: FrontierContributor,
  dates: FrontierDates | null = contributor.frontier,
): number {
  if (contributor.standard === "clock") return Number.POSITIVE_INFINITY;
  const through =
    contributor.standard === "vouched" ? dates?.vouchedThrough : dates?.checkedThrough;
  return through ?? Number.NEGATIVE_INFINITY;
}

/**
 * Whether the source is known to hold everything it was going to by `through`.
 *
 * One device short of it settles a partitioned source, because nobody else
 * has that device's part. Devices that read the same account stand in for each
 * other, so the furthest of them settles the rest.
 */
export function heardFrom(
  currency: SourceCurrency,
  through: number,
  datesOf: (contributor: FrontierContributor) => FrontierDates | null = (c) => c.frontier,
): boolean {
  if (currency.orphaned) return false;
  if (currency.standard === "clock") return true;
  if (currency.partitioned) {
    return currency.contributors.every((c) => reaches(c, datesOf(c)) >= through);
  }
  return currency.contributors
    .filter((c) => c.standard === currency.standard)
    .some((c) => reaches(c, datesOf(c)) >= through);
}

/** The date the whole source is good through, or null when nothing dates it. */
export function currentThrough(currency: SourceCurrency, date: keyof FrontierDates): number | null {
  if (currency.standard === "clock") return null;
  const dates = currency.contributors
    .filter((c) => c.standard !== "clock")
    .map((c) => c.frontier?.[date] ?? null);
  if (dates.length === 0) return null;
  // An older device's part cannot be dated, and the source is all its parts.
  if (currency.partitioned) {
    if (dates.length < currency.contributors.length || dates.includes(null)) return null;
    return Math.min(...(dates as number[]));
  }
  const known = dates.filter((at): at is number => at !== null);
  return known.length === 0 ? null : Math.max(...known);
}
