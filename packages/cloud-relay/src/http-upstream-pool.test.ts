// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PassThrough } from "node:stream";
import { Socket } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import {
  HTTP_IDLE_CONNECTIONS,
  HTTP_IDLE_MS,
  HTTP_ROUTE_REDIALS,
  HttpUpstreamPool,
} from "./http-upstream-pool.js";
import type { ClientRequest } from "node:http";

const pools: HttpUpstreamPool[] = [];
afterEach(() => {
  for (const pool of pools.splice(0)) pool.close();
  vi.useRealTimers();
});
function fixture() {
  const connect = vi.fn(async (_signal: AbortSignal) => ({
    stream: new PassThrough(),
    path: "relay" as const,
  }));
  const pool = new HttpUpstreamPool(connect);
  pools.push(pool);
  return { pool, connect, signal: new AbortController().signal };
}

test("leases remain exclusive and the idle budget evicts excess connections", async () => {
  const f = fixture();
  const leases = await Promise.all(
    Array.from({ length: HTTP_IDLE_CONNECTIONS + 1 }, () => f.pool.acquire(f.signal)),
  );
  expect(new Set(leases.map((lease) => lease.stream)).size).toBe(leases.length);
  for (const lease of leases) lease.release();
  expect(leases[0]!.stream.destroyed).toBe(true);
  expect(leases.slice(1).every((lease) => !lease.stream.destroyed)).toBe(true);
  expect(await f.pool.acquire(f.signal)).toBe(leases.at(-1));
  for (const lease of leases) lease.discard();
});

test("idle expiry is cancelled on borrowing, rearmed on release, and never kills a busy lease", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const lease = await f.pool.acquire(f.signal);
  lease.release();
  await vi.advanceTimersByTimeAsync(HTTP_IDLE_MS - 1);
  expect(await f.pool.acquire(f.signal)).toBe(lease);
  await vi.advanceTimersByTimeAsync(HTTP_IDLE_MS * 2);
  expect(lease.stream.destroyed).toBe(false);
  lease.release();
  await vi.advanceTimersByTimeAsync(HTTP_IDLE_MS);
  expect(lease.stream.destroyed).toBe(true);
  const next = await f.pool.acquire(f.signal);
  expect(next).not.toBe(lease);
  next.discard();
});

test("route changes discard idle sockets and prevent an old busy lease returning to the pool", async () => {
  const f = fixture();
  const idle = await f.pool.acquire(f.signal);
  const busy = await f.pool.acquire(f.signal);
  idle.release();
  f.pool.invalidate();
  expect(idle.stream.destroyed).toBe(true);
  expect(busy.stream.destroyed).toBe(false);
  busy.release();
  expect(busy.stream.destroyed).toBe(true);
  const fresh = await f.pool.acquire(f.signal);
  expect(f.connect).toHaveBeenCalledTimes(3);
  fresh.discard();
});

function heldDials() {
  const finishes: Array<(value: { stream: PassThrough; path: "local" }) => void> = [];
  const connect = vi.fn(
    (_signal: AbortSignal) =>
      new Promise<{ stream: PassThrough; path: "local" }>((resolve) => {
        finishes.push(resolve);
      }),
  );
  const pool = new HttpUpstreamPool(connect);
  pools.push(pool);
  /** Completes the dial in progress with a new stream. */
  const finish = async (): Promise<PassThrough> => {
    await vi.waitFor(() => expect(finishes.length).toBeGreaterThan(0));
    const stream = new PassThrough();
    finishes.shift()!({ stream, path: "local" });
    return stream;
  };
  return { pool, connect, finish, dials: () => connect.mock.calls.length };
}

test.each(["close", "abort"] as const)(
  "%s wins over a connection that completes after cancellation",
  async (action) => {
    const f = heldDials();
    const caller = new AbortController();
    const acquiring = f.pool.acquire(caller.signal);
    const rejected = expect(acquiring).rejects.toThrow("route changed");
    if (action === "abort") caller.abort();
    else f.pool.close();
    const stream = await f.finish();
    await rejected;
    expect(stream.destroyed).toBe(true);
    expect(f.connect.mock.calls[0]![0].aborted).toBe(action === "abort");
    expect(f.dials()).toBe(1);
  },
);

