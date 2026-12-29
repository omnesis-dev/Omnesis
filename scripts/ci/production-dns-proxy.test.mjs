// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createSocket } from "node:dgram";
import { Resolver } from "node:dns";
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

/** An upstream that loses the first copies of a question, then answers it with one address. */
async function lossyUpstream(lost) {
  const socket = createSocket("udp4");
  let received = 0;
  socket.on("message", (packet, peer) => {
    if (++received <= lost) return;
    let end = 12;
    while (packet[end]) end += packet[end] + 1;
    end += 5;
    const header = Buffer.from(packet.subarray(0, 12));
    header[2] = 0x81;
    header[3] = 0x80;
    header.writeUInt16BE(1, 6);
    header.writeUInt16BE(0, 8);
    header.writeUInt16BE(0, 10);
    const address = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 1]);
    socket.send(
      Buffer.concat([header, packet.subarray(12, end), address]),
      peer.port,
      peer.address,
    );
  });
  socket.bind(0, "127.0.0.1");
  await once(socket, "listening");
  return { socket, received: () => received };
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

function spawnProxy(config) {
  try {
    return spawnOwnedChildProcess(
      process.platform === "win32" ? "python" : "python3",
      [proxyScript, config],
      { env: process.env },
    );
  } catch (error) {
    retainScratch = ownedProcessCleanupReceipt(error) !== undefined;
    throw error;
  }
}

/** Starts the proxy on a port of its own: another program may hold the first one tried. */
async function startProxy(config, settings, firstPort) {
  const attempts = 5;
  for (let attempt = 1; ; attempt++) {
    const port =
      attempt === 1 && firstPort ? firstPort : 20_000 + Math.floor(Math.random() * 12_000);
    writeFileSync(config, JSON.stringify({ ...settings, listen_port: port }));
    const owner = spawnProxy(config);
    const output = createInterface({ input: owner.child.stdout });
    let errors = "";
    owner.child.stderr.setEncoding("utf8").on("data", (text) => (errors += text));
    try {
      await owner.ready;
      await Promise.race([
        once(output, "line").then(([line]) => expect(line).toBe("ready")),
        owner.joined.then(() => {
          throw new Error(`DNS proxy closed before readiness on port ${port}: ${errors}`);
        }),
      ]);
      return { owner, port };
    } catch (error) {
      await stop(owner);
      const portTaken = /address already in use|WinError 100(?:13|48)/iu.test(errors);
      if (!portTaken || attempt === attempts) throw error;
    } finally {
      output.close();
    }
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
    const config = join(scratch, "proxy.json");
    const record = join(scratch, "refusals.log");
    let owner;
    let port;
    try {
      ({ owner, port } = await startProxy(config, {
        upstream: ["127.0.0.1"],
        upstream_port: upstream.address().port,
        record,
        deny: ["omnesis.app"],
        local: { "relay.example.test": localPort },
      }));
    } catch (error) {
      upstream.close();
      local.close();
      throw error;
    }
    try {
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
      upstream.close();
      if (isOpen(local)) local.close();
      await stop(owner);
    }
  }, 30_000);

  test("starts on another port when the first one is taken", async () => {
    scratch = mkdtempSync(join(tmpdir(), "omnesis-dns-proxy-"));
    const holder = await slowUpstream(0);
    try {
      const taken = holder.address().port;
      const settings = {
        upstream: [],
        record: join(scratch, "refusals.log"),
        deny: ["example.org"],
      };
      const { owner, port } = await startProxy(join(scratch, "proxy.json"), settings, taken);
      try {
        expect(port).not.toBe(taken);
        const refused = await ask(port, query(1, "first.example.org"), 5_000);
        expect(refused[3] & 0x0f).toBe(5);
      } finally {
        await stop(owner);
      }
    } finally {
      holder.close();
    }
  }, 30_000);

  test("answers through an upstream that loses the first copies of a question", async () => {
    scratch = mkdtempSync(join(tmpdir(), "omnesis-dns-proxy-"));
    // A proxy that asked only once would answer SERVFAIL to both of c-ares'
    // first attempts here, and c-ares would give up on a name the upstream knows.
    const upstream = await lossyUpstream(2);
    let started;
    try {
      started = await startProxy(join(scratch, "proxy.json"), {
        upstream: ["127.0.0.1"],
        upstream_port: upstream.socket.address().port,
        record: join(scratch, "refusals.log"),
        deny: ["omnesis.app"],
      });
    } catch (error) {
      upstream.socket.close();
      throw error;
    }
    try {
      // The same resolver the isolation step's direct-DNS probe uses.
      const resolver = new Resolver();
      resolver.setServers([`127.0.0.1:${started.port}`]);
      await expect(
        new Promise((resolve, reject) =>
          resolver.resolve4("unrelated.example.org", (error, addresses) =>
            error ? reject(error) : resolve(addresses),
          ),
        ),
      ).resolves.toEqual(["192.0.2.1"]);
      expect(upstream.received()).toBeGreaterThanOrEqual(3);
    } finally {
      upstream.socket.close();
      await stop(started.owner);
    }
  }, 30_000);
});
