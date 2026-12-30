// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AccountId, SourceId, SourceType, type DeviceId, type DeviceKind } from "@omnesis/types";
import { createDatabase } from "../db.js";
import { createDevice, revokeDevice } from "../data/repositories/DeviceRepository.js";
import {
  commitSourceFrontier,
  deleteSourceFrontiers,
  markSourceFrontier,
  resetSourceFrontiers,
} from "../data/repositories/SourceFrontierRepository.js";
import {
  addSourceMember,
  createSource,
  type SourceRecord,
} from "../data/repositories/SourceRepository.js";
import { SourceStoppedNotifier } from "../push/producers/source-stopped.js";
import { directWriteGate } from "../write-gate.js";
import { SourceFrontierService } from "./service.js";
import type { NotificationMessage } from "@omnesis/core/push";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.parse("2026-04-02T12:00:00.000Z");

let db: ReturnType<typeof createDatabase>;
let now: number;
beforeEach(() => {
  db = createDatabase(":memory:");
  now = START;
});
afterEach(() => db.close());

type Mode = SourceRecord["multiDeviceMode"];
type Announced = "vouches" | "reads" | "nothing";

function device(name: string, announced: Announced, kind: DeviceKind = "collector", type = "mail") {
  return createDevice(db, {
    name,
    kind,
    capabilities:
      announced === "nothing"
        ? {}
        : ({ sourceFrontiers: { [type]: { vouches: announced === "vouches" } } } as never),
  }).id;
}

function source(mode: Mode, devices: DeviceId[], type = "mail"): string {
  const created = createSource(db, {
    type: SourceType(type),
    accountId: AccountId("local"),
    deviceId: devices[0]!,
    multiDeviceMode: mode,
  });
  for (const id of devices.slice(1)) addSourceMember(db, created.id, id, START);
  return created.id;
}

/** A finished read that began at `through`. */
function report(
  frontiers: SourceFrontierService | null,
  sourceId: string,
  deviceId: string,
  through: number,
  options: { vouch?: boolean; hasMore?: boolean; delay?: number; queued?: number } = {},
) {
  commitSourceFrontier(
    db,
    {
      sourceId,
      deviceId,
      hasMore: options.hasMore ?? false,
      delivered: !options.queued,
      report: {
        readStartedAt: new Date(through).toISOString(),
        sentAt: new Date(now).toISOString(),
        normalDelayMs: options.delay ?? 900_000,
        ...(options.vouch ? { vouchedThrough: new Date(through).toISOString() } : {}),
        ...(options.queued ? { queued: { count: options.queued } } : {}),
      },
    },
    now,
  );
  frontiers?.committed(sourceId, deviceId);
}

const service = () => new SourceFrontierService(db, () => now);

/** The journal has taken in everything announced so far. */
function drain(frontiers: SourceFrontierService, indexSwept = true) {
  now += 1;
  frontiers.drained({ journaledThrough: now, indexSwept, indexPublished: null });
}

const ontology = {
  table: (name: string) => (name === "orders" ? { sourceId: "mail" } : undefined),
};
const mail = (needsIndex = false) =>
  ({ kind: "documents", filter: { source: "mail" }, needsIndex }) as never;

const sure = (frontiers: SourceFrontierService, through: number, subject = mail()) =>
  frontiers.silence(ontology as never).established([subject], through).established;

