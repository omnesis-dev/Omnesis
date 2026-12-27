// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, it, expect, vi } from "vitest";
import { defaultPublicFetchDependencies } from "../access/public-json-fetch.js";
import { readPublic, Refused } from "./public.js";
import type { RequestOptions } from "node:https";

const request = vi.hoisted(() => vi.fn());
vi.mock("node:https", async (original) => ({
  ...(await original<typeof import("node:https")>()),
  request,
}));

afterEach(() => {
  request.mockReset();
  vi.restoreAllMocks();
});

const page = new URL("https://example.org/story#lines");
const limits = {
  signal: new AbortController().signal,
  limit: (type: string) => (type === "text/plain" ? 8 : 0),
};
function reply(headers: Record<string, string>, chunks: string[], statusCode = 200) {
  vi.spyOn(defaultPublicFetchDependencies, "resolve").mockResolvedValue([
    { address: "8.8.8.8", family: 4 },
  ]);
  request.mockImplementationOnce(
    (_url: URL, _opts: RequestOptions, handle: (res: PassThrough) => void) => {
      const incoming = Object.assign(new PassThrough(), { headers, statusCode });
      return Object.assign(new EventEmitter(), {
        setTimeout: vi.fn(),
        end() {
          handle(incoming);
          for (const chunk of chunks) incoming.write(chunk);
          incoming.end();
        },
      });
    },
  );
}

describe("HTTPS response limits and request pinning", () => {
  it("never reuses agents, ambient authorization, cookies or unpinned DNS", async () => {
    reply({ "content-type": "text/plain; charset=utf-8" }, ["abcd", "efgh"]);
    const result = await readPublic(page, limits);
    expect(result.body.toString()).toBe("abcdefgh");
    const [url, opts] = request.mock.calls[0]!;
    expect(url.href).toBe("https://example.org/story");
    expect(opts).toMatchObject({
      agent: false,
      rejectUnauthorized: true,
      method: "GET",
      signal: limits.signal,
    });
    expect(Object.keys(opts.headers).sort()).toEqual(["Accept-Encoding", "User-Agent"]);
    const addresses = await new Promise((resolve) =>
      opts.lookup(url.hostname, { all: true }, (_error: unknown, records: unknown) =>
        resolve(records),
      ),
    );
    expect(addresses).toEqual([{ address: "8.8.8.8", family: 4 }]);
  });
  it.each([
    [{ "content-type": "text/plain", "content-length": "9" }, []],
    [{ "content-type": "video/mp4" }, []],
    [{ "content-type": "text/plain", "content-encoding": "gzip" }, ["xx"]],
    [{ "content-type": "text/plain" }, ["abc", "def", "ghi"]],
  ] as Array<[Record<string, string>, string[]]>)(
    "refuses untrusted transfer %o",
    async (headers, chunks) => {
      reply(headers, chunks);
      await expect(readPublic(page, limits)).rejects.toThrow();
    },
  );
  it("rejects a next-hop action URL before connecting", async () => {
    reply({ location: "/logout" }, [], 302);
    await expect(readPublic(page, limits)).rejects.toThrow(Refused);
    expect(request).toHaveBeenCalledOnce();
  });
});

it.each([
  "attachment; filename=clip.mp4",
  'inline; filename="preview.NEF"',
  "attachment; filename*=UTF-8''example%20photo%2Edng",
  "attachment; filename=\"sample.tiff\"; filename*=UTF-8''sample.ARW",
])(
  "rejects excluded download names before consuming a mislabeled payload %s",
  async (disposition) => {
    reply({ "content-type": "text/plain", "content-disposition": disposition }, ["sample"]);
    await expect(readPublic(page, limits)).rejects.toThrow(Refused);
  },
);
it.each(["/sample.raw", "/clip.MOV", "/download?filename=video.mp4"])(
  "checks redirected names before the next connection %s",
  async (location) => {
    reply({ location }, [], 302);
    await expect(readPublic(page, limits)).rejects.toThrow(Refused);
    expect(request).toHaveBeenCalledOnce();
  },
);
