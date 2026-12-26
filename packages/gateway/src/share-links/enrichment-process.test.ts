// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  HostedProcessLauncher,
  processLauncher,
  setProcessLauncher,
  type ProcessResult,
} from "../process-launcher/index.js";
import { readPublic, type ReadPublic } from "./public.js";
import { enrichShareLink } from "./index.js";

// Substitute only the downloaded executable. The gateway still constructs the request,
// opens its per-run proxy, starts a child through the launcher host and consumes stdout.
vi.mock("./helper.js", () => ({ ensureHelper: () => Promise.resolve("fixture-extractor") }));

// Windows starts an additional native job helper, as in the launcher tests.
const timeoutBudget = process.platform === "win32" ? 5_000 : 1_000;
const original = processLauncher();
const host = new HostedProcessLauncher();
const link = "https://youtu.be/abcdefghijk?t=90&utm_source=fixture-tracker";
const page = "https://www.youtube.com/watch?v=abcdefghijk";
const track = "https://www.youtube.com/api/timedtext?v=abcdefghijk";
const options = { mode: "full", cacheDir: "unused", language: "en-GB" } as const;

beforeAll(async () => {
  vi.stubEnv("OMNESIS_FIXTURE_CREDENTIAL", "must-not-be-inherited");
  expect(await host.start()).toBe(true);
}, 30_000);
afterEach(() => setProcessLauncher(original));
afterAll(() => {
  host.dispose();
  vi.unstubAllEnvs();
});

// The child has no network code. It models a command-line extractor, including
// private capabilities in subtitles, irrelevant media URLs and noisy stderr.
const program = String.raw`
  import assert from "node:assert/strict";
  const args = process.argv.slice(1);
  assert.equal(process.env.OMNESIS_FIXTURE_CREDENTIAL, undefined);
  assert.equal(args.some(arg => arg.includes("abcdefghijk")), false);
  for (const flag of ["--simulate", "--no-playlist", "--no-check-formats", "--ignore-config"])
    assert.ok(args.includes(flag));
  assert.equal(args[args.indexOf("--batch-file") + 1], "-");
  assert.equal(args[args.indexOf("--use-extractors") + 1], "youtube");
  const proxy = new URL(args[args.indexOf("--proxy") + 1]);
  assert.equal(proxy.hostname, "127.0.0.1");
  assert.ok(proxy.password);
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  assert.equal(input, "https://www.youtube.com/watch?v=abcdefghijk\n");
  process.stderr.write("private-diagnostic");
`;

function fixture(scenario: "public" | "private" | "deadline" | "cancel" = "public") {
  const controller = new AbortController();
  const results: ProcessResult[] = [];
  const requests: string[] = [];
  const json = JSON.stringify({
    title: "Building a sundial",
    availability: scenario === "private" ? "private" : "public",
    channel: "Example Workshop",
    chapters: [{ title: "Choosing a dial", start_time: 90 }],
    formats: [{ url: "https://example.org/recording.mp4" }],
    subtitles: { en: [{ ext: "vtt", url: track + "&signature=published-private" }] },
    automatic_captions: { en: [{ ext: "vtt", url: track + "&signature=automatic-private" }] },
  });
  const hang = scenario === "deadline" || scenario === "cancel";
  const output = hang
    ? 'process.stdout.write("partial"); setInterval(() => {}, 60000);'
    : "process.stdout.write(" + JSON.stringify(json) + ");";
  setProcessLauncher({
    async run(command, args, opts) {
      if (command !== "fixture-extractor") return host.run(command, args, opts);
      const result = await host.run(
        process.execPath,
        ["--input-type=module", "-e", program + output, "--", ...args],
        {
          ...opts,
          timeoutMs: scenario === "deadline" ? timeoutBudget : opts.timeoutMs,
          onStdout:
            scenario === "cancel"
              ? () => {
                  controller.abort(new Error("share withdrawn"));
                  return Promise.resolve();
                }
              : opts.onStdout,
        },
      );
      results.push(result);
      return result;
    },
  });

  // Keep origin, address and redirect checks live. Replace DNS and the final
  // HTTPS transport so even an unexpected URL cannot contact the internet.
  const read: ReadPublic = (url, limits) =>
    readPublic(url, limits, {
      resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 as const }]),
      get(candidate, _address, { limit }) {
        requests.push(candidate.href);
        const respond = (type: string, text: string) => {
          const body = Buffer.from(text);
          if (body.length > limit(type)) throw new Error("Disallowed response");
          return Promise.resolve({ type, body, url: candidate });
        };
        if (candidate.href === track + "&signature=published-private")
          return Promise.resolve(new URL("https://example.org/recording.mp4"));
        if (candidate.href === track + "&signature=automatic-private")
          return respond("text/vtt", "WEBVTT\n\n01:32.000 --> 01:35.000\n<v Maya>Align it north.");
        if (candidate.pathname === "/oembed" && candidate.searchParams.get("url") === page) {
          if (scenario === "deadline") throw new Error("Preview unavailable");
          return respond(
            "application/json",
            JSON.stringify({ title: "Preview", author_name: "Studio" }),
          );
        }
        if (candidate.href === page)
          return respond(
            "text/html",
            "<html><head><title>Public workshop</title></head><body><article><p>Use a level surface.</p></article></body></html>",
          );
        throw new Error("Unexpected request");
      },
    });

  return {
    requests,
    results,
    run: (mode: "full" | "metadata" | "off" = "full") =>
      enrichShareLink(link, { ...options, mode, signal: controller.signal }, { read }),
  };
}

