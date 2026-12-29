// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error — portal is plain JS without sibling declarations.
import * as sourcesApi from "./api.js";

const {
  detachSourceMember,
  enableSourceMultiDeviceMode,
  getAdminSources,
  joinSourceMember,
  updateSourceMemberConfig,
} = sourcesApi;

afterEach(() => vi.unstubAllGlobals());

function respond(status: number, body: unknown) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
}

describe("describing pictures again", () => {
  test("asks for every picture, or only for those the model could not describe", async () => {
    const fetchMock = respond(202, { started: true });
    vi.stubGlobal("fetch", fetchMock);
    await sourcesApi.redescribeImages();
    await sourcesApi.redescribeImages({ onlyFailed: true });
    expect(fetchMock.mock.calls.map(([url, init]: any[]) => [url, init.method, init.body])).toEqual([
      ["/admin/image-captions/redescribe", "POST", "{}"],
      ["/admin/image-captions/redescribe?only=failed", "POST", undefined],
    ]);
  });
});

describe("source membership API wrappers", () => {
  test("enables the descriptor's mode on an existing source", async () => {
    const reply = { source: { id: "notes:local", multiDeviceMode: "partitioned" } };
    const fetchMock = respond(200, reply);
    vi.stubGlobal("fetch", fetchMock);

    await expect(enableSourceMultiDeviceMode("notes:local", "partitioned")).resolves.toEqual(reply);
    expect(fetchMock).toHaveBeenCalledWith(
      "/admin/sources/notes%3Alocal",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ multiDeviceMode: "partitioned" }),
      }),
    );
  });

  test("joins a device to a source", async () => {
    const reply = { source: { id: "notes:local" }, members: ["dev-a", "dev-b"] };
    const fetchMock = respond(200, reply);
    vi.stubGlobal("fetch", fetchMock);

    await expect(joinSourceMember("notes:local", "dev-b")).resolves.toEqual(reply);
    expect(fetchMock).toHaveBeenCalledWith(
      "/admin/sources/notes%3Alocal/members",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ deviceId: "dev-b" }) }),
    );
  });

  test("joins atomically with the addressed member overlay", async () => {
    const reply = { source: { id: "notes:local" }, members: ["dev-a", "dev-b"] };
    const fetchMock = respond(200, reply);
    vi.stubGlobal("fetch", fetchMock);
    const memberConfig = { params: { sessionsPath: "/srv/fictional-beta/sessions" } };

    await joinSourceMember("notes:local", "dev-b", memberConfig);

    expect(fetchMock).toHaveBeenCalledWith(
      "/admin/sources/notes%3Alocal/members",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ deviceId: "dev-b", memberConfig }),
      }),
    );
  });

  test("updates only one existing member overlay", async () => {
    const reply = { source: { id: "notes:local" } };
    const fetchMock = respond(200, reply);
    vi.stubGlobal("fetch", fetchMock);
    const configOverride = { params: { sessionsPath: "/srv/fictional-beta/reconfigured" } };

    await updateSourceMemberConfig("notes:local", "dev-b", configOverride);

    expect(fetchMock).toHaveBeenCalledWith(
      "/admin/sources/notes%3Alocal/members/dev-b",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ configOverride }) }),
    );
  });

  test("detaches a device from a source", async () => {
    const reply = { source: { id: "notes:local" }, members: ["dev-a"] };
    const fetchMock = respond(200, reply);
    vi.stubGlobal("fetch", fetchMock);

    await expect(detachSourceMember("notes:local", "dev-b")).resolves.toEqual(reply);
    expect(fetchMock).toHaveBeenCalledWith(
      "/admin/sources/notes%3Alocal/members/dev-b",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  test("lifts the gateway's refusal code and sentence onto the error", async () => {
    vi.stubGlobal(
      "fetch",
      respond(409, {
        error: "device Maya-Laptop is the last host of notes:local",
        code: "LAST_MEMBER",
      }),
    );

    const err = await detachSourceMember("notes:local", "dev-a").catch((e: unknown) => e);
    expect(err).toMatchObject({
      status: 409,
      code: "LAST_MEMBER",
      serverMessage: "device Maya-Laptop is the last host of notes:local",
    });
  });
});

describe("getAdminSources", () => {
  test("passes the gateway's internal-source list through", async () => {
    const reply = {
      items: [],
      pageInfo: { hasMore: false },
      pendingRemovals: [],
      internalSources: [{ id: "omnesis-notes" }],
    };
    vi.stubGlobal("fetch", respond(200, reply));

    await expect(getAdminSources()).resolves.toEqual(reply);
  });

  test("defaults a missing internal-source list to empty", async () => {
    vi.stubGlobal("fetch", respond(200, { items: [] }));

    const result = await getAdminSources();
    expect(result.internalSources).toEqual([]);
    expect(result.pendingRemovals).toEqual([]);
  });
});

describe("resync capability checks", () => {
  const id = "notes:local";
  test.each([
    { items: [{ id }] },
    { sources: [{ id }] },
    { items: [{ id: "notes:other", resyncModes: ["in-place"] }] },
    { items: [{ id, resyncModes: ["from-scratch"] }] },
    { items: [{ id, resyncModes: "in-place" }] },
  ])("a stale in-place choice never posts to an incompatible source %#", async (body) => {
    const fetchMock = respond(200, body);
    vi.stubGlobal("fetch", fetchMock);
    await expect(sourcesApi.resyncSource(id, { mode: "in-place" })).rejects.toThrow("Update the gateway");
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/admin/sources", expect.objectContaining({ method: "GET", cache: "no-store" }));
  });

  test("an old gateway cannot receive a partition resync even when the device still exists", async () => {
    const fetchMock = respond(200, { items: [{ id, multiDeviceMode: "partitioned", members: ["dev-a"] }] });
    vi.stubGlobal("fetch", fetchMock);
    await expect(sourcesApi.resyncSource(id, { mode: "in-place", deviceId: "dev-a" })).rejects.toThrow("Update the gateway");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("a device that has left cannot receive a stale confirmation", async () => {
    const fetchMock = respond(200, { items: [{ id, multiDeviceMode: "partitioned", members: ["dev-b"], resyncModes: ["in-place", "from-scratch"] }] });
    vi.stubGlobal("fetch", fetchMock);
    await expect(sourcesApi.resyncSource(id, { mode: "from-scratch", deviceId: "dev-a" })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("a current gateway receives exactly one scoped in-place request", async () => {
    const fetchMock = respond(200, { items: [{ id, multiDeviceMode: "partitioned", members: ["dev-a"], resyncModes: ["in-place", "from-scratch"] }] });
    vi.stubGlobal("fetch", fetchMock);
    await sourcesApi.resyncSource(id, { mode: "in-place", deviceId: "dev-a" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith("/admin/sources/notes%3Alocal/resync", expect.objectContaining({
      method: "POST", body: JSON.stringify({ deviceId: "dev-a", mode: "in-place" }),
    }));
  });

  test("a limited resync names its content and stays in place", async () => {
    const fetchMock = respond(200, { items: [{ id, resyncModes: ["in-place"], resyncContents: [{ content: "pictures", narrow: true }] }] });
    vi.stubGlobal("fetch", fetchMock);
    await sourcesApi.resyncSource(id, { mode: "in-place", content: "pictures" });
    expect(fetchMock).toHaveBeenLastCalledWith("/admin/sources/notes%3Alocal/resync", expect.objectContaining({
      method: "POST", body: JSON.stringify({ mode: "in-place", content: "pictures" }),
    }));
  });

  test.each([undefined, [], [{ content: "pdfs", narrow: true }]])("a content the source does not list is never sent %#", async (resyncContents) => {
    const fetchMock = respond(200, { items: [{ id, resyncModes: ["in-place"], resyncContents }] });
    vi.stubGlobal("fetch", fetchMock);
    await expect(sourcesApi.resyncSource(id, { mode: "in-place", content: "pictures" })).rejects.toThrow("Update the gateway");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
