// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test, vi } from "vitest";
import { LocalVoiceSeparator, type VoiceWorkerProcess } from "./local-voice-separator.js";
import type { VoiceWorkerMessage } from "./voice-worker-protocol.js";

/** A worker whose exit the test decides, so disposal's wait for it is observable. */
class Worker implements VoiceWorkerProcess {
  private readonly closure = Promise.withResolvers<void>();
  readonly joined = this.closure.promise;
  message: ((message: VoiceWorkerMessage) => void) | undefined;
  exit: ((info: { code: number | null; signal: string | null; error?: Error }) => void) | undefined;
  write = vi.fn();
  kill = vi.fn();
  constructor() {
    void this.joined.catch(() => undefined);
  }
  onMessage(handler: (message: VoiceWorkerMessage) => void) {
    this.message = handler;
  }
  onExit(handler: NonNullable<Worker["exit"]>) {
    this.exit = handler;
  }
  ready() {
    this.message?.({ type: "ready" });
  }
  finish() {
    this.exit?.({ code: null, signal: "SIGKILL" });
    this.closure.resolve();
  }
  failJoin(error: Error) {
    this.closure.reject(error);
  }
}
const models = { segmentation: "/example/segmentation.onnx", embedding: "/example/embedding.onnx" };
const separator = (spawnWorker: () => VoiceWorkerProcess, requestTimeoutMs?: number) =>
  new LocalVoiceSeparator({
    model: "invented-scripted-model",
    models,
    spawnWorker,
    ...(requestTimeoutMs ? { requestTimeoutMs } : {}),
  });

test("disposing during startup waits for the worker to exit; a late ready cannot revive it", async () => {
  const worker = new Worker();
  const spawn = vi.fn(() => worker);
  const local = separator(spawn);
  const rejected = expect(local.group([new Float32Array([1, 0])], [1])).rejects.toThrow("disposed");
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
  let closed = false;
  const disposed = local.dispose();
  expect(local.dispose()).toBe(disposed);
  void disposed.then(() => {
    closed = true;
  });
  await rejected;
  await Promise.resolve();
  expect(closed).toBe(false);
  expect(worker.kill).toHaveBeenCalled();
  worker.ready();
  worker.finish();
  await disposed;
  expect(closed).toBe(true);
  await expect(local.group([new Float32Array([1, 0])], [1])).rejects.toThrow("disposed");
  expect(spawn).toHaveBeenCalledOnce();
});

test("disposing cancels an active request and waits for the worker to exit", async () => {
  const worker = new Worker();
  const local = separator(() => worker);
  const rejected = expect(local.group([new Float32Array([1, 0])], [1])).rejects.toThrow("disposed");
  await vi.waitFor(() => expect(worker.message).toBeDefined());
  worker.ready();
  await vi.waitFor(() => expect(worker.write).toHaveBeenCalledOnce());
  let closed = false;
  const disposed = local.dispose().then(() => {
    closed = true;
  });
  await rejected;
  expect(closed).toBe(false);
  worker.finish();
  await disposed;
  expect(closed).toBe(true);
});

test("a timed-out worker that has not exited keeps disposal pending until it does", async () => {
  const worker = new Worker();
  const local = separator(() => worker, 10);
  const rejected = expect(local.group([new Float32Array([1, 0])], [1])).rejects.toThrow(
    "timed out",
  );
  await vi.waitFor(() => expect(worker.message).toBeDefined());
  worker.ready();
  await rejected;
  expect(worker.kill).toHaveBeenCalled();
  let closed = false;
  const disposed = local.dispose().then(() => {
    closed = true;
  });
  await Promise.resolve();
  expect(closed).toBe(false);
  worker.finish();
  await disposed;
  expect(closed).toBe(true);
});

test("a worker that exits during startup is still waited for by disposal", async () => {
  const worker = new Worker();
  worker.onExit = (handler) => {
    worker.exit = handler;
    handler({ code: 1, signal: null });
  };
  const local = separator(() => worker);
  await expect(local.group([new Float32Array([1, 0])], [1])).rejects.toThrow("failed to start");
  let closed = false;
  const disposed = local.dispose().then(() => {
    closed = true;
  });
  await Promise.resolve();
  expect(closed).toBe(false);
  worker.finish();
  await disposed;
});

test("an exit that cannot be confirmed fails disposal and refuses another worker", async () => {
  const worker = new Worker();
  const spawn = vi.fn(() => worker);
  const local = separator(spawn);
  const rejected = expect(local.group([new Float32Array([1, 0])], [1])).rejects.toThrow("disposed");
  await vi.waitFor(() => expect(worker.message).toBeDefined());
  worker.ready();
  await vi.waitFor(() => expect(worker.write).toHaveBeenCalledOnce());
  const disposal = local.dispose();
  await rejected;
  worker.failJoin(new Error("Owned cleanup unconfirmed"));
  await expect(disposal).rejects.toThrow("cleanup unconfirmed");
  expect(local.dispose()).toBe(disposal);
  await expect(local.group([new Float32Array([1, 0])], [1])).rejects.toThrow();
  expect(spawn).toHaveBeenCalledOnce();
});
