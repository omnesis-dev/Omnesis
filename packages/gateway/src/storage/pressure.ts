// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import { InsufficientStorageError } from "../http/errors.js";
import type { GatewayStoragePolicySettings } from "@omnesis/config";

const log = createLogger("gateway:storage:capacity");

export interface StoragePolicy {
  maxBytes: number | null;
  maxDiskUsedPercent: number;
  resumeMarginPercent: number;
  measurementMaxAgeMs: number;
  measurementIntervalMs: number;
  minFreeBytes: number;
}

export function resolveStoragePolicy(
  settings?: GatewayStoragePolicySettings,
  minFreeDiskMb = 500,
): StoragePolicy {
  return {
    maxBytes: settings?.maxBytes ?? null,
    maxDiskUsedPercent: settings?.maxDiskUsedPercent ?? 95,
    resumeMarginPercent: settings?.resumeMarginPercent ?? 2,
    measurementMaxAgeMs: settings?.measurementMaxAgeMs ?? 120_000,
    measurementIntervalMs: settings?.measurementIntervalMs ?? 30_000,
    minFreeBytes: minFreeDiskMb * 1024 * 1024,
  };
}

/** Volumes are deduplicated by filesystem identity by the measurement adapter. */
export interface StorageVolume {
  id: string;
  totalBytes: number;
  availableBytes: number;
}

export interface StorageMeasurement {
  usageBytes: number;
  /** Time the footprint inventory was completed, not the time it was read from cache. */
  measuredAt: number;
  volumes: StorageVolume[];
}

export type StoragePressureState = "normal" | "warning" | "blocked" | "unknown";
export type StoragePressureReason = "quota" | "disk-used" | "disk-reserve" | "measurement";

/** A volume as clients see it. `bytesToFree` is present while it keeps growth paused. */
export interface StorageVolumeStatus extends StorageVolume {
  /** Bytes to free on this volume before growth resumes, recovery margin included. */
  bytesToFree?: number;
}

export interface StoragePressureSnapshot {
  state: StoragePressureState;
  reasons: StoragePressureReason[];
  measuredAt: number | null;
  usageBytes: number | null;
  volumes: StorageVolumeStatus[];
  policy: StoragePolicy;
  /** A worker must fail closed after this deadline if it stops hearing from the manager. */
  validUntil: number;
}

export interface StoragePressureOptions {
  getPolicy: () => StoragePolicy;
  measure: () => Promise<StorageMeasurement>;
  now?: () => number;
}

/**
 * Capacity admission is independent from retention. Crossing a limit parks new
 * growth and never deletes anything. Reads and explicit reclamation stay usable.
 * A single-flight asynchronous inventory keeps walks off the request path;
 * snapshots are cheap decisions against the latest completed inventory.
 */
export class StoragePressureManager {
  private measurement: StorageMeasurement | null = null;
  private inFlight: Promise<void> | null = null;
  private measurementFailed = false;
  private blockedReasons = new Set<StoragePressureReason>();
  private growthPaused = false;
  private readonly growthListeners: Array<(paused: boolean) => void> = [];
  private readonly now: () => number;

  constructor(private readonly options: StoragePressureOptions) {
    this.now = options.now ?? Date.now;
  }

