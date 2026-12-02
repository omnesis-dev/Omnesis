// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createConnection, createServer, type AddressInfo } from "node:net";
import { describe, expect, test, vi } from "vitest";

import { defaultPublicFetchDependencies } from "./access/public-json-fetch.js";
import { pinnedLookup } from "./pinned-lookup.js";
import { processLevelFailures, UNROUTABLE_TARGETS } from "./unroutable-test-utils.js";

const resolved = { address: "203.0.113.7", family: 4 } as const;

function requestError(
  send: typeof httpRequest,
  url: string,
  lookup: ReturnType<typeof pinnedLookup>,
) {
  return new Promise<Error>((resolve, reject) => {
    const req = send(url, { agent: false, lookup, signal: AbortSignal.timeout(2_000) }, () =>
      reject(new Error("unexpected response")),
    );
    req.on("error", resolve);
    req.end();
  });
}

describe("pinnedLookup", () => {
  test.each([true, false])(
    "connects to the pinned address with autoSelectFamily=%s",
    async (autoSelectFamily) => {
      const server = createServer((socket) => socket.end());
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const socket = createConnection({
        host: "client.example.com",
        port: (server.address() as AddressInfo).port,
        autoSelectFamily,
        lookup: pinnedLookup({ address: "127.0.0.1", family: 4 }),
      });
      try {
        await once(socket, "connect");
        expect(socket.remoteAddress).toBe("127.0.0.1");
      } finally {
        socket.destroy();
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
    },
  );

  test("answers the happy-eyeballs form with an address array", async () => {
    // Node's autoSelectFamily connect path calls a custom lookup with
    // `all: true` and reads an array back. Answering positionally there makes
    // it read `undefined` as the address and throw ERR_INVALID_IP_ADDRESS.
    const callback = vi.fn();
    pinnedLookup(resolved)("client.example.com", { all: true }, callback);
    await new Promise(process.nextTick);
    expect(callback).toHaveBeenCalledWith(null, [{ address: "203.0.113.7", family: 4 }]);
  });

  test("answers the single-address form positionally", async () => {
    const callback = vi.fn();
    pinnedLookup(resolved)("client.example.com", { all: false }, callback);
    await new Promise(process.nextTick);
    expect(callback).toHaveBeenCalledWith(null, "203.0.113.7", 4);
  });

  test("pins every answer to the pre-validated address, ignoring the hostname", async () => {
    const callback = vi.fn();
    pinnedLookup(resolved)("attacker.example.net", { all: true }, callback);
    await new Promise(process.nextTick);
    expect(callback).toHaveBeenCalledWith(null, [{ address: "203.0.113.7", family: 4 }]);
  });

  test("never answers synchronously, as dns.lookup does not", () => {
    const callback = vi.fn();
    pinnedLookup(resolved)("client.example.com", { all: true }, callback);
    pinnedLookup(resolved)("client.example.com", { all: false }, callback);
    expect(callback).not.toHaveBeenCalled();
  });

  describe.each(UNROUTABLE_TARGETS)("an unroutable pinned address $address", (target) => {
    test.each([
      ["https", httpsRequest],
      ["http", httpRequest],
    ] as const)("fails the %s request, not the process", async (scheme, send) => {
      let error: Error | undefined;
      const failures = await processLevelFailures(async () => {
        error = await requestError(
          send as typeof httpRequest,
          `${scheme}://unroutable.example/`,
          pinnedLookup(target),
        );
      });
      expect(error).toBeInstanceOf(Error);
      expect(failures).toEqual([]);
    });

    test("rejects the public JSON fetch, not the process", async () => {
      let outcome: PromiseSettledResult<unknown> | undefined;
      const failures = await processLevelFailures(async () => {
        [outcome] = await Promise.allSettled([
          defaultPublicFetchDependencies.fetch(
            new URL("https://unroutable.example/client.json"),
            target,
            1_024,
          ),
        ]);
      });
      expect(outcome?.status).toBe("rejected");
      expect(failures).toEqual([]);
    });
  });
});
