// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, it } from "vitest";
import { BridgeLifecycle } from "./ui-lifecycle.js";

/** Answers like the helper: `status` succeeds, `ask` raises a question first, `die` ends the process. */
const helper = `
const lines = require("node:readline").createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify({ version: 1, ...message }) + "\\n");
lines.on("line", (line) => {
  const { id, command, params } = JSON.parse(line);
  if (command === "die") process.exit(3);
  if (command === "garble") return send({ id: null, ok: false, error: { code: "INVALID_REQUEST", message: "No." } });
  if (command === "refuse") return send({ id, ok: false, error: { code: "NO", message: "Not now." } });
  if (command === "ask") send({ event: "interaction", interaction: { id: "q", kind: "compareCode", code: "12" } });
  send({ id, ok: true, result: { command, params, pid: process.pid } });
});`;

let lifecycle: BridgeLifecycle | undefined;
const start = () =>
  (lifecycle = new BridgeLifecycle({ file: process.execPath, args: ["-e", helper] }));
afterEach(() => lifecycle?.close());

it("answers requests and passes interactions on", async () => {
  const bridge = start();
  const seen: unknown[] = [];
  bridge.onInteraction((interaction) => seen.push(interaction));
  await expect(bridge.request("ask", { a: 1 })).resolves.toMatchObject({ params: { a: 1 } });
  expect(seen).toEqual([{ id: "q", kind: "compareCode", code: "12" }]);
});

it("keeps the code of a refusal", async () => {
  await expect(start().request("refuse")).rejects.toMatchObject({
    code: "NO",
    message: "Not now.",
  });
});

it("starts a new helper after one ended", async () => {
  const bridge = start();
  const first = (await bridge.request("status")) as { pid: number };
  await expect(bridge.request("die")).rejects.toMatchObject({ code: "ENDED" });
  const second = (await bridge.request("status")) as { pid: number };
  expect(second.pid).not.toBe(first.pid);
});

it("replaces an idle helper before it runs out of requests", async () => {
  const bridge = (lifecycle = new BridgeLifecycle(
    { file: process.execPath, args: ["-e", helper] },
    2,
  ));
  const pid = async (command: string) => ((await bridge.request(command)) as { pid: number }).pid;
  const first = await pid("status");
  expect(await pid("updateStatus")).toBe(first);
  expect(await pid("updateStatus")).toBe(first);
  const second = await pid("status");
  expect(second).not.toBe(first);
  expect(await pid("status")).toBe(second);
});

it("does not wait for a request the helper could not read", async () => {
  await expect(start().request("garble")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

it("names the library after the computer when setup creates one", async () => {
  await expect(start().request("prepare", { mode: "home" })).resolves.toMatchObject({
    params: { mode: "home", name: expect.any(String) as string },
  });
});

it("refuses requests once closed", async () => {
  const bridge = start();
  await bridge.request("status");
  await bridge.close();
  await expect(bridge.request("status")).rejects.toMatchObject({ code: "CLOSED" });
});