  refresh(): Promise<void> {
    this.inFlight ??= Promise.resolve()
      .then(this.options.measure)
      .then((measurement) => {
        if (!validMeasurement(measurement, this.now()))
          throw new Error("Invalid capacity measurement");
        this.measurement = {
          ...measurement,
          volumes: measurement.volumes.map((volume) => ({ ...volume })),
        };
        if (this.measurementFailed) log.info("Storage capacity measurement recovered");
        this.measurementFailed = false;
        this.snapshot();
      })
      .catch((error: unknown) => {
        // An unreadable filesystem is unknown, never zero bytes or infinite capacity.
        if (!this.measurementFailed)
          log.warn(
            `Storage capacity measurement failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        this.measurementFailed = true;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  /** Called once each time growth pauses, and once each time it resumes. */
  onGrowthChange(listener: (paused: boolean) => void): void {
    this.growthListeners.push(listener);
  }

  snapshot(): StoragePressureSnapshot {
    const pressure = this.evaluate();
    // Until the first inventory settles nothing is known, which is not a pause.
    if (this.measurement || this.measurementFailed) this.noteGrowth(pressure);
    return pressure;
  }

  private noteGrowth(pressure: StoragePressureSnapshot): void {
    const paused = pressure.state === "blocked" || pressure.state === "unknown";
    if (paused === this.growthPaused) return;
    this.growthPaused = paused;
    if (paused)
      log.warn(`Storage growth paused (${pressure.reasons.join(", ")}): ${figures(pressure)}`);
    else log.info(`Storage growth resumed: ${figures(pressure)}`);
    for (const listener of this.growthListeners) listener(paused);
  }

  private evaluate(): StoragePressureSnapshot {
    const policy = this.options.getPolicy();
    const measurement = this.measurement;
    const now = this.now();
    const validUntil = measurement ? measurement.measuredAt + policy.measurementMaxAgeMs : 0;
    const base = {
      measuredAt: measurement?.measuredAt ?? null,
      usageBytes: measurement?.usageBytes ?? null,
      volumes: measurement?.volumes.map((volume) => ({ ...volume })) ?? [],
      policy,
      validUntil,
    };
    if (this.measurementFailed || !measurement || now >= validUntil) {
      return { ...base, state: "unknown", reasons: ["measurement"] };
    }

    const blocked = new Set<StoragePressureReason>();
    const warnings = new Set<StoragePressureReason>();
    const fraction = policy.resumeMarginPercent / 100;
    if (policy.maxBytes !== null) {
      const limit = policy.maxBytes * (this.blockedReasons.has("quota") ? 1 - fraction : 1);
      if (measurement.usageBytes >= limit) blocked.add("quota");
      else if (measurement.usageBytes >= policy.maxBytes * 0.9) warnings.add("quota");
    }
    for (const volume of measurement.volumes) {
      const usedPercent = diskUsedPercent(volume);
      if (usedPercent >= diskUsedLimit(policy, this.blockedReasons.has("disk-used")))
        blocked.add("disk-used");
      else if (usedPercent >= policy.maxDiskUsedPercent - 5) warnings.add("disk-used");
      if (volume.availableBytes < diskReserve(policy, this.blockedReasons.has("disk-reserve")))
        blocked.add("disk-reserve");
      else if (volume.availableBytes < policy.minFreeBytes * 2) warnings.add("disk-reserve");
    }
    this.blockedReasons = blocked;
    if (blocked.size > 0)
      return {
        ...base,
        volumes: base.volumes.map((volume) => {
          const bytes = bytesToFree(volume, policy, blocked);
          return bytes > 0 ? { ...volume, bytesToFree: bytes } : volume;
        }),
        state: "blocked",
        reasons: [...blocked],
      };
    return { ...base, state: warnings.size > 0 ? "warning" : "normal", reasons: [...warnings] };
  }

  assertCanGrow(additionalBytes = 0): void {
    if (!Number.isFinite(additionalBytes) || additionalBytes < 0)
      throw new RangeError("Invalid growth size");
    const pressure = this.snapshot();
    if (pressure.state === "blocked" || pressure.state === "unknown") {
      throw new InsufficientStorageError(
        pressure.state === "unknown"
          ? "Storage capacity cannot be verified. Sync and background growth are paused until measurement recovers. Open Settings → Storage."
          : "Storage limit reached. Sync and background growth are paused; existing data remains available. Open Settings → Storage to reclaim space or change the limit. Growth resumes automatically after recovery.",
      );
    }
    if (additionalBytes === 0) return;
    const quotaExceeded =
      pressure.policy.maxBytes !== null &&
      (pressure.usageBytes ?? 0) + additionalBytes >= pressure.policy.maxBytes;
    const volumeExceeded = pressure.volumes.some((volume) => {
      const remaining = volume.availableBytes - additionalBytes;
      return (
        remaining < pressure.policy.minFreeBytes ||
        (1 - remaining / volume.totalBytes) * 100 >= pressure.policy.maxDiskUsedPercent
      );
    });
    if (quotaExceeded || volumeExceeded) {
      throw new InsufficientStorageError(
        "This operation would exceed the gateway storage limit or disk safety reserve. Open Settings → Storage to reclaim space or change the limit.",
      );
    }
  }
}

function diskUsedPercent(volume: StorageVolume): number {
  return (1 - volume.availableBytes / volume.totalBytes) * 100;
}

/** The used share that blocks growth; `held` is the lower one that lets it resume. */
function diskUsedLimit(policy: StoragePolicy, held: boolean): number {
  return policy.maxDiskUsedPercent - (held ? policy.resumeMarginPercent : 0);
}

/** The free space growth needs; `held` is the larger one that lets it resume. */
function diskReserve(policy: StoragePolicy, held: boolean): number {
  return policy.minFreeBytes * (held ? 1.1 : 1);
}

function bytesToFree(
  volume: StorageVolume,
  policy: StoragePolicy,
  blocked: ReadonlySet<StoragePressureReason>,
): number {
  const needed = Math.max(
    blocked.has("disk-used") ? volume.totalBytes * (1 - diskUsedLimit(policy, true) / 100) : 0,
    blocked.has("disk-reserve") ? diskReserve(policy, true) : 0,
  );
  return Math.ceil(needed - volume.availableBytes);
}

/** The measured figures a limit is judged on, for a log line. */
function figures({ usageBytes, volumes, policy }: StoragePressureSnapshot): string {
  const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
  if (usageBytes === null) return "nothing measured yet";
  const limit = policy.maxBytes === null ? "" : ` of ${gib(policy.maxBytes)}`;
  const disks = volumes.map(
    (volume) =>
      `disk ${diskUsedPercent(volume).toFixed(1)}% used (limit ${policy.maxDiskUsedPercent}%), ${gib(volume.availableBytes)} free`,
  );
  return [`gateway uses ${gib(usageBytes)}${limit}`, ...disks].join("; ");
}

function validMeasurement(measurement: StorageMeasurement, now: number): boolean {
  return (
    Number.isFinite(measurement.usageBytes) &&
    measurement.usageBytes >= 0 &&
    Number.isFinite(measurement.measuredAt) &&
    measurement.measuredAt <= now &&
    measurement.volumes.length > 0 &&
    measurement.volumes.every(
      (volume) =>
        volume.id.length > 0 &&
        Number.isFinite(volume.totalBytes) &&
        volume.totalBytes > 0 &&
        Number.isFinite(volume.availableBytes) &&
        volume.availableBytes >= 0 &&
        volume.availableBytes <= volume.totalBytes,
    )
  );
}
