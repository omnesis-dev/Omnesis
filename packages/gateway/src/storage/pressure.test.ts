// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { gatewayStoragePolicySchema } from "@omnesis/config";
import { LogLevel, setLogLevel } from "@omnesis/core";
import {
  StoragePressureManager,
  resolveStoragePolicy,
  type StorageMeasurement,
  type StoragePolicy,
} from "./pressure.js";

function setup() {
  let now = 1000;
  let policy: StoragePolicy = { ...resolveStoragePolicy(undefined, 0), maxBytes: 1000 };
  let measurement: StorageMeasurement = {
    usageBytes: 100,
    measuredAt: now,
    volumes: [{ id: "one", totalBytes: 10000, availableBytes: 5000 }],
  };
  const measure = vi.fn(async () => measurement);
  const manager = new StoragePressureManager({ getPolicy: () => policy, measure, now: () => now });
  return {
    manager,
    measure,
    setPolicy: (patch: Partial<typeof policy>) => {
      policy = { ...policy, ...patch };
    },
    sample: async (patch: Partial<StorageMeasurement> = {}) => {
      measurement = { ...measurement, ...patch, measuredAt: now };
      await manager.refresh();
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("capacity admission", () => {
  it("fails closed until measured, without authorizing any deletion", async () => {
    const { manager, sample } = setup();
    expect(manager.snapshot().state).toBe("unknown");
    expect(() => manager.assertCanGrow()).toThrow(/cannot be verified/);
    await sample();
    expect(manager.snapshot().state).toBe("normal");
    expect(() => manager.assertCanGrow()).not.toThrow();
  });

  it("warns before quota, blocks at its boundary, and needs recovery margin", async () => {
    const s = setup();
    await s.sample({ usageBytes: 900 });
    expect(s.manager.snapshot().state).toBe("warning");
    await s.sample({ usageBytes: 1000 });
    expect(s.manager.snapshot()).toMatchObject({ state: "blocked", reasons: ["quota"] });
    expect(() => s.manager.assertCanGrow()).toThrow(/Storage limit reached/);
    await s.sample({ usageBytes: 990 });
    expect(s.manager.snapshot().state).toBe("blocked");
    await s.sample({ usageBytes: 979 });
    expect(s.manager.snapshot().state).toBe("warning");
    expect(() => s.manager.assertCanGrow()).not.toThrow();
  });

  it("checks every volume even without a gateway quota", async () => {
    const s = setup();
    s.setPolicy({ maxBytes: null });
    await s.sample({
      volumes: [
        { id: "main", totalBytes: 10000, availableBytes: 5000 },
        { id: "index", totalBytes: 10000, availableBytes: 500 },
      ],
    });
    expect(s.manager.snapshot()).toMatchObject({ state: "blocked", reasons: ["disk-used"] });
    await s.sample({ volumes: [{ id: "index", totalBytes: 10000, availableBytes: 600 }] });
    expect(s.manager.snapshot().state).toBe("blocked");
    await s.sample({ volumes: [{ id: "index", totalBytes: 10000, availableBytes: 710 }] });
    expect(s.manager.snapshot().state).toBe("warning");
  });

  it("keeps the absolute reserve independent of quota and disk percentage", async () => {
    const s = setup();
    s.setPolicy({ maxBytes: null, minFreeBytes: 1000 });
    await s.sample({ volumes: [{ id: "one", totalBytes: 2000, availableBytes: 999 }] });
    expect(s.manager.snapshot()).toMatchObject({ state: "blocked", reasons: ["disk-reserve"] });
    await s.sample({ volumes: [{ id: "one", totalBytes: 2000, availableBytes: 1050 }] });
    expect(s.manager.snapshot().state).toBe("blocked");
    await s.sample({ volumes: [{ id: "one", totalBytes: 2000, availableBytes: 1100 }] });
    expect(s.manager.snapshot().state).toBe("warning");
  });

  it("fails closed on stale or failed measurements and recovers on success", async () => {
    const s = setup();
    await s.sample();
    s.advance(120000);
    expect(s.manager.snapshot().state).toBe("unknown");
    expect(() => s.manager.assertCanGrow()).toThrow();
    await s.sample();
    expect(s.manager.snapshot().state).toBe("normal");
    s.measure.mockRejectedValueOnce(new Error("unreadable"));
    await s.manager.refresh();
    expect(s.manager.snapshot().state).toBe("unknown");
    await s.sample();
    expect(s.manager.snapshot().state).toBe("normal");
  });

  it.each([
    { usageBytes: NaN },
    { usageBytes: -1 },
    { volumes: [] },
    { volumes: [{ id: "x", totalBytes: 0, availableBytes: 0 }] },
    { volumes: [{ id: "x", totalBytes: 100, availableBytes: Infinity }] },
    { volumes: [{ id: "x", totalBytes: 100, availableBytes: 101 }] },
  ])("refuses invalid measurement %j", async (patch) => {
    const s = setup();
    await s.sample(patch);
    expect(s.manager.snapshot().state).toBe("unknown");
  });

  it("coalesces concurrent inventories", async () => {
    const s = setup();
    const one = s.manager.refresh();
    const two = s.manager.refresh();
    expect(one).toBe(two);
    await Promise.all([one, two]);
    expect(s.measure).toHaveBeenCalledTimes(1);
  });

  it("applies a quota change immediately without remeasuring or weakening the disk guard", async () => {
    const s = setup();
    await s.sample({ usageBytes: 1000 });
    s.setPolicy({ maxBytes: null });
    expect(s.manager.snapshot().state).toBe("normal");
    s.setPolicy({ maxBytes: 500 });
    expect(s.manager.snapshot().state).toBe("blocked");
  });
});

describe("storage configuration", () => {
  it("accepts an explicit unlimited quota and rejects unsafe or duplicate policy input", () => {
    expect(gatewayStoragePolicySchema.parse({ maxBytes: null })).toEqual({ maxBytes: null });
    for (const invalid of [
      { maxBytes: 0 },
      { maxBytes: -1 },
      { maxBytes: Infinity },
      { maxDiskUsedPercent: 100 },
      { retention: [{ sourceId: "example", maxAgeDays: 0 }] },
      {
        retention: [
          { sourceId: "example", maxAgeDays: 3 },
          { sourceId: "example", maxAgeDays: 4 },
        ],
      },
    ])
      expect(gatewayStoragePolicySchema.safeParse(invalid).success).toBe(false);
  });
});

it("preflights bounded growth against quota and independent disk reserves", async () => {
  const s = setup();
  await s.sample({ usageBytes: 800 });
  expect(() => s.manager.assertCanGrow(199)).not.toThrow();
  expect(() => s.manager.assertCanGrow(200)).toThrow(/would exceed/);
  expect(() => s.manager.assertCanGrow(-1)).toThrow(/Invalid growth size/);
  s.setPolicy({ maxBytes: null, minFreeBytes: 1000 });
  await s.sample({ volumes: [{ id: "one", totalBytes: 10000, availableBytes: 1200 }] });
  expect(() => s.manager.assertCanGrow(201)).toThrow(/would exceed/);
  expect(() => s.manager.assertCanGrow(200)).not.toThrow();
});

describe("growth transitions", () => {
  function observed() {
    const s = setup();
    const changes: boolean[] = [];
    s.manager.onGrowthChange((paused) => changes.push(paused));
    return { ...s, changes };
  }

  it("says nothing at startup when nothing was blocked", async () => {
    const s = observed();
    s.manager.snapshot();
    await s.sample();
    s.manager.snapshot();
    await s.sample({ usageBytes: 900 });
    expect(s.changes).toEqual([]);
  });

  it("reports a pause and its end once each, whatever reads the state", async () => {
    const s = observed();
    await s.sample();
    await s.sample({ usageBytes: 1000 });
    expect(() => s.manager.assertCanGrow()).toThrow();
    await s.sample({ usageBytes: 990 });
    expect(s.changes).toEqual([true]);
    await s.sample({ usageBytes: 900 });
    s.manager.snapshot();
    expect(s.changes).toEqual([true, false]);
    await s.sample({ usageBytes: 1000 });
    expect(s.changes).toEqual([true, false, true]);
  });

  it("reports a pause found by the first measurement", async () => {
    const s = observed();
    await s.sample({ usageBytes: 1000 });
    expect(s.changes).toEqual([true]);
  });

  it("counts lost measurements as a pause, and a change of reason as the same one", async () => {
    const s = observed();
    await s.sample();
    s.advance(120000);
    s.manager.snapshot();
    expect(s.changes).toEqual([true]);
    await s.sample({ usageBytes: 1000 });
    expect(s.changes).toEqual([true]);
    await s.sample({ usageBytes: 100 });
    expect(s.changes).toEqual([true, false]);
  });

  it("counts a failed first measurement as a pause", async () => {
    const s = observed();
    s.measure.mockRejectedValueOnce(new Error("unreadable"));
    await s.manager.refresh();
    s.manager.snapshot();
    await s.sample();
    expect(s.changes).toEqual([true, false]);
  });
});

describe("space to free", () => {
  const GIB = 1024 ** 3;

  it("counts the recovery margin, and freeing it resumes growth", async () => {
    const s = setup();
    s.setPolicy({ maxBytes: null });
    const total = 1000 * GIB;
    await s.sample({
      volumes: [
        { id: "full", totalBytes: total, availableBytes: 40 * GIB },
        { id: "roomy", totalBytes: total, availableBytes: 500 * GIB },
      ],
    });
    const [full, roomy] = s.manager.snapshot().volumes;
    expect(full!.bytesToFree! / GIB).toBeCloseTo(30, 5);
    expect(roomy).not.toHaveProperty("bytesToFree");
    await s.sample({
      volumes: [{ id: "full", totalBytes: total, availableBytes: 69 * GIB }],
    });
    expect(s.manager.snapshot().state).toBe("blocked");
    await s.sample({
      volumes: [
        { id: "full", totalBytes: total, availableBytes: 40 * GIB + full!.bytesToFree! + 1024 },
      ],
    });
    expect(s.manager.snapshot().state).toBe("warning");
    expect(s.manager.snapshot().volumes[0]).not.toHaveProperty("bytesToFree");
  });

  it("covers the free-space reserve, and says nothing for the size limit alone", async () => {
    const s = setup();
    s.setPolicy({ maxBytes: null, minFreeBytes: 1000 });
    await s.sample({ volumes: [{ id: "one", totalBytes: 10000, availableBytes: 900 }] });
    expect(s.manager.snapshot().volumes[0]!.bytesToFree).toBe(200);
    s.setPolicy({ maxBytes: 1000, minFreeBytes: 0 });
    await s.sample({
      usageBytes: 1000,
      volumes: [{ id: "one", totalBytes: 10000, availableBytes: 5000 }],
    });
    expect(s.manager.snapshot()).toMatchObject({ state: "blocked", reasons: ["quota"] });
    expect(s.manager.snapshot().volumes[0]).not.toHaveProperty("bytesToFree");
  });
});

it("logs one line per transition, naming the reasons and the figures", async () => {
  const GIB = 1024 ** 3;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const info = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  setLogLevel(LogLevel.INFO);
  const lines = () =>
    [...warn.mock.calls, ...info.mock.calls]
      .map((args) => args.join(" "))
      .filter((line) => line.includes("Storage growth"));
  try {
    const s = setup();
    s.setPolicy({ maxBytes: 100 * GIB });
    const full = { id: "one", totalBytes: 1000 * GIB, availableBytes: 40 * GIB };
    await s.sample({ usageBytes: 100 * GIB, volumes: [full] });
    await s.sample({ usageBytes: 101 * GIB });
    expect(lines()).toEqual([
      expect.stringContaining(
        "Storage growth paused (quota, disk-used): gateway uses 100.0 GiB of 100.0 GiB; disk 96.0% used (limit 95%), 40.0 GiB free",
      ),
    ]);
    await s.sample({ usageBytes: 10 * GIB, volumes: [{ ...full, availableBytes: 500 * GIB }] });
    await s.sample();
    expect(lines()).toHaveLength(2);
    expect(lines()[1]).toContain(
      "Storage growth resumed: gateway uses 10.0 GiB of 100.0 GiB; disk 50.0% used (limit 95%), 500.0 GiB free",
    );
  } finally {
    warn.mockRestore();
    info.mockRestore();
    setLogLevel(LogLevel.WARN);
  }
});
