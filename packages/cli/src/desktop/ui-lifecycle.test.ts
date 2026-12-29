// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:tls";
import { afterEach, expect, it } from "vitest";
import { BridgeLifecycle } from "./ui-lifecycle.js";
import type { AddressInfo } from "node:net";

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
  if (command === "stop") return send({ id, ok: true, result: { phase: "waiting", stopped: true, command, pid: process.pid } });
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

it("asks a new helper when one that had answered leaves in good order", async () => {
  // Answers one question and leaves without a word at the second.
  const once = `
let asked = false;
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  if (asked) process.exit(0);
  asked = true;
  process.stdout.write(JSON.stringify({ version: 1, id: JSON.parse(line).id, ok: true, result: { pid: process.pid } }) + "\\n");
});`;
  const bridge = (lifecycle = new BridgeLifecycle({ file: process.execPath, args: ["-e", once] }));
  const first = (await bridge.request("status")) as { pid: number };
  const second = (await bridge.request("status")) as { pid: number };
  expect(second.pid).not.toBe(first.pid);
});

it("reports a helper that leaves without ever answering", async () => {
  const bridge = (lifecycle = new BridgeLifecycle({
    file: process.execPath,
    args: ["-e", 'process.stdin.once("data", () => process.exit(0))'],
  }));
  await expect(bridge.request("status")).rejects.toMatchObject({ code: "ENDED" });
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

it("tells the helper that replaces another that the owner stopped Omnesis", async () => {
  const bridge = (lifecycle = new BridgeLifecycle(
    { file: process.execPath, args: ["-e", helper] },
    1,
  ));
  const first = (await bridge.request("stop")) as { pid: number };
  const second = (await bridge.request("status")) as { pid: number };
  expect(second).toMatchObject({ command: "stop", stopped: true });
  expect(second.pid).not.toBe(first.pid);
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

it("reaches the library's own address only when what answers there is the library", async () => {
  const folder = mkdtempSync(join(tmpdir(), "omnesis-reach-"));
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3", "-keyout", key],
      ...["-out", cert, "-subj", "/CN=fictional-library"],
      ...["-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"],
    ],
    { stdio: "ignore" },
  );
  const certificatePEM = readFileSync(cert, "utf8");
  const received: string[] = [];
  const library = createServer({ key: readFileSync(key), cert: certificatePEM }, (socket) => {
    socket.on("error", () => undefined);
    socket.on("data", (data) => {
      received.push(String(data));
      socket.end("here");
    });
  }).listen(0, "127.0.0.1");
  await once(library, "listening");
  const reach = (fingerprint?: string) =>
    start().reach(
      {
        url: "http://127.0.0.1:9",
        token: "test-token",
        certificatePEM,
        capture: {
          url: `https://127.0.0.1:${(library.address() as AddressInfo).port}`,
          ...(fingerprint ? { fingerprint } : {}),
        },
      },
      AbortSignal.timeout(10_000),
    );
  try {
    const { fingerprint256 } = new X509Certificate(certificatePEM);
    const stream = await reach(fingerprint256.replaceAll(":", "").toLowerCase());
    stream.write("hello");
    expect(String((await once(stream, "data"))[0])).toBe("here");
    await expect(reach("0".repeat(64))).rejects.toThrow();
    await expect(reach()).rejects.toMatchObject({ code: "NO_ROUTE" });
    expect(received).toEqual(["hello"]);
  } finally {
    library.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