describe("whether silence is established", () => {
  test("a source that can vouch is only believed when it does", () => {
    const laptop = device("Laptop", "vouches");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    expect(sure(frontiers, START - HOUR)).toBe(false);
    report(frontiers, id, laptop, START);
    drain(frontiers);
    // It looked, and could not say that everything had arrived.
    expect(sure(frontiers, START - HOUR)).toBe(false);
    now += 30 * DAY;
    expect(sure(frontiers, START - HOUR)).toBe(false);
    report(frontiers, id, laptop, START, { vouch: true });
    drain(frontiers);
    expect(sure(frontiers, START)).toBe(true);
    expect(sure(frontiers, START + 1)).toBe(false);
  });

  test("a source that cannot vouch is believed once a read began after the deadline", () => {
    const laptop = device("Laptop", "reads");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    report(frontiers, id, laptop, START - 1);
    drain(frontiers);
    expect(sure(frontiers, START)).toBe(false);
    report(frontiers, id, laptop, START);
    drain(frontiers);
    expect(sure(frontiers, START)).toBe(true);
  });

  test("a build that announces nothing is held to the clock alone", () => {
    source("exclusive", [device("Older laptop", "nothing")]);
    expect(sure(service(), START + DAY)).toBe(true);
  });

  test("a collector that was downgraded goes back to the clock", () => {
    const laptop = device("Laptop", "nothing");
    const id = source("exclusive", [laptop]);
    report(null, id, laptop, START - DAY, { vouch: true });
    expect(sure(service(), START + DAY)).toBe(true);
  });

  test("a phone is held to what it reports from the first time it does", () => {
    const phone = device("Phone", "nothing", "ios");
    const id = source("partitioned", [phone]);
    const frontiers = service();
    expect(sure(frontiers, START)).toBe(true);
    report(frontiers, id, phone, START - HOUR);
    drain(frontiers);
    expect(sure(frontiers, START)).toBe(false);
  });

  test("every device's part of a partitioned source has to be in", () => {
    const [a, b] = [device("Phone A", "reads", "ios"), device("Phone B", "reads", "android")];
    const id = source("partitioned", [a, b]);
    const frontiers = service();
    report(frontiers, id, a, START);
    report(frontiers, id, b, START - DAY);
    drain(frontiers);
    expect(sure(frontiers, START)).toBe(false);
    expect(sure(frontiers, START - DAY)).toBe(true);
    markSourceFrontier(db, id, b, "set-aside", now);
    expect(sure(frontiers, START)).toBe(true);
  });

  test("a revoked phone stops counting on its own", () => {
    const [a, b] = [device("Phone A", "reads", "ios"), device("Phone B", "reads", "ios")];
    const id = source("partitioned", [a, b]);
    const frontiers = service();
    report(frontiers, id, a, START);
    report(frontiers, id, b, START - DAY);
    drain(frontiers);
    revokeDevice(db, b);
    expect(sure(frontiers, START)).toBe(true);
    revokeDevice(db, a);
    // Nobody is left who could say anything.
    expect(sure(frontiers, START)).toBe(false);
  });

  test.each(["replicated", "handoff"] as const)(
    "devices reading one account stand in for each other (%s)",
    (mode) => {
      const [a, b] = [device("Laptop", "vouches"), device("Desktop", "vouches")];
      const id = source(mode, [a, b]);
      const frontiers = service();
      report(frontiers, id, a, START - DAY, { vouch: true });
      report(frontiers, id, b, START, { vouch: true });
      drain(frontiers);
      expect(sure(frontiers, START)).toBe(true);
    },
  );

  test("an older replica's reads do not stand in for one that vouches", () => {
    const [a, b] = [device("Laptop", "vouches"), device("Desktop", "reads")];
    const id = source("replicated", [a, b]);
    const frontiers = service();
    report(frontiers, id, b, START);
    drain(frontiers);
    expect(sure(frontiers, START)).toBe(false);
  });

  test("while an older build holds the turn, a handed-over source keeps the clock", () => {
    const [a, b] = [device("Laptop", "vouches"), device("Older desktop", "nothing")];
    source("handoff", [a, b]);
    const frontiers = service();
    expect(sure(frontiers, START)).toBe(false);
    frontiers.leaseHolderOf = () => b;
    expect(sure(frontiers, START)).toBe(true);
  });

  test("while one replica runs an older build, a source they share keeps the clock", () => {
    const [a, b] = [device("Laptop", "reads"), device("Older desktop", "nothing")];
    const id = source("replicated", [a, b]);
    const frontiers = service();
    report(frontiers, id, a, START - DAY);
    drain(frontiers);
    expect(sure(frontiers, START)).toBe(true);
    revokeDevice(db, b);
    expect(sure(frontiers, START)).toBe(false);
  });

  test("several sources each have to be sure, and the unsure ones are named", () => {
    const laptop = createDevice(db, {
      name: "Laptop",
      kind: "collector",
      capabilities: {
        sourceFrontiers: { mail: { vouches: true }, chat: { vouches: false } },
      } as never,
    }).id;
    const mailId = source("exclusive", [laptop]);
    const chatId = source("exclusive", [laptop], "chat");
    const frontiers = service();
    const both = [mail(), { kind: "documents", filter: { source: ["chat"] }, needsIndex: false }];
    const ask = () => frontiers.silence(ontology as never).established(both as never, START);
    expect(ask()).toEqual({ established: false, waitingOn: [chatId, mailId].sort() });
    report(frontiers, chatId, laptop, START);
    drain(frontiers);
    expect(ask()).toEqual({ established: false, waitingOn: [mailId] });
    report(frontiers, mailId, laptop, START, { vouch: true });
    drain(frontiers);
    expect(ask()).toEqual({ established: true });
  });

  test("a table is asked of the sources that fill it", () => {
    source("exclusive", [device("Laptop", "vouches")]);
    const frontiers = service();
    const table = (name: string) => ({ kind: "table", table: name }) as never;
    expect(sure(frontiers, START, table("orders"))).toBe(false);
    expect(sure(frontiers, START, table("unknown_table"))).toBe(true);
  });
});

