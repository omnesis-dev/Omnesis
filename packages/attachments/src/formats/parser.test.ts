// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AttachmentParser, parserArguments } from "./parser.js";
import { createAttachmentExtractor } from "./extract.js";

const parsers: AttachmentParser[] = [];
function parser(entry?: URL) {
  const instance = new AttachmentParser(entry);
  parsers.push(instance);
  return instance;
}

afterEach(async () => {
  await Promise.all(parsers.splice(0).map((instance) => instance.dispose()));
});

/** A parser that can stall or crash on a file, without depending on a parser bug. */
const scriptedParser = new URL(
  `data:text/javascript,${encodeURIComponent(`
  import { getHeapStatistics } from 'node:v8';
  process.on('message', ({id, data}) => {
    if (data[0] === 0) { while (true) {} }
    if (data[0] === 2) process.exit(1);
    if (data[0] === 3) throw new Error('synthetic parser failure');
    if (data[0] === 6) {
      const retained = [];
      while (true) retained.push(new Array(1_000_000).fill(retained.length));
    }
    if (data[0] === 8) {
      process.send({id, ok: true, result: {text: String(getHeapStatistics().heap_size_limit), truncated: false}});
      return;
    }
    if (data[0] === 7) {
      process.send({id, ok: true, result: {text: String(process.pid), truncated: false}});
      return;
    }
    process.send({id, ok: true, result: {text: String(data[0]), truncated: false}});
  });
`)}`,
);

