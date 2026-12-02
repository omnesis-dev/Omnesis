// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
import { AttachmentParser } from "./parser.js";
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
const scriptedWorker = new URL(
  `data:text/javascript,${encodeURIComponent(`
  import { parentPort, threadId } from 'node:worker_threads';
  parentPort.on('message', ({id, data}) => {
    if (data[0] === 0) { while (true) {} }
    if (data[0] === 2) process.exit(1);
    if (data[0] === 3) throw new Error('synthetic parser failure');
    if (data[0] === 6) {
      const retained = [];
      while (true) retained.push(new Array(1_000_000).fill(retained.length));
    }
    if (data[0] === 7) {
      parentPort.postMessage({id, ok: true, result: {text: String(threadId), truncated: false}});
      return;
    }
    parentPort.postMessage({id, ok: true, result: {text: String(data[0]), truncated: false}});
  });
`)}`,
);

describe("attachment parser isolation", () => {
  test("idle retirement finishes before a later file opens a fresh worker", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const instance = parser(scriptedWorker);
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
    const instance = parser(scriptedWorker);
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
      const instance = parser(scriptedWorker);
      expect(await instance.parse(new Uint8Array([byte]), "text/rtf")).toBeNull();
      expect(await instance.parse(new Uint8Array([1]), "text/rtf")).toEqual({
        text: "1",
        truncated: false,
      });
    },
  );

  test("a file that exhausts the parser heap leaves the collector and the next file usable", async () => {
    const instance = parser(scriptedWorker);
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
    const instance = parser(scriptedWorker);
    const inputs = [1, 4, 5].map((byte) => new Uint8Array([byte]));
    const results = await Promise.all(inputs.map((bytes) => instance.parse(bytes, "text/rtf")));
    expect(results.map((result) => result?.text)).toEqual(["1", "4", "5"]);
    expect(inputs.map((bytes) => [...bytes])).toEqual([[1], [4], [5]]);
  });

  test("the real worker preserves extraction limits and MIME charset parameters", async () => {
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
    const instance = parser(scriptedWorker);
    const accepted = instance.parse(new Uint8Array([1]), "text/rtf");
    const closed = instance.dispose();
    await expect(instance.parse(new Uint8Array([4]), "text/rtf")).rejects.toThrow("closed");
    expect((await accepted)?.text).toBe("1");
    await closed;
  });
});