test("a route change while dialing drops that connection and dials again, instead of failing the request", async () => {
  const f = heldDials();
  const acquiring = f.pool.acquire(new AbortController().signal);
  await vi.waitFor(() => expect(f.dials()).toBe(1));
  f.pool.invalidate();
  const stale = await f.finish();
  await vi.waitFor(() => expect(f.dials()).toBe(2));
  const fresh = await f.finish();
  const lease = await acquiring;
  expect(stale.destroyed).toBe(true);
  expect(lease.stream).toBe(fresh);
  expect(fresh.destroyed).toBe(false);
  // Dialled on the current route, it may return to the pool.
  lease.release();
  expect(await f.pool.acquire(new AbortController().signal)).toBe(lease);
  lease.discard();
});

test("a route that changes during every dial fails the request after a bounded number of dials", async () => {
  const f = heldDials();
  const acquiring = f.pool.acquire(new AbortController().signal);
  const rejected = expect(acquiring).rejects.toThrow("route changed");
  const streams: PassThrough[] = [];
  for (let dial = 1; dial <= HTTP_ROUTE_REDIALS; dial++) {
    await vi.waitFor(() => expect(f.dials()).toBe(dial));
    f.pool.invalidate();
    streams.push(await f.finish());
  }
  await rejected;
  expect(f.dials()).toBe(HTTP_ROUTE_REDIALS);
  expect(streams.every((stream) => stream.destroyed)).toBe(true);
});

test("only cancellation during dialing aborts a connect; a former borrower cannot kill its successor", async () => {
  const f = fixture();
  const first = new AbortController();
  const lease = await f.pool.acquire(first.signal);
  lease.release();
  expect(await f.pool.acquire(f.signal)).toBe(lease);
  first.abort();
  expect(f.connect.mock.calls[0]![0].aborted).toBe(false);
  expect(lease.stream.destroyed).toBe(false);
  lease.discard();
});

test("closed, aborted and failed dials never supply an upstream", async () => {
  const f = fixture();
  f.connect.mockRejectedValueOnce(new Error("TLS identity refused"));
  await expect(f.pool.acquire(f.signal)).rejects.toThrow("TLS identity refused");
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(f.pool.acquire(cancelled.signal)).rejects.toThrow();
  f.pool.close();
  f.pool.close();
  await expect(f.pool.acquire(f.signal)).rejects.toThrow("closed");
  expect(f.connect).toHaveBeenCalledTimes(1);
});

test("a socket destroyed before its close event is never reused", async () => {
  const f = fixture();
  const old = await f.pool.acquire(f.signal);
  old.release();
  old.stream.destroy();
  const fresh = await f.pool.acquire(f.signal);
  expect(fresh).not.toBe(old);
  fresh.discard();
});

test("release after destruction or close cannot retain a connection", async () => {
  const f = fixture();
  const destroyed = await f.pool.acquire(f.signal);
  destroyed.stream.destroy();
  destroyed.release();
  destroyed.release();
  const busy = await f.pool.acquire(f.signal);
  f.pool.close();
  expect(busy.stream.destroyed).toBe(true);
  busy.release();
});

test("a half-closed idle socket is discarded instead of being borrowed", async () => {
  const f = fixture();
  const ended = await f.pool.acquire(f.signal);
  ended.release();
  ended.stream.end();
  const next = await f.pool.acquire(f.signal);
  expect(next).not.toBe(ended);
  expect(ended.stream.destroyed).toBe(true);
  next.discard();
});

test.each([undefined, 120_000])(
  "HTTP reuse restores the original transfer timeout (%s) after idle socket management",
  async (timeout) => {
    const stream = new Socket();
    if (timeout !== undefined) stream.setTimeout(timeout);
    const pool = new HttpUpstreamPool(() => Promise.resolve({ stream, path: "local" }));
    pools.push(pool);
    const lease = await pool.acquire(new AbortController().signal);
    lease.agent.keepSocketAlive(stream);
    const request = { reusedSocket: false } as ClientRequest;
    lease.agent.reuseSocket(stream, request);
    expect(request.reusedSocket).toBe(true);
    expect(stream.timeout).toBe(timeout ?? 0);
    lease.discard();
  },
);