describe("a report counts once the watch journal holds its data", () => {
  test("a pass that began before the report does not settle it", () => {
    const laptop = device("Laptop", "vouches");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    const began = now;
    now += 5;
    report(frontiers, id, laptop, START, { vouch: true });
    frontiers.drained({ journaledThrough: began, indexSwept: true, indexPublished: null });
    expect(sure(frontiers, START)).toBe(false);
    drain(frontiers);
    expect(sure(frontiers, START)).toBe(true);
  });

  test("a deadline on meaning also waits for the index", () => {
    const laptop = device("Laptop", "vouches");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    report(frontiers, id, laptop, START, { vouch: true });
    drain(frontiers, false);
    expect(sure(frontiers, START)).toBe(true);
    expect(sure(frontiers, START, mail(true))).toBe(false);
    drain(frontiers, true);
    expect(sure(frontiers, START, mail(true))).toBe(true);
  });

  test("a wipe takes a settled claim back at once", () => {
    const laptop = device("Laptop", "vouches");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    report(frontiers, id, laptop, START, { vouch: true });
    drain(frontiers);
    deleteSourceFrontiers(db, id);
    expect(sure(frontiers, START)).toBe(false);
  });

  test("what was stored before a restart counts after the first pass", () => {
    const laptop = device("Laptop", "vouches");
    const id = source("exclusive", [laptop]);
    report(null, id, laptop, START, { vouch: true });
    const frontiers = service();
    expect(sure(frontiers, START)).toBe(false);
    drain(frontiers);
    expect(sure(frontiers, START)).toBe(true);
  });

  test("reports arriving faster than passes finish still settle", () => {
    const laptop = device("Laptop", "vouches");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    for (let i = 0; i < 5; i++) {
      const began = now;
      now += 10;
      report(frontiers, id, laptop, began, { vouch: true });
      frontiers.drained({ journaledThrough: began, indexSwept: true, indexPublished: null });
    }
    expect(sure(frontiers, START)).toBe(true);
  });
});

function alerts(frontiers: SourceFrontierService, toldElsewhere = false) {
  const publish = vi.fn(async (_message: NotificationMessage) => ({}) as never);
  const notifier = new SourceStoppedNotifier({
    frontiers,
    writeGate: directWriteGate(db),
    publisher: { publish },
    sourceName: (_id, type) => `Example ${type}`,
    toldElsewhere: ({ watches }) => toldElsewhere && watches.length === 0,
    now: () => now,
  });
  return { publish, scan: () => notifier.scan() };
}