describe("attachment parser isolation", () => {
  test.each([
    { prefix: [], script: ["--import", "tsx", "parser-worker.ts"] },
    { prefix: ["--node"], script: ["parser-worker.js"] },
    { prefix: ["--data-use", "scope", "--node"], script: ["parser-worker.js"] },
  ])("places heap flags after the runtime prefix $prefix", ({ prefix, script }) => {
    const flags = ["--max-old-space-size=256", "--max-semi-space-size=8"];
    expect(parserArguments([...prefix, ...script])).toEqual([...prefix, ...flags, ...script]);
    expect(
      parserArguments([...prefix, ...script], new URL("data:text/javascript,process.exit(0)")),
    ).toEqual([...prefix, ...flags, "--input-type=module", "--eval", "process.exit(0)"]);
  });
  test.each(["busy", "starting"] as const)(
    "a %s production parser stops after its owning collector is killed",
    async (mode) => {
      const dir = mkdtempSync(join(tmpdir(), "omnesis-parser-owner-"));
      const pidPath = join(dir, "parser.pid");
      const busyEntry = new URL(
        `data:text/javascript,${encodeURIComponent(`
      import { writeFileSync } from "node:fs";
      if (${JSON.stringify(mode)} === "starting") {
        writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      await import(${JSON.stringify(new URL("../register-tsx.mjs", import.meta.url).href)});
      await import(${JSON.stringify(new URL("./parser-worker.ts", import.meta.url).href)});
      process.on("message", () => {
        writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
        while (true) {}
      });
    `)}`,
      );
      const owner = spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
      const { AttachmentParser } = await import(process.argv[1]);
      const parser = new AttachmentParser(new URL(process.argv[2]));
      await parser.parse(new Uint8Array([0]), "text/rtf", { timeoutMs: 30000 });
      await parser.dispose();
    `,
          new URL("./parser.ts", import.meta.url).href,
          busyEntry.href,
        ],
        { stdio: ["ignore", "ignore", "inherit"] },
      );
      const ownerClosed = once(owner, "close");
      let parserPid = 0;
      const running = (pid: number): boolean => {
        if (pid <= 1) return false;
        try {
          process.kill(pid, 0);
          // An orphan can remain a zombie until the test host's init reaps it.
          if (
            process.platform === "linux" &&
            /\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"))
          )
            return false;
          return true;
        } catch (error) {
          if (["ESRCH", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? ""))
            return false;
          throw error;
        }
      };
      try {
        await expect
          .poll(
            () => {
              try {
                return Number(readFileSync(pidPath, "utf8"));
              } catch {
                return 0;
              }
            },
            { timeout: 5_000 },
          )
          .toBeGreaterThan(1);
        parserPid = Number(readFileSync(pidPath, "utf8"));
        expect(Number.isSafeInteger(parserPid)).toBe(true);
        owner.kill("SIGKILL");
        await ownerClosed;
        await expect.poll(() => running(parserPid), { timeout: 8_000 }).toBe(false);
      } finally {
        if (owner.exitCode === null && owner.signalCode === null) owner.kill("SIGKILL");
        await ownerClosed;
        if (running(parserPid)) process.kill(parserPid, "SIGKILL");
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  test("the production parser enforces its own heap limit under inherited larger Node heaps", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-parser-heap-"));
    try {
      const heapPath = join(dir, "heap.json");
      const preload = join(dir, "probe.mjs");
      writeFileSync(
        preload,
        `
        import { getHeapStatistics } from "node:v8";
        import { writeFileSync } from "node:fs";
        import { isMainThread } from "node:worker_threads";
        if (isMainThread && process.argv[1]?.endsWith("parser-worker.ts")) {
          writeFileSync(${JSON.stringify(heapPath)}, JSON.stringify(getHeapStatistics()));
        }
      `,
      );
      const child = spawnSync(
        process.execPath,
        [
          "--max-old-space-size=512",
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
        const { AttachmentParser } = await import(process.argv[1]);
        const parser = new AttachmentParser();
        try {
          const result = await parser.parse(Buffer.from(String.raw\`{\\rtf1 Valid text}\`), "text/rtf");
          process.stdout.write(JSON.stringify(result));
        } finally { await parser.dispose(); }
      `,
          new URL("./parser.ts", import.meta.url).href,
        ],
        {
          encoding: "utf8",
          timeout: 10_000,
          env: {
            ...process.env,
            NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=512 --import=${pathToFileURL(preload).href}`,
          },
        },
      );
      expect(child.error, child.stderr).toBeUndefined();
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toEqual({ text: "Valid text", truncated: false });
      const stats = JSON.parse(readFileSync(heapPath, "utf8")) as { heap_size_limit: number };
      expect(stats.heap_size_limit).toBeGreaterThan(256 * 1024 * 1024);
      expect(stats.heap_size_limit).toBeLessThanOrEqual(300 * 1024 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("idle retirement finishes before a later file opens a fresh parser process", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const instance = parser(scriptedParser);
      const first = await instance.parse(new Uint8Array([7]), "text/rtf");
      await vi.advanceTimersByTimeAsync(30_001);
      const next = await instance.parse(new Uint8Array([7]), "text/rtf");
      expect(first?.text).toBeDefined();
      expect(next?.text).toBeDefined();
      expect(next?.text).not.toBe(first?.text);
    } finally {
      vi.useRealTimers();
    }
  });
  test("a stuck file leaves the event loop running, is terminated, and does not poison the next file", async () => {
    const instance = parser(scriptedParser);
    let heartbeats = 0;
    const heartbeat = setInterval(() => {
      heartbeats++;
    }, 10);
    try {
      const stalled = instance.parse(new Uint8Array([0]), "text/rtf", { timeoutMs: 500 });
      const next = instance.parse(new Uint8Array([1]), "text/rtf");
      expect(await stalled).toBeNull();
      expect(heartbeats).toBeGreaterThan(1);
      expect(await next).toEqual({ text: "1", truncated: false });
    } finally {
      clearInterval(heartbeat);
    }
  });

  test.each([2, 3])(
    "a file that exits or crashes its parser (%i) leaves the next file usable",
    async (byte) => {
      const instance = parser(scriptedParser);
      expect(await instance.parse(new Uint8Array([byte]), "text/rtf")).toBeNull();
      expect(await instance.parse(new Uint8Array([1]), "text/rtf")).toEqual({
        text: "1",
        truncated: false,
      });
    },
  );

  test("a file that exhausts the parser heap leaves the collector and the next file usable", async () => {
    const instance = parser(scriptedParser);
    const limit = await instance.parse(new Uint8Array([8]), "text/rtf");
    expect(Number(limit?.text)).toBeLessThanOrEqual(300 * 1024 * 1024);
    expect(await instance.parse(new Uint8Array([6]), "text/rtf")).toBeNull();
    expect(await instance.parse(new Uint8Array([1]), "text/rtf")).toEqual({
      text: "1",
      truncated: false,
    });
  });

  test("the shared extractor keeps heartbeats running while the real parser reads a large skipped destination", async () => {
    const extract = createAttachmentExtractor();
    const bytes = Buffer.from(`{\\rtf1{\\pict ${"a".repeat(20 * 1024 * 1024)}}Visible text}`);
    let heartbeats = 0;
    const heartbeat = setInterval(() => {
      heartbeats++;
    }, 1);
    try {
      expect(await extract(bytes, "application/rtf")).toEqual({
        text: "Visible text",
        truncated: false,
      });
      expect(heartbeats).toBeGreaterThan(1);
    } finally {
      clearInterval(heartbeat);
    }
  });

  test("concurrent files retain their own replies and do not transfer the caller's bytes", async () => {
    const instance = parser(scriptedParser);
    const inputs = [1, 4, 5].map((byte) => new Uint8Array([byte]));
    const results = await Promise.all(inputs.map((bytes) => instance.parse(bytes, "text/rtf")));
    expect(results.map((result) => result?.text)).toEqual(["1", "4", "5"]);
    expect(inputs.map((bytes) => [...bytes])).toEqual([[1], [4], [5]]);
  });

  test("the real parser process preserves extraction limits and MIME charset parameters", async () => {
    const instance = parser();
    const rtf = new TextEncoder().encode("{\\rtf1 Invented text for a parser test}");
    expect(await instance.parse(rtf, "text/rtf", { maxTextLength: 13 })).toEqual({
      text: "Invented text",
      truncated: true,
    });
    const html = Buffer.from("<p>caf\u00e9</p>", "latin1");
    expect(await instance.parse(html, "text/html; charset=windows-1252")).toEqual({
      text: "café",
      truncated: false,
    });
  });

  test("closing drains accepted work and refuses new files", async () => {
    const instance = parser(scriptedParser);
    const accepted = instance.parse(new Uint8Array([1]), "text/rtf");
    const closed = instance.dispose();
    await expect(instance.parse(new Uint8Array([4]), "text/rtf")).rejects.toThrow("closed");
    expect((await accepted)?.text).toBe("1");
    await closed;
  });

  test("concurrent closes all wait until the same parser has been joined", async () => {
    const instance = parser(scriptedParser);
    const result = await instance.parse(new Uint8Array([7]), "text/rtf");
    const pid = Number(result?.text);
    expect(Number.isSafeInteger(pid)).toBe(true);
    expect(pid).toBeGreaterThan(1);
    let firstClosed = false;
    const first = instance.dispose().then(() => {
      firstClosed = true;
    });
    const second = instance.dispose();
    await second;
    expect(firstClosed).toBe(true);
    expect(() => process.kill(pid, 0)).toThrow();
    await first;
  });
});
