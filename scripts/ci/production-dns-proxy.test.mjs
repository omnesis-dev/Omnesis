// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createSocket } from "node:dgram";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { ownedProcessCleanupReceipt, spawnOwnedChildProcess } from "@omnesis/core";
import { afterEach, describe, expect, test } from "vitest";

const proxyScript = join(import.meta.dirname, "production-dns-proxy.py");

function query(id, name) {
  const header = Buffer.from([id >> 8, id & 255, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
  const labels = name
    .split(".")
    .map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
  return Buffer.concat([header, ...labels, Buffer.from([0, 0, 1, 0, 1])]);
}

/** An upstream that answers every question, slower than an impatient client waits. */
async function slowUpstream(delayMs) {
  const socket = createSocket("udp4");
  socket.on("message", (packet, peer) => {
    const answer = Buffer.from(packet);
    answer[2] |= 0x80;
    setTimeout(() => socket.send(answer, peer.port, peer.address), delayMs);
  });
  socket.bind(0, "127.0.0.1");
  await once(socket, "listening");
  return socket;
}

function isOpen(socket) {
  try {
    return socket.address() !== undefined;
  } catch {
    return false;
  }
}

async function ask(port, packet, timeoutMs) {
  const socket = createSocket("udp4");
  try {
    socket.send(packet, port, "127.0.0.1");
    const [reply] = await Promise.race([
      once(socket, "message"),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("No DNS answer")), timeoutMs).unref(),
      ),
    ]);
    return reply;
  } finally {
    socket.close();
  }
}

async function abandon(port, packet) {
  const socket = createSocket("udp4");
  await new Promise((resolve) => socket.send(packet, port, "127.0.0.1", resolve));
  socket.close();
}

let scratch;
let retainScratch = false;

async function stop(owner) {
  try {
    await owner.stop();
  } catch (error) {
    // Keep the scratch directory when the process may still be using it.
    retainScratch = ownedProcessCleanupReceipt(error) !== undefined;
    throw error;
  }
}
afterEach(() => {
  if (scratch && !retainScratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
  retainScratch = false;
});

describe("the Windows CI DNS proxy", () => {
  test("keeps answering after clients give up before their answers arrive", async () => {
    scratch = mkdtempSync(join(tmpdir(), "omnesis-dns-proxy-"));
    const upstream = await slowUpstream(300);
    const local = await slowUpstream(0);
    const localPort = local.address().port;
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const config = join(scratch, "proxy.json");
    const record = join(scratch, "refusals.log");
    writeFileSync(
      config,
      JSON.stringify({
        upstream: ["127.0.0.1"],
        upstream_port: upstream.address().port,
        listen_port: port,
        record,
        deny: ["omnesis.app"],
        local: { "relay.example.test": localPort },
      }),
    );
    let owner;
    try {
      owner = spawnOwnedChildProcess(
        process.platform === "win32" ? "python" : "python3",
        [proxyScript, config],
        { env: process.env },
      );
    } catch (error) {
      retainScratch = ownedProcessCleanupReceipt(error) !== undefined;
      upstream.close();
      local.close();
      throw error;
    }
    const output = createInterface({ input: owner.child.stdout });
    owner.child.stderr.resume();
    try {
      await owner.ready;
      await Promise.race([
        once(output, "line").then(([line]) => expect(line).toBe("ready")),
        owner.joined.then(() => {
          throw new Error("DNS proxy closed before readiness");
        }),
      ]);
      const answered = await ask(port, query(1, "first.example.org"), 5_000);
      expect(answered.readUInt16BE(0)).toBe(1);

      // Each answer reaches a closed port. Windows reports that on the
      // proxy's next receive, which once ended its UDP service for good.
      for (let id = 2; id < 22; id++) await abandon(port, query(id, `gone${id}.example.org`));
      await new Promise((resolve) => setTimeout(resolve, 1_000));

      const later = await ask(port, query(99, "later.example.org"), 5_000);
      expect(later.readUInt16BE(0)).toBe(99);
      const refused = await ask(port, query(100, "relay.omnesis.app"), 5_000);
      expect(refused[3] & 0x0f).toBe(5);
      const served = await ask(port, query(101, "name.relay.example.test"), 5_000);
      expect([served.readUInt16BE(0), served[3] & 0x0f]).toEqual([101, 0]);
      // Nobody else is asked once nobody on this computer serves the name.
      const asked = [];
      upstream.on("message", (packet) => asked.push(packet.readUInt16BE(0)));
      await new Promise((resolve) => local.close(resolve));
      const missing = await ask(port, query(102, "relay.example.test"), 5_000);
      expect(missing[3] & 0x0f).toBe(3);
      expect(asked).toEqual([]);
      expect(readFileSync(record, "utf8")).toMatch(/DNS query for relay\.omnesis\.app/u);
    } finally {
      output.close();
      upstream.close();
      if (isOpen(local)) local.close();
      await stop(owner);
    }
  }, 30_000);
});