it("keeps the helper and signed tracks out of off and metadata shares, then reads captions in full", async () => {
  const { requests, results, run } = fixture();
  expect(await run("off")).toEqual({ status: "off", text: "" });
  expect(requests).toEqual([]);
  expect(await run("metadata")).toEqual({ status: "ok", title: "Preview", text: "Studio" });
  expect(requests).toEqual([expect.stringContaining("https://www.youtube.com/oembed?")]);
  expect(results).toHaveLength(0);

  const saved = await run();
  expect(results.map((result) => result.exitCode)).toEqual([0]);
  expect(saved).toMatchObject({ status: "ok", title: "Building a sundial" });
  expect(saved.text).toContain(page + "&t=90s Choosing a dial");
  expect(saved.text).toContain("Automatic captions (en)");
  expect(saved.text).toContain(page + "&t=92s Maya: Align it north.");
  expect(JSON.stringify(saved)).not.toMatch(/private|signature|fixture-tracker|mp4|proxy/);
  expect(requests.slice(1)).toEqual([
    track + "&signature=published-private",
    track + "&signature=automatic-private",
  ]);
}, 45_000);

it("stops after a private helper response without probing the preview or public page", async () => {
  const { requests, results, run } = fixture("private");
  expect(await run()).toEqual({ status: "blocked", text: "" });
  expect(results.map((result) => result.exitCode)).toEqual([0]);
  expect(requests).toEqual([]);
}, 45_000);

it("kills a stuck helper before falling back through a failed preview to the isolated article reader", async () => {
  const { requests, results, run } = fixture("deadline");
  const saved = await run();
  expect(results.map((result) => result.failure)).toEqual(["timeout"]);
  expect(requests).toEqual([expect.stringContaining("/oembed?"), page]);
  expect(saved).toEqual({ status: "ok", title: "Public workshop", text: "Use a level surface." });
}, 60_000);

it("cancels a live extractor on partial output without starting any fallback", async () => {
  const { requests, results, run } = fixture("cancel");
  await expect(run()).rejects.toThrow("share withdrawn");
  expect(results.map((result) => result.failure)).toEqual(["aborted"]);
  expect(requests).toEqual([]);
}, 45_000);

// The ordinary unit runners may have only a distro Chromium installer shim.
// In CI the portal job explicitly runs this case after provisioning Playwright.
const executable = chromium.executablePath();
it.runIf(existsSync(executable) || process.env.OMNESIS_TEST_SHARE_BROWSER === "1")(
  "runs an inline-only public page in the sandboxed worker and keeps static text on unsupported hosts",
  async () => {
    expect(existsSync(executable)).toBe(true);
    vi.stubEnv("OMNESIS_SHARE_CHROMIUM_BIN", executable);
    const workers: ProcessResult[] = [];
    setProcessLauncher({
      async run(command, args, opts) {
        const result = await host.run(command, args, opts);
        workers.push(result);
        return result;
      },
    });

    const shell = "Preparing the workshop";
    const expanded =
      "Mark a circle on a level surface. Aim the edge north and check the position of the shadow at noon. Leave enough room for the afternoon markers.";
    const html = `<html><head><title>Workshop</title></head><body>
    <article>${shell}</article>
    <script>document.querySelector("article").textContent = ${JSON.stringify(expanded)};</script>
  </body></html>`;
    const saved = await enrichShareLink("https://pages.example.org/workshop", options, {
      read: (url, limits) =>
        readPublic(url, limits, {
          resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 as const }]),
          get: () => Promise.resolve({ url, type: "text/html", body: Buffer.from(html) }),
        }),
    });

    expect(workers).toHaveLength(2);
    expect(workers[0]?.exitCode).toBe(0);
    const browser = workers[1]!;
    expect(browser.failure).toBeUndefined();
    if (browser.exitCode === 0) {
      expect(saved).toEqual({ status: "ok", title: "Workshop", text: expanded });
      return;
    }
    // Some hosts prohibit sandbox user namespaces. Missing dependencies,
    // a parser crash, timeout or failed page evaluation must fail.
    expect(browser.stderr).toMatch(
      /Chromium sandboxing failed|No usable sandbox|Failed to move to new namespace|Running as root without --no-sandbox/u,
    );
    expect(saved).toEqual({ status: "ok", title: "Workshop", text: shell });
  },
  60_000,
);
