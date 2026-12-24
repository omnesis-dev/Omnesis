// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Background calls never keep a worker from a call somebody waits for.
 *
 * The worker is a scripted stand-in that speaks the pool's protocol. It
 * reports each call it takes, holds it until the test opens the call's gate or
 * the pool raises its cancel flag, and, as the real worker does, answers a
 * cancelled call with an error.
 */

import { afterEach, expect, test, vi } from "vitest";

import { runWithPriority } from "../priority.js";
import { SearchWorkerPool } from "./search-pool.js";
import type { CandidateGenRequest, CandidateGenResult } from "../search/candidate-gen.js";

const WORKER = new URL(
  `data:text/javascript,${encodeURIComponent(`
    import { parentPort } from "node:worker_threads";
    const post = (msg) => parentPort.postMessage(msg);
    parentPort.on("message", (msg) => {
      if (msg.type === "init") post({ type: "ready" });
      if (msg.type === "shutdown") post({ type: "shutdownComplete" });
      if (msg.type !== "call") return;
      const flag = new Int32Array(msg.cancelled);
      const gate = new Int32Array(msg.request.gate);
      Atomics.add(gate, 1, 1);
      const deadline = Date.now() + 10000;
      while (!Atomics.load(gate, 0) && !Atomics.load(flag, 0) && Date.now() < deadline)
        Atomics.wait(flag, 0, 0, 5);
      const cost = { id: msg.id, queueMs: 0, execMs: 0, cpuUserUs: 0, cpuSystemUs: 0 };
      if (Atomics.load(flag, 0)) post({ type: "result", ok: false, error: "cancelled", ...cost });
      else post({ type: "result", ok: true, value: { background: msg.background }, ...cost });
    });`)}`,
);

let pool: SearchWorkerPool | undefined;
afterEach(async () => {
  await pool?.dispose();
  pool = undefined;
});

async function start(concurrency = 1): Promise<SearchWorkerPool> {
  pool = new SearchWorkerPool({
    indexDbPath: "/unused",
    configDir: "/unused",
    concurrency,
    workerUrl: WORKER,
    workerExecArgv: [],
  });
  await pool.start();
  return pool;
}

/** A call held until `open`; `taken` counts how often a worker took it. */
function ask(p: SearchWorkerPool, priority: "user" | "background", signal?: AbortSignal) {
  const gate = new Int32Array(new SharedArrayBuffer(8));
  const request = { gate: gate.buffer } as unknown as CandidateGenRequest;
  const answer = Promise.resolve(runWithPriority(priority, () => p.candidateGen(request, signal)));
  answer.catch(() => {});
  return { answer, open: () => Atomics.store(gate, 0, 1), taken: () => Atomics.load(gate, 1) };
}

const saidBackground = async (answer: Promise<CandidateGenResult>) =>
  ((await answer) as unknown as { background: boolean }).background;
const taken = (call: { taken(): number }, times: number) =>
  vi.waitFor(() => expect(call.taken()).toBe(times), { timeout: 10_000, interval: 5 });

test("a call somebody waits for takes the worker from a background one, which runs again", async () => {
  const p = await start();
  const brain = ask(p, "background");
  await taken(brain, 1);
  const user = ask(p, "user");
  await taken(user, 1);
  expect(brain.taken()).toBe(1);
  user.open();
  expect(await saidBackground(user.answer)).toBe(false);
  await taken(brain, 2);
  brain.open();
  expect(await saidBackground(brain.answer)).toBe(true);
  expect(p.inflightCount).toBe(0);
});

test("a background call keeps its worker while another one is free", async () => {
  const p = await start(2);
  const brain = ask(p, "background");
  await taken(brain, 1);
  const user = ask(p, "user");
  user.open();
  await user.answer;
  brain.open();
  await brain.answer;
  expect(brain.taken()).toBe(1);
});

test("queued calls somebody waits for go before queued background ones", async () => {
  const p = await start();
  const running = ask(p, "user");
  await taken(running, 1);
  const brain = ask(p, "background");
  const user = ask(p, "user");
  running.open();
  await taken(user, 1);
  expect(brain.taken()).toBe(0);
  user.open();
  brain.open();
  await brain.answer;
});

test("a background call gives its worker up three times, then finishes", async () => {
  const p = await start();
  const brain = ask(p, "background");
  for (let round = 1; round <= 3; round++) {
    await taken(brain, round);
    const user = ask(p, "user");
    user.open();
    await user.answer;
  }
  await taken(brain, 4);
  const user = ask(p, "user");
  user.open();
  brain.open();
  await Promise.all([brain.answer, user.answer]);
  expect(brain.taken()).toBe(4);
});

test("a background caller that gives up while preempted is answered once and not rerun", async () => {
  const p = await start();
  const controller = new AbortController();
  const brain = ask(p, "background", controller.signal);
  await taken(brain, 1);
  const user = ask(p, "user");
  controller.abort(new Error("given up"));
  await expect(brain.answer).rejects.toThrow("given up");
  user.open();
  await user.answer;
  await vi.waitFor(() => expect(p.inflightCount).toBe(0));
  expect(brain.taken()).toBe(1);
});

test("a preempted call is failed, not stranded, when the pool shuts down", async () => {
  const p = await start();
  const brain = ask(p, "background");
  await taken(brain, 1);
  const user = ask(p, "user");
  const closed = p.dispose();
  await expect(brain.answer).rejects.toThrow();
  await expect(user.answer).rejects.toThrow();
  await closed;
});
