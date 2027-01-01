// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { replay } from "../../../brain-life/manual-replay.mts";

it("replays only completed attempts on the sealed inputs and retains the missing denominator", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "studies-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const unit = { input: "fictional material" };
  const packets = [0, 1, 2].map((i) => ({ arm: "a", dir: join(root, "a-" + i), unit }));
  const plan = { sample: "development" };
  const records = [];
  const run = (mode, inputs = packets, p = plan) =>
    replay(
      { root, mode, bank: "demo" },
      p,
      inputs,
      () => ({}),
      (_a, _u, value, usage) => records.push([value, usage?.outputTokens]),
    );
  expect(await run("dry")).toMatchObject({ assigned: 3, completed: 0 });
  await expect(run("dry")).rejects.toThrow();
  await expect(run("report", packets, {})).rejects.toThrow("Changed inputs");
  await expect(run("report", [packets[0], packets[0]])).rejects.toThrow("Duplicate");
  await expect(run("report", [{ ...packets[0], dir: root + "/../scratch" }])).rejects.toThrow(
    "Invalid study arm",
  );
  const dir = packets[0].dir;
  mkdirSync(dir, { mode: 0o700 });
  mkdirSync(packets[1].dir, { mode: 0o700 });
  const sha = (t) => createHash("sha256").update(t).digest("hex");
  const log = [
    { type: "thread.started" },
    { type: "turn.started" },
    { type: "item.completed", item: { type: "agent_message", text: '{"read":[]}' } },
    {
      type: "turn.completed",
      usage: { input_tokens: 101, cached_input_tokens: 80, output_tokens: 5 },
    },
  ]
    .map((v) => JSON.stringify(v))
    .join("\n");
  writeFileSync(join(dir, "events.jsonl"), log);
  writeFileSync(
    join(dir, "reservation.json"),
    JSON.stringify({ input: sha(unit.input), protocol: sha(JSON.stringify(plan)) }),
  );
  const shape = {};
  const protocol = sha(JSON.stringify(plan));
  const events = sha(JSON.stringify([protocol, 0, "a-0", "a", shape, sha(unit.input), log]));
  writeFileSync(join(dir, "response-schema.json"), JSON.stringify(shape));
  writeFileSync(join(dir, "finished.json"), JSON.stringify({ events }));
  records.length = 0;
  expect(await run("report")).toMatchObject({ assigned: 3, completed: 1 });
  expect(records).toEqual([
    [{ read: [] }, 5],
    [undefined, undefined],
    [undefined, undefined],
  ]);
  const other = packets[1].dir;
  for (const file of ["response-schema.json", "reservation.json", "events.jsonl", "finished.json"])
    copyFileSync(join(dir, file), join(other, file));
  await expect(run("report")).rejects.toThrow("Changed receipt");
  rmSync(join(other, "finished.json"));
  await expect(run("report", [packets[1], packets[0], packets[2]])).rejects.toThrow(
    "Changed receipt",
  );
  await expect(run("report", [{ ...packets[0], arm: "b" }])).rejects.toThrow("Changed receipt");
  writeFileSync(join(dir, "response-schema.json"), '{"changed":true}');
  await expect(run("report")).rejects.toThrow("Changed receipt");
  writeFileSync(join(dir, "response-schema.json"), JSON.stringify(shape));
  writeFileSync(join(dir, "events.jsonl"), log + " ");
  await expect(run("report")).rejects.toThrow("Changed receipt");
});
