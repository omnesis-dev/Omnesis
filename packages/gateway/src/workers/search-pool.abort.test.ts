// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A caller that gives up on a search frees its place at once.
 *
 * The worker is a scripted stand-in that speaks the pool's protocol: a call's
 * `bm25Text` names how long it blocks its thread (`slow:400` holds it for
 * 400 ms, as a real candidate generation holds it inside one SQLite
 * statement; `name:held` holds it until the pool raises the call's cancel
 * flag or the test opens the call's gate, so the call cannot answer before
 * its caller gives up or the test lets it), and it logs through the pool when
 * it takes a call and when it finishes one, with whether the call's cancel
 * flag was raised by then. A pool whose config directory ends in `held-init`
 * gets a worker that reports ready only once the test sends it
 * `release-init`. Tests that race a deadline against a worker hold the worker
 * on one of these seams rather than for a number of milliseconds, so their
 * outcome follows from order and never from how fast the test thread runs.
 * The pool under test is the real one; its observables are each call's
 * settlement, `inflightCount` and those log lines, captured through the
 * structured logger's file sink.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Worker } from "node:worker_threads";
import { LogLevel, setLogFile, setLogLevel } from "@omnesis/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { compileSourceFilter } from "../access/filter-sql.js";
import { SearchWorkerPool } from "./search-pool.js";
import type { ScopeSearchAuthorization } from "../search/scope-authorization.js";
import type { CandidateGenRequest, CandidateGenResult } from "../search/candidate-gen.js";

const FILTERED_AUTHORIZATION: ScopeSearchAuthorization = {
  filters: [
    compileSourceFilter(
      {
        sourceId: "ledger:fictional",
        audience: { accessLevel: "direct", capability: "direct" },
        rules: [{ action: "share", match: [] }],
        otherwise: "hide",
      },
      { state: "no-profile" },
    ),
  ],
};

const WORKER = new URL(
  `data:text/javascript,${encodeURIComponent(`
    import { parentPort } from "node:worker_threads";
    const post = (msg) => parentPort.postMessage(msg);
    const say = (message) => post({ type: "log", level: "info", component: "scripted", message });
    const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    parentPort.on("message", (msg) => {
      switch (msg.type) {
        case "init": if (!msg.configDir.endsWith("held-init")) post({ type: "ready" }); break;
        case "release-init": post({ type: "ready" }); break;
        case "call": {
          const text = msg.request.bm25Text;
          say("took " + text);
          if (text.startsWith("crash")) process.exit(1);
          const arg = text.split(":")[1] ?? "0";
          const flag = new Int32Array(msg.cancelled);
          if (arg === "held") {
            const gate = msg.request.gate ? new Int32Array(msg.request.gate) : null;
            const open = () => Atomics.load(flag, 0) === 1 || (gate !== null && Atomics.load(gate, 0) === 1);
            const deadline = Date.now() + 10000;
            while (!open() && Date.now() < deadline) Atomics.wait(flag, 0, 0, 5);
          }
          const ms = arg === "held" ? 0 : Number(arg);
          if (ms > 0) block(ms);
          const cancelled = Atomics.load(new Int32Array(msg.cancelled), 0) === 1;
          say("finished " + text + " cancelled=" + cancelled);
          post({ type: "result", id: msg.id, ok: true, value: { text }, queueMs: 0, execMs: ms,
                 cpuUserUs: 0, cpuSystemUs: 0 });
          break;
        }
        case "shutdown": post({ type: "shutdownComplete" }); break;
      }
    });`)}`,
);

/**
 * A call the scripted worker runs for `ms` milliseconds, or, when `ms` is
 * `"held"`, until its caller gives up or the test opens `gate`; `name` tells
 * calls apart in the log.
 */
function call(name: string, ms: number | "held" = 0, gate?: Gate): CandidateGenRequest {
  return { bm25Text: `${name}:${ms}`, gate: gate?.buffer } as unknown as CandidateGenRequest;
}

/**
 * A flag shared with the worker that lets a held call answer normally, its
 * cancel flag still down. It travels inside the request, which the pool posts
 * to the worker as it is, and posting shares a `SharedArrayBuffer` rather than
 * copying it.
 */
interface Gate {
  readonly buffer: SharedArrayBuffer;
  open(): void;
}

function gate(): Gate {
  const flag = new Int32Array(new SharedArrayBuffer(4));
  return {
    buffer: flag.buffer as SharedArrayBuffer,
    open: () => {
      Atomics.store(flag, 0, 1);
    },
  };
}