const held = (sourceId: string, dueAtMs: number) => () => [
  {
    watchId: "w1",
    name: "No reply from Jamie",
    holds: [{ nodeId: "n", key: { k: "k" }, dueAtMs, waitingOn: [sourceId] }],
  },
];

describe("a source that stopped", () => {
  test("is told once a day has passed, once per outage", async () => {
    const laptop = device("Laptop", "vouches");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    const { publish, scan } = alerts(frontiers);
    report(frontiers, id, laptop, START, { vouch: true });
    now = START + DAY - HOUR;
    await scan();
    expect(frontiers.views().get(id)?.stopped).toBeUndefined();
    expect(publish).not.toHaveBeenCalled();
    now = START + DAY;
    await scan();
    await scan();
    expect(frontiers.views().get(id)?.stopped).toBe(true);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]![0]).toMatchObject({
      kind: "source-permission",
      data: { sourceId: id, affectedDeviceId: laptop, sourceName: "Example mail" },
    });
    report(frontiers, id, laptop, now, { vouch: true });
    await scan();
    now += 2 * DAY;
    await scan();
    expect(publish).toHaveBeenCalledTimes(2);
  });

  test("a slow source is given three of its own delays", () => {
    const laptop = device("Laptop", "reads");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    report(frontiers, id, laptop, START, { delay: DAY });
    now = START + 3 * DAY - 1;
    expect(frontiers.stopped()).toEqual([]);
    now += 1;
    expect(frontiers.stopped()).toHaveLength(1);
  });

  test("a long walk that is making progress has not stopped", () => {
    const laptop = device("Laptop", "vouches");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    report(frontiers, id, laptop, START, { vouch: true });
    now = START + 3 * DAY;
    report(frontiers, id, laptop, START + HOUR, { hasMore: true });
    expect(frontiers.stopped()).toEqual([]);
    now += DAY;
    expect(frontiers.stopped()).toHaveLength(1);
  });

  test("a passed deadline shortens the wait to an hour, and the watch is named", async () => {
    const laptop = device("Laptop", "vouches");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    const { publish, scan } = alerts(frontiers, true);
    report(frontiers, id, laptop, START, { vouch: true });
    frontiers.heldWatches = held(id, START + HOUR);
    now = START + 2 * HOUR - 1;
    await scan();
    expect(publish).not.toHaveBeenCalled();
    now += 1;
    await scan();
    expect(publish.mock.calls[0]![0].body).toContain("No reply from Jamie");
    expect(frontiers.views().get(id)?.heldWatches).toEqual([
      { id: "w1", name: "No reply from Jamie", dueAt: new Date(START + HOUR).toISOString() },
    ]);
  });

  test("one device going away is one message about all its sources", async () => {
    const laptop = createDevice(db, {
      name: "Laptop",
      kind: "collector",
      capabilities: {
        sourceFrontiers: { mail: { vouches: false }, chat: { vouches: false } },
      } as never,
    }).id;
    const frontiers = service();
    for (const type of ["mail", "chat"]) {
      report(frontiers, source("exclusive", [laptop], type), laptop, START);
    }
    now = START + 2 * DAY;
    const { publish, scan } = alerts(frontiers);
    await scan();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]![0].body).toMatch(/Example \w+ and Example \w+ on Laptop/);
  });

  test("another device reading the same account covers for it", () => {
    const [a, b] = [device("Laptop", "vouches"), device("Desktop", "vouches")];
    const id = source("replicated", [a, b]);
    const frontiers = service();
    report(frontiers, id, a, START, { vouch: true });
    now = START + 5 * DAY;
    report(frontiers, id, b, now, { vouch: true });
    expect(frontiers.stopped()).toEqual([]);
    now += 2 * DAY;
    expect(frontiers.stopped()).toHaveLength(2);
  });

  test.each(["replicated", "handoff"] as const)(
    "an updated device is not called stopped while an older one reads the account (%s)",
    async (mode) => {
      const [a, b] = [device("Laptop", "vouches"), device("Older desktop", "nothing")];
      const id = source(mode, [a, b]);
      const frontiers = service();
      frontiers.leaseHolderOf = () => (mode === "handoff" ? b : null);
      report(frontiers, id, a, START, { vouch: true });
      now = START + 5 * DAY;
      expect(frontiers.stopped()).toEqual([]);
      const { publish, scan } = alerts(frontiers);
      await scan();
      expect(publish).not.toHaveBeenCalled();
      const view = frontiers.views(id).get(id)!;
      expect(view).toMatchObject({ standard: "clock" });
      expect(view.checkedThrough).toBeUndefined();
      expect(view.vouchedThrough).toBeUndefined();
      expect(view.stopped).toBeUndefined();
      expect(view.devices.get(a)?.stopped).toBeUndefined();
    },
  );

  test("one that announced reports and never sent any is missed from the first check", async () => {
    source("exclusive", [device("Laptop", "vouches")]);
    const frontiers = service();
    const { publish, scan } = alerts(frontiers);
    vi.useFakeTimers({ now });
    try {
      await scan();
      expect(publish).not.toHaveBeenCalled();
      now += DAY;
      await scan();
      expect(publish).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("an older build and a paused source are never called stopped", () => {
    const old = device("Older laptop", "nothing");
    source("exclusive", [old]);
    const paused = device("Laptop", "vouches", "collector", "chat");
    const id = source("exclusive", [paused], "chat");
    report(null, id, paused, START, { vouch: true });
    db.prepare("UPDATE sources SET enabled = 0 WHERE id = ?").run(SourceId(id));
    now += 60 * DAY;
    expect(service().stopped()).toEqual([]);
  });
});

describe("a phone that has gone quiet", () => {
  test("is asked about once after two weeks, and still counts until answered", async () => {
    const [a, b] = [device("Phone A", "reads", "ios"), device("Phone B", "reads", "ios")];
    const id = source("partitioned", [a, b]);
    const frontiers = service();
    const { publish, scan } = alerts(frontiers, true);
    report(frontiers, id, b, START, { delay: DAY });
    now = START + 14 * DAY;
    report(frontiers, id, a, now, { delay: DAY });
    drain(frontiers);
    await scan();
    await scan();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]![0].title).toBe("Is Phone B still in use?");
    expect(frontiers.views().get(id)?.devices.get(b)?.quiet).toBe(true);
    expect(sure(frontiers, START + DAY)).toBe(false);

    markSourceFrontier(db, id, b, "quiet-kept", now);
    expect(frontiers.views().get(id)?.devices.get(b)?.quiet).toBeUndefined();
    expect(sure(frontiers, START + DAY)).toBe(false);

    markSourceFrontier(db, id, b, "set-aside", now);
    expect(sure(frontiers, START + DAY)).toBe(true);
    expect(frontiers.views().get(id)?.devices.get(b)?.setAside).toBe(true);
  });
});

