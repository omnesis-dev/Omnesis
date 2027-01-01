// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { beforeAll, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { digest, roster } from "../../../brain-life/decisions/cases.mts";
import { mixedImages, mixedChat } from "../../../brain-life/decisions/mixed-chat.mts";
import { puppet } from "../../../brain-life/dialogue-protocol.mts";

let images;
beforeAll(() => {
  images = mixedImages("practice");
}, 45_000);

it("hands the reader a first-import image and question positions without any decision labels", () => {
  const examples = roster("practice");
  expect(images.rosterDigest).toBe(digest(examples));
  expect(images.versions).toHaveLength(1);
  const [{ image, requests }] = images.versions;
  expect(requests).toEqual(examples.map(({ ask }, i) => ({ i, ask })));
  const db = new Database(image);
  try {
    expect(db.prepare("SELECT count(*) AS n FROM documents").get().n).toBeGreaterThan(1000);
    expect(
      db
        .prepare(
          "SELECT count(*) AS n FROM documents WHERE id != external_id OR provider_id!='archive'",
        )
        .get().n,
    ).toBe(0);
    expect(db.prepare("SELECT 1 FROM knowledge_nodes LIMIT 1").get()).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM cognition_runs LIMIT 1").get()).toBeUndefined();
  } finally {
    db.close();
  }
});

it("rejects changed assignments, missing positions and modified byte images before boot", async () => {
  const driver = { stop: new AbortController().signal, run: puppet, phase: vi.fn() };
  const [{ image, ...rest }] = images.versions;
  const changed = Buffer.from(image);
  changed[changed.length - 1] ^= 1;
  await expect(
    mixedChat({ ...images, versions: [{ ...rest, image: changed }] }, 0, driver),
  ).rejects.toThrow("Changed mixed image");
  await expect(mixedChat(images, -1, driver)).rejects.toThrow("missing request");
  const requests = rest.requests.map(({ ask, i }) => ({ ask: ask + "!", i }));
  await expect(
    mixedChat({ ...images, versions: [{ ...rest, image, requests }] }, 0, driver),
  ).rejects.toThrow("Changed or missing request");
  expect(driver.phase).not.toHaveBeenCalled();
});

it("refuses a missing guard before dispatch and restores the isolated home on cancellation", async () => {
  const run = vi.fn();
  await expect(mixedChat(images, 0, { stop: new AbortController().signal, run })).rejects.toThrow(
    "Missing conversation guard",
  );
  await expect(
    mixedChat(images, 0, { stop: AbortSignal.abort(Error("Stopped")), run, guard: vi.fn() }),
  ).rejects.toThrow("Stopped");
  const env = process.env;
  for (let i = 0; i < 2; i++) {
    let home;
    await expect(
      mixedChat(images, 0, {
        stop: new AbortController().signal,
        run: puppet,
        phase: () => {
          home = process.env.HOME;
          expect(home).not.toBe(env.HOME);
          expect(process.env.OMNESIS_RUNTIME_MODE).toBe("test");
          expect(process.env.OMNESIS_TELEMETRY).toBe("off");
          throw Error("Stopped at setup");
        },
      }),
    ).rejects.toThrow("Stopped at setup");
    expect(process.env).toBe(env);
    expect(existsSync(home)).toBe(false);
  }
  expect(run).not.toHaveBeenCalled();
});
