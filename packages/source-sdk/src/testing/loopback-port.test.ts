// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { AuthFailure } from "../auth-session.js";
import { probeLoopbackCallbackPort, withLoopbackCallbackPort } from "./loopback-port.js";

const open: Server[] = [];

afterEach(async () => {
  await Promise.all(
    open.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))),
  );
});

/** Bind `port` on `host`, the way a squatter or a provider's listener would. */
function bind(port: number, host: string): Promise<Server> {
  return new Promise((bound, failed) => {
    const server = createServer();
    server.once("error", failed);
    server.listen(port, host, () => {
      open.push(server);
      bound(server);
    });
  });
}

/** A provider's listener, failing the way the OAuth providers report a taken port. */
async function providerBind(port: number): Promise<number> {
  try {
    await bind(port, "0.0.0.0");
    return port;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
    return Promise.reject(
      new AuthFailure("local-conflict", `Port ${port} is already in use, so ...`),
    );
  }
}

describe("probeLoopbackCallbackPort", () => {
  test("hands out a port below every ephemeral range that the widest bind can take", async () => {
    const port = await probeLoopbackCallbackPort();
    expect(port).toBeGreaterThanOrEqual(20_000);
    expect(port).toBeLessThan(32_768);
    await expect(providerBind(port)).resolves.toBe(port);
  });
});

describe("withLoopbackCallbackPort", () => {
  test("a port taken between the probe and the provider's bind is replaced, not failed", async () => {
    const tried: number[] = [];
    const port = await withLoopbackCallbackPort(async (candidate) => {
      tried.push(candidate);
      // Something takes the first port in the gap: the same wildcard bind, so
      // the conflict holds under every platform's address-reuse rules.
      if (tried.length === 1) await bind(candidate, "0.0.0.0");
      return await providerBind(candidate);
    });

    expect(tried).toHaveLength(2);
    expect(port).toBe(tried[1]);
    expect(port).not.toBe(tried[0]);
  });

  test("a failure that is not a lost port is the outcome, tried once", async () => {
    let attempts = 0;
    const failure = await withLoopbackCallbackPort(() => {
      attempts++;
      return Promise.reject(new AuthFailure("denied", "The operator declined."));
    }).catch((err: unknown) => err);

    expect(attempts).toBe(1);
    expect((failure as AuthFailure).code).toBe("denied");
  });

  test("a conflict on some other port is not mistaken for losing this one", async () => {
    let attempts = 0;
    const failure = await withLoopbackCallbackPort(() => {
      attempts++;
      return Promise.reject(
        new AuthFailure("local-conflict", "Port 3001 is already in use, so ..."),
      );
    }).catch((err: unknown) => err);

    expect(attempts).toBe(1);
    expect((failure as AuthFailure).code).toBe("local-conflict");
  });

  test("a port lost on every attempt is reported, not retried forever", async () => {
    let attempts = 0;
    const failure = await withLoopbackCallbackPort((port) => {
      attempts++;
      return Promise.reject(
        new AuthFailure("local-conflict", `Port ${port} is already in use, so ...`),
      );
    }).catch((err: unknown) => err);

    expect(attempts).toBe(5);
    expect((failure as AuthFailure).code).toBe("local-conflict");
  });
});