describe("the date a source shows", () => {
  test("is the slowest part of a partitioned one and the furthest of a shared one", () => {
    const [a, b] = [device("Phone A", "reads", "ios"), device("Phone B", "reads", "ios")];
    const parts = source("partitioned", [a, b]);
    const [c, d] = [
      device("Laptop", "reads", "collector", "chat"),
      device("Desktop", "reads", "collector", "chat"),
    ];
    const shared = source("replicated", [c, d], "chat");
    const frontiers = service();
    for (const [id, late, early] of [
      [parts, a, b],
      [shared, c, d],
    ] as const) {
      report(frontiers, id, late, START);
      report(frontiers, id, early, START - DAY, { queued: 0 });
    }
    const views = frontiers.views();
    expect(views.get(parts)?.checkedThrough).toBe(new Date(START - DAY).toISOString());
    expect(views.get(shared)?.checkedThrough).toBe(new Date(START).toISOString());
  });

  test("is unknown while one part of it comes from an older build", () => {
    const [a, b] = [device("Phone", "reads", "ios"), device("Older phone", "nothing", "ios")];
    const id = source("partitioned", [a, b]);
    const frontiers = service();
    report(frontiers, id, a, START);
    expect(frontiers.views().get(id)).not.toHaveProperty("checkedThrough");
    expect(frontiers.views().get(id)?.devices.get(b)?.standard).toBe("clock");
  });
});