/** The pool's current worker per slot. */
function workersOf(p: SearchWorkerPool): Array<Worker | null> {
  return (p as unknown as { slots: Array<{ worker: Worker | null }> }).slots.map((s) => s.worker);
}

function textOf(result: CandidateGenResult): string {
  return (result as unknown as { text: string }).text;
}

async function waitFor(what: string, cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("SearchWorkerPool — callers that give up", () => {
  let dir: string;
  let logPath: string;
  let pool: SearchWorkerPool | undefined;

  const poolLog = (): string => readFileSync(logPath, "utf8");
  const logged = (line: string) => () => poolLog().includes(line);

  const start = async (
    concurrency: number,
    filteredTimeoutMs?: number,
  ): Promise<SearchWorkerPool> => {
    pool = new SearchWorkerPool({
      indexDbPath: join(dir, "index.db"),
      configDir: dir,
      concurrency,
      filteredTimeoutMs,
      workerUrl: WORKER,
      workerExecArgv: [],
    });
    await pool.start();
    return pool;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-swabort-"));
    logPath = join(dir, "pool.log");
    setLogLevel(LogLevel.INFO);
    setLogFile(logPath);
  });

  afterEach(async () => {
    await pool?.dispose();
    pool = undefined;
    setLogFile(null);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a filtered call has a deadline while ordinary calls keep their existing budget", async () => {
    const p = await start(1, 30);
    // The unfiltered call holds the only worker until the test opens its
    // gate, so the filtered call queued behind it can finish only by its
    // deadline.
    const firstGate = gate();
    const first = p.candidateGen(call("unfiltered", "held", firstGate));
    await waitFor("the first call to start", logged("took unfiltered:held"));
    const queued = p.candidateGen({
      ...call("filtered"),
      scopeAuthorization: FILTERED_AUTHORIZATION,
    });
    await expect(queued).rejects.toMatchObject({ name: "TimeoutError" });
    // The unfiltered call has now outlived the filtered deadline, and answers.
    firstGate.open();
    expect(textOf(await first)).toBe("unfiltered:held");
    expect(poolLog()).toContain("finished unfiltered:held cancelled=false");

    // A call scoped by source alone carries no filter, so it has no deadline:
    // a filtered call queued behind it, whose deadline starts later, times
    // out first, and the source-only call still answers once let go.
    const sourceGate = gate();
    const sourceOnly = p.candidateGen({
      ...call("source-only", "held", sourceGate),
      scopeAuthorization: { filters: [] },
    });
    await waitFor("the source-only call to start", logged("took source-only:held"));
    const behind = p.candidateGen({
      ...call("behind"),
      scopeAuthorization: FILTERED_AUTHORIZATION,
    });
    await expect(behind).rejects.toMatchObject({ name: "TimeoutError" });
    sourceGate.open();
    expect(textOf(await sourceOnly)).toBe("source-only:held");
    expect(poolLog()).not.toMatch(/took (filtered|behind)/);

    // A running filtered call is held until the pool raises its cancel flag,
    // which only its deadline does here; the worker is then free again.
    const running = p.candidateGen({
      ...call("running", "held"),
      scopeAuthorization: FILTERED_AUTHORIZATION,
    });
    await expect(running).rejects.toMatchObject({ name: "TimeoutError" });
    await waitFor("the timed out worker to finish", logged("finished running:held cancelled=true"));
    expect(textOf(await p.candidateGen(call("after")))).toBe("after:0");
  });

  test("the filtered deadline includes waiting for a starting worker", async () => {
    pool = new SearchWorkerPool({
      indexDbPath: join(dir, "index.db"),
      configDir: join(dir, "held-init"),
      concurrency: 1,
      filteredTimeoutMs: 20,
      startWaitMs: 1000,
      workerUrl: WORKER,
      workerExecArgv: [],
    });
    const started = pool.start();
    const request = {
      ...call("never-started"),
      scopeAuthorization: FILTERED_AUTHORIZATION,
    } satisfies CandidateGenRequest;
    // The worker reports ready only when told to, after the deadline.
    await expect(pool.candidateGen(request)).rejects.toMatchObject({ name: "TimeoutError" });
    expect(pool.isStarting).toBe(true);
    workersOf(pool)[0]!.postMessage({ type: "release-init" });
    await started;
    expect(poolLog()).not.toContain("took never-started");
  });

  test("a queued call whose caller gives up is rejected at once with the signal's reason and never sent", async () => {
    const p = await start(1);
    const running = p.candidateGen(call("first", 400));
    await waitFor("the first call to start", logged("took first:400"));

    const controller = new AbortController();
    const queued = p.candidateGen(call("abandoned"), controller.signal);
    expect(p.inflightCount).toBe(2);
    const reason = new Error("tool budget spent");
    controller.abort(reason);
    await expect(queued).rejects.toBe(reason);
    // Rejected while the worker is still busy with the first call.
    expect(poolLog()).not.toContain("finished first:400");
    expect(p.inflightCount).toBe(1);

    expect(textOf(await running)).toBe("first:400");
    // The worker is free again, and the withdrawn call never reached it.
    expect(textOf(await p.candidateGen(call("after")))).toBe("after:0");
    expect(poolLog()).not.toContain("took abandoned");
    expect(p.inflightCount).toBe(0);
  });

  test("the next queued call runs as soon as a worker frees, past the withdrawn one", async () => {
    // The spy passes every message through; `sent` reads back the calls the
    // pool has handed a worker so far, in order.
    const postMessage = vi.spyOn(Worker.prototype, "postMessage");
    const sent = (): string[] =>
      postMessage.mock.calls.flatMap(([msg]) => {
        const m = msg as { type?: string; request?: { bm25Text?: string } };
        return m.type === "call" && m.request?.bm25Text ? [m.request.bm25Text] : [];
      });
    try {
      const p = await start(1);
      const first = p.candidateGen(call("first", 300));
      await waitFor("the first call to start", logged("took first:300"));
      const controller = new AbortController();
      const abandoned = p.candidateGen(call("abandoned"), controller.signal);
      const next = p.candidateGen(call("next"));
      controller.abort(new Error("gone"));
      await expect(abandoned).rejects.toThrow("gone");

      // The first call's answer frees the worker, and the pool hands it the
      // next call in the same turn that settles the first: by the time the
      // first caller hears back, `next` has already been sent and nothing is
      // left waiting. A pool that deferred the hand-off to a later tick, or
      // sent the withdrawn call, fails here rather than on a clock.
      const sentWhenFirstSettled = await first.then(() => sent());
      expect(sentWhenFirstSettled).toEqual(["first:300", "next:0"]);
      expect(textOf(await next)).toBe("next:0");
      expect(sent()).toEqual(["first:300", "next:0"]);
      expect(poolLog()).toContain("took next:0");
      expect(poolLog()).not.toContain("took abandoned");
    } finally {
      postMessage.mockRestore();
    }
  });

  test("a queued call goes to whichever worker frees first, not behind a slow one", async () => {
    const p = await start(2);
    const settled: string[] = [];
    const track = (promise: Promise<CandidateGenResult>) =>
      promise.then((r) => {
        settled.push(textOf(r));
      });
    // The slow call holds its worker until the test lets it go, after the
    // queued call has answered.
    const slowGate = gate();
    const slow = track(p.candidateGen(call("slow", "held", slowGate)));
    const quick = track(p.candidateGen(call("quick", 100)));
    await waitFor("both workers to be busy", () => logged("took slow")() && logged("took quick")());
    const queued = track(p.candidateGen(call("queued")));
    await Promise.all([quick, queued]);
    expect(settled).toEqual(["quick:100", "queued:0"]);
    slowGate.open();
    await slow;
    expect(settled).toEqual(["quick:100", "queued:0", "slow:held"]);
  });

  test("a running call's caller is rejected at once, its worker is told, and the late answer is discarded", async () => {
    const p = await start(1);
    const controller = new AbortController();
    // Held until the abort reaches the worker, so it cannot answer first.
    const running = p.candidateGen(call("long", "held"), controller.signal);
    await waitFor("the call to start", logged("took long:held"));
    const reason = new Error("caller gone");
    controller.abort(reason);
    await expect(running).rejects.toBe(reason);
    expect(poolLog()).not.toContain("finished long:held");
    // It still holds its worker until it returns.
    expect(p.inflightCount).toBe(1);

    await waitFor("the late answer", logged("given up on"));
    expect(poolLog()).toContain("finished long:held cancelled=true");
    expect(p.inflightCount).toBe(0);
    expect(textOf(await p.candidateGen(call("after")))).toBe("after:0");
  });

  test("a signal that has already fired is refused before anything is queued", async () => {
    const p = await start(1);
    const reason = new Error("already gone");
    await expect(p.candidateGen(call("never"), AbortSignal.abort(reason))).rejects.toBe(reason);
    await expect(
      p.temporalIntent(
        "budget last week",
        { nowMs: 0, timeZone: "UTC" } as never,
        AbortSignal.abort(reason),
      ),
    ).rejects.toBe(reason);
    expect(p.inflightCount).toBe(0);
    expect(textOf(await p.candidateGen(call("after")))).toBe("after:0");
    expect(poolLog()).not.toContain("took never");
  });

  test("aborts never terminate or strand a worker, and calls keep flowing through a burst of them", async () => {
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    try {
      const p = await start(2);
      const workers = () => workersOf(p);
      const before = workers();

      // Every other call is one its caller gives up on. Those hold their
      // worker until the abort reaches it, so whether one is running or still
      // queued when the caller gives up, it can never answer first.
      const outcomes: Array<Promise<string>> = [];
      const controllers: AbortController[] = [];
      for (let i = 0; i < 12; i++) {
        const controller = new AbortController();
        controllers.push(controller);
        outcomes.push(
          p.candidateGen(call(`burst${i}`, i % 2 === 1 ? "held" : 40), controller.signal).then(
            (r) => textOf(r),
            (err: Error) => `aborted ${err.message}`,
          ),
        );
      }
      // Give up on every other call: some are running, the rest still queued.
      await waitFor("the first calls to start", logged("took burst1:held"));
      controllers.forEach((c, i) => {
        if (i % 2 === 1) c.abort(new Error(`gone ${i}`));
      });

      const results = await Promise.all(outcomes);
      results.forEach((result, i) => {
        expect(result).toBe(i % 2 === 1 ? `aborted gone ${i}` : `burst${i}:40`);
      });
      await waitFor("every worker to be free", () => p.inflightCount === 0);
      // The running calls given up on finished only once told to.
      expect(poolLog()).toContain("finished burst1:held cancelled=true");
      expect(poolLog()).not.toMatch(/finished burst\d+:held cancelled=false/);
      expect(textOf(await p.candidateGen(call("after")))).toBe("after:0");
      expect(textOf(await p.candidateGen(call("again")))).toBe("again:0");
      expect(workers()).toEqual(before);
      expect(terminate).not.toHaveBeenCalled();
    } finally {
      terminate.mockRestore();
    }
  });

  test("a temporal reading whose caller gives up while it waits is withdrawn too", async () => {
    const p = await start(1);
    const running = p.candidateGen(call("first", 300));
    await waitFor("the first call to start", logged("took first:300"));
    const controller = new AbortController();
    const reading = p.temporalIntent(
      "budget last week",
      { nowMs: 0, timeZone: "UTC" } as never,
      controller.signal,
    );
    expect(p.inflightCount).toBe(2);
    const reason = new Error("gone");
    controller.abort(reason);
    await expect(reading).rejects.toBe(reason);
    expect(p.inflightCount).toBe(1);
    await running;
  });

  test("a call queued when the pool is disposed is rejected and never sent", async () => {
    const p = await start(1);
    const running = p.candidateGen(call("first", 200));
    await waitFor("the first call to start", logged("took first:200"));
    const queued = p.candidateGen(call("queued"));
    const disposed = p.dispose();
    await expect(queued).rejects.toThrow("search worker pool shut down");
    await disposed;
    await running.catch(() => undefined);
    expect(poolLog()).not.toContain("took queued");
    pool = undefined;
  });

  test("a worker that dies fails its own call, and with no worker left the queued calls fail too", async () => {
    const p = await start(1);
    const crashing = p.candidateGen(call("crash", 100));
    const queued = p.candidateGen(call("queued"));
    await expect(crashing).rejects.toThrow();
    await expect(queued).rejects.toThrow();
    expect(p.inflightCount).toBe(0);
    expect(poolLog()).not.toContain("took queued");
  });

  test("a call queued behind a dying worker waits for the worker still up", async () => {
    const p = await start(2);
    const slow = p.candidateGen(call("slow", 300));
    await waitFor("the slow call to start", logged("took slow:300"));
    const crashing = p.candidateGen(call("crash", 0));
    const queued = p.candidateGen(call("queued"));
    await expect(crashing).rejects.toThrow();
    expect(textOf(await queued)).toBe("queued:0");
    expect(textOf(await slow)).toBe("slow:300");
  });

  test("a call answered before its caller gives up is unaffected by a later abort", async () => {
    const p = await start(1);
    const controller = new AbortController();
    expect(textOf(await p.candidateGen(call("done"), controller.signal))).toBe("done:0");
    controller.abort(new Error("late"));
    expect(p.inflightCount).toBe(0);
    expect(poolLog()).not.toContain("given up on");
  });
});
