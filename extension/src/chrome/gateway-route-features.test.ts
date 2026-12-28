// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { FindService } from "./find-service.js";
import { GatewayRoute } from "./gateway-route.js";
import { NotesEditService } from "./notes-edit-service.js";
import { NotesService } from "./notes-service.js";
import type { ExtensionConfig } from "./storage.js";

const PAIRED = "https://gateway.tailnet.example.com";
const RELAY = "https://g-example.relay.example.com";
const PAGE = { url: "https://example.org/guide", title: "Fictional guide", selection: "" };
const CONFIG: ExtensionConfig = {
  gatewayUrl: PAIRED,
  deviceId: "11111111-1111-4111-8111-111111111111",
  token: "web-token",
  scopes: ["write:web"],
  pairedAt: 1,
};
const FEATURE = { min: 1, max: 1 };

/** One gateway on two names; the paired one can be gone, or go while it answers a note. */
async function gateway() {
  const network = { paired: "up" as "up" | "down" | "going" };
  const notes = new Map<string, unknown>();
  const received: string[] = [];
  const saves: string[] = [];
  let entry = {
    id: "22222222-2222-4222-8222-222222222222",
    documentId: "day-document",
    text: "Invented note",
    revision: "1".repeat(64),
    capturedAt: "2030-01-01T12:00:00Z",
    updatedAt: "2030-01-01T12:00:00Z",
    page: { url: PAGE.url },
    editable: true,
  };
  const answer = (path: string, init: RequestInit): Response => {
    if (path === "/health") {
      return Response.json({
        status: "ok",
        version: "9.8.7",
        experimental: true,
        capabilities: {
          browserFeatures: FEATURE,
          browserFind: FEATURE,
          browserFindMode: FEATURE,
          browserNotes: FEATURE,
          browserNotesEdit: FEATURE,
        },
      });
    }
    if (path.endsWith("/enable")) {
      const [token, scope] = path.includes("find")
        ? ["read-token", "read"]
        : path.includes("edit")
          ? ["edit-token", "notes:update"]
          : ["note-token", "notes:create"];
      return Response.json({
        status: "approved",
        credential: {
          deviceId: CONFIG.deviceId,
          token,
          tokenId: "33333333-3333-4333-8333-333333333333",
          scopes: [scope],
        },
      });
    }
    if (path === "/browser/find") {
      return Response.json({
        enabled: true,
        canonicalizers: [],
        sourceLabels: {},
        sourceAttributions: {},
      });
    }
    if (path.startsWith("/browser/find/search")) {
      const events = [
        {
          type: "find.decision",
          payload: { mode: "direct", status: "not_configured", reason: "" },
        },
        { type: "find.results", payload: { results: [], complete: true, hasMore: false } },
        { type: "find.complete", payload: { mode: "direct" } },
      ];
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      });
    }
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as typeof entry) : null;
    if (init.method === "PATCH") {
      saves.push(body!.text);
      entry = { ...entry, text: body!.text, revision: "2".repeat(64) };
      return Response.json(entry);
    }
    if (path === "/browser/notes" && body) {
      received.push(body.id);
      notes.set(body.id, body);
      return Response.json(
        { id: body.id, deviceId: CONFIG.deviceId, surface: "chrome-extension" },
        { status: 201 },
      );
    }
    return Response.json({ enabled: true, notes: [entry] });
  };
  const reached: string[] = [];
  let stored: unknown;
  const route = new GatewayRoute({
    pairing: () => Promise.resolve(CONFIG),
    read: () => Promise.resolve(stored),
    write: (record) => Promise.resolve(void (stored = record)),
    permitted: () => Promise.resolve(true),
    proves: () => Promise.resolve(true),
    fetch: ((input: string, init: RequestInit = {}) => {
      const { origin, pathname } = new URL(input);
      const paired = origin === PAIRED ? network.paired : "up";
      if (paired === "down") return Promise.reject(new TypeError("Failed to fetch"));
      const response = answer(pathname, init);
      if (paired === "going" && init.method === "POST") {
        network.paired = "down";
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      if (pathname !== "/health") reached.push(`${origin}${pathname}`);
      return Promise.resolve(response);
    }) as typeof fetch,
  });
  await route.learn(CONFIG, {
    gatewayAddresses: [{ origin: RELAY, via: "relay" }],
  } as Parameters<GatewayRoute["learn"]>[1]);
  const storage = () => {
    let value: unknown;
    return {
      config: () => Promise.resolve(CONFIG),
      read: () => Promise.resolve(structuredClone(value)),
      write: (next: unknown) => Promise.resolve(void (value = structuredClone(next))),
      fetch: route.fetch,
    };
  };
  return { network, notes, received, saves, reached, storage };
}

describe("when the paired address goes away", () => {
  it("Find searches through the other one with the credential it had", async () => {
    const { network, reached, storage } = await gateway();
    const service = new FindService(storage());
    await service.search("fictional guide");
    network.paired = "down";
    reached.length = 0;
    await service.search("fictional almanac");
    expect(reached.some((url) => url.startsWith(`${RELAY}/browser/find/search`))).toBe(true);
    expect(reached.some((url) => url.endsWith("/enable"))).toBe(false);
  });

  it("a note whose answer was lost is saved once and leaves the queue", async () => {
    const { network, notes, received, storage } = await gateway();
    const service = new NotesService(storage());
    await service.drain();
    await service.begin(PAGE);
    const { draft } = await service.status(false);
    await service.update(draft!.id, "Invented thought");
    network.paired = "going";
    await service.submit(draft!.id);
    const after = await service.drain();
    expect(after).toMatchObject({ enabled: true, pending: 0, lastSavedId: draft!.id });
    expect(network.paired).toBe("down");
    expect(received).toEqual([draft!.id, draft!.id]);
    expect([...notes.keys()]).toEqual([draft!.id]);
  });

  it("a note edit is saved once", async () => {
    const { network, saves, storage } = await gateway();
    const service = new NotesEditService({
      ...storage(),
      readToken: () => Promise.resolve("read-token"),
      ensureRead: () => Promise.resolve(),
    });
    await service.list(PAGE.url);
    await service.select("22222222-2222-4222-8222-222222222222", PAGE.url);
    network.paired = "down";
    await service.update("Edited note");
    await service.save();
    expect(saves).toEqual(["Edited note"]);
  });
});