describe("several browsers feeding one source", () => {
  test("each has to be heard from, and a silent one can be set aside", () => {
    const [a, b] = [
      device("Browser A", "nothing", "browser"),
      device("Browser B", "nothing", "browser"),
    ];
    const id = source("exclusive", [a]);
    const frontiers = service();
    report(frontiers, id, a, START, { delay: DAY });
    report(frontiers, id, b, START - DAY, { delay: DAY });
    drain(frontiers);
    expect(sure(frontiers, START - HOUR)).toBe(false);
    now = START + 14 * DAY;
    expect(frontiers.views().get(id)?.devices.get(b)?.quiet).toBe(true);
    markSourceFrontier(db, id, b, "set-aside", now);
    expect(sure(frontiers, START - HOUR)).toBe(true);
  });

  test("a device that does not host what a collector reads is not listened to", () => {
    const laptop = device("Laptop", "vouches");
    const phone = device("Phone", "vouches", "ios");
    const other = device("Other laptop", "vouches");
    const id = source("exclusive", [laptop]);
    const frontiers = service();
    report(frontiers, id, phone, START, { vouch: true });
    report(frontiers, id, other, START, { vouch: true });
    drain(frontiers);
    expect(sure(frontiers, START - HOUR)).toBe(false);
    expect([...frontiers.views().get(id)!.devices.keys()]).toEqual([laptop]);
  });
});

describe("after its data was wiped", () => {
  test("a phone is waited for until it has read everything again", () => {
    const phone = device("Phone", "nothing", "ios");
    const id = source("partitioned", [phone]);
    const frontiers = service();
    report(frontiers, id, phone, START);
    drain(frontiers);
    expect(sure(frontiers, START - HOUR)).toBe(true);
    now += HOUR;
    resetSourceFrontiers(db, id, phone, now);
    expect(sure(frontiers, START - HOUR)).toBe(false);
    now += HOUR;
    report(frontiers, id, phone, now);
    drain(frontiers);
    expect(sure(frontiers, START - HOUR)).toBe(true);
  });
});

describe("a gateway that was away", () => {
  test("does not hold its own absence against the sources", () => {
    const laptop = device("Laptop", "vouches");
    const id = source("exclusive", [laptop]);
    report(null, id, laptop, START, { vouch: true });
    now = START + 3 * DAY;
    const frontiers = service();
    expect(frontiers.stopped()).toEqual([]);
    now += DAY - 1;
    expect(frontiers.stopped()).toEqual([]);
    now += 1;
    expect(frontiers.stopped()).toHaveLength(1);
  });

  test("still counts the silence from before it went", () => {
    const laptop = device("Laptop", "vouches");
    const desktop = device("Desktop", "vouches", "collector", "chat");
    const silent = source("exclusive", [laptop]);
    report(null, silent, laptop, START, { vouch: true });
    now = START + 20 * HOUR;
    report(null, source("exclusive", [desktop], "chat"), desktop, now, { vouch: true });
    now += 3 * DAY;
    const frontiers = service();
    now += 4 * HOUR;
    expect(frontiers.stopped().map((part) => part.source.id)).toEqual([silent]);
  });
});

test("one source can be viewed without the others", () => {
  const laptop = device("Laptop", "reads");
  const id = source("exclusive", [laptop]);
  const frontiers = service();
  report(frontiers, id, laptop, START);
  expect([...frontiers.views(id).keys()]).toEqual([id]);
  expect(frontiers.views(id).get(id)).toEqual(frontiers.views().get(id));
});
