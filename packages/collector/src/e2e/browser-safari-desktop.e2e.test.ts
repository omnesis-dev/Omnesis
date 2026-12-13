// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { describe, test, expect, beforeAll, afterAll } from "vitest";
import {
  createSafariBackground,
  isAllowedNativeRequest,
  SAFARI_GATEWAY_ORIGIN,
  SAFARI_PROFILE_LABEL,
  type NativeMessage,
  type SafariBackground,
  type SafariMessageSender,
  type SafariPopupAck,
  type SafariStorageArea,
} from "@omnesis/extension/safari";
import { gatewayLogTail } from "./gateway-request.js";
import { untilPageVisits } from "./page-visits.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import type { FetchLike } from "@omnesis/extension";

/**
 * Safari capture on a Mac, end to end against a spawned gateway.
 *
 * The desktop app's extension holds no address and no credential either. Its native handler passes
 * each message to the app's background service, which sends it with a capture-only credential
 * the app made for its own device: a `cli` device named after the Mac, not a phone. This suite
 * runs the real Safari background under Node and stands in for that service with its duties —
 * report the credential it holds, refuse anything outside the request contract, answer
 * `network` while the library cannot be reached — so what is proved is what the gateway sees
 * from a Mac:
 *
 *   (1) the app's own device mints the `write:web` credential for itself, the request the app
 *       makes, and the credential can neither read nor administer;
 *   (2) a page read in Safari lands as a `web` document and a `page_visits` row labelled with
 *       the Mac's device and "Safari";
 *   (3) that push registered `web` to the Mac's device as a push-based source whose resync is
 *       refused, as it is for an iPhone;
 *   (4) a page read while the library cannot be reached waits in Safari and arrives later;
 *   (5) a pause and an exclusion made from the Safari popup are the gateway's own settings;
 *   (6) revoking the Mac's device leaves Safari's credential refused for every write.
 *
 * All pages are invented (example.org hosts, fictional text).
 */

let gatewayLogPath: string | undefined;

const nodeFetch: FetchLike = async (url, init) => {
  const res = await fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.method === "GET" ? undefined : init.body,
  });
  if (res.status >= 500) {
    process.stderr.write(
      `${init.method} ${url} → ${res.status}${gatewayLogTail(gatewayLogPath)}\n`,
    );
  }
  return {
    status: res.status,
    headers: { get: (name: string) => res.headers.get(name) },
    text: () => res.text(),
  };
};

class MemoryStorage implements SafariStorageArea {
  readonly data = new Map<string, unknown>();
  get(keys: string | string[] | null): Promise<Record<string, unknown>> {
    const wanted = keys === null ? [...this.data.keys()] : Array.isArray(keys) ? keys : [keys];
    const out: Record<string, unknown> = {};
    for (const key of wanted) if (this.data.has(key)) out[key] = this.data.get(key);
    return Promise.resolve(out);
  }
  set(items: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(items)) this.data.set(key, value);
    return Promise.resolve();
  }
  remove(keys: string | string[]): Promise<void> {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.data.delete(key);
    return Promise.resolve();
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const RUNTIME_ID = "mac-safari-extension-e2e";
const page: SafariMessageSender = { id: RUNTIME_ID, tab: { id: 1, incognito: false } };
const POPUP_URL = "safari-web-extension://mac-e2e/popup.html";
const popup: SafariMessageSender = { id: RUNTIME_ID, url: POPUP_URL };

describe("Safari capture through the Mac app's background service (spawned gateway)", () => {
  let harness: SyntheticE2EHarness;
  let gatewayUrl: string;
  /** Whether the service can reach the library just now. */
  let reachable = true;
  let mac: { id: string; token: string };
  let safariToken: string;
  let clock = Date.now();
  let storage: MemoryStorage;
  let background: SafariBackground;
  const refusedByService: string[] = [];

  /** What the background service does with one message the extension handler passed on. */
  const sendNative = async (message: NativeMessage): Promise<unknown> => {
    if (message.type === "status") {
      return { paired: true, deviceId: mac.id, gatewayHost: new URL(gatewayUrl).hostname };
    }
    if (message.type === "access") return { ok: true };
    if (message.deviceId !== mac.id) return { ok: false, reason: "unpaired" };
    if (!isAllowedNativeRequest(message.method, message.path)) {
      refusedByService.push(`${message.method} ${message.path}`);
      return { ok: false, reason: "refused" };
    }
    if (!reachable) return { ok: false, reason: "network" };
    const res = await nodeFetch(`${gatewayUrl}${message.path}`, {
      method: message.method,
      headers: { "content-type": "application/json", authorization: `Bearer ${safariToken}` },
      body: message.body ?? "",
    });
    const retryAfter = res.headers.get("retry-after");
    return {
      ok: true,
      status: res.status,
      body: await res.text(),
      ...(retryAfter ? { retryAfter } : {}),
    };
  };

  function ask<T>(message: unknown, sender: SafariMessageSender): Promise<T> {
    return new Promise((resolve, reject) => {
      const handled = background.handleMessage(message, sender, (response) =>
        resolve(response as T),
      );
      if (!handled) reject(new Error(`the background ignored ${JSON.stringify(message)}`));
    });
  }

  async function read(url: string, title: string, text: string): Promise<{ accepted: boolean }> {
    const ack = await ask<{ ok: boolean; accepted?: boolean }>(
      {
        type: "capture",
        emission: {
          kind: "visit",
          normalizedUrl: url,
          title,
          text,
          contentHash: await sha256(text),
          visitedAt: new Date(clock).toISOString(),
          dwellMs: 8200,
          contentChanged: true,
        },
        handoffKey: `omnesis.capture.pending.v1.mac-e2e.visit.${await sha256(url)}`,
        pairingId: await sha256(`${SAFARI_GATEWAY_ORIGIN}\0${mac.id}`),
      },
      page,
    );
    expect(ack.ok, "the background took the hand-off").toBe(true);
    return { accepted: ack.accepted === true };
  }

  async function webDocCount(): Promise<number> {
    return ((await harness.gatewayJson("/documents/count/web")) as { count: number }).count;
  }

  async function untilWebDocCount(expected: number): Promise<void> {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const count = await webDocCount();
      if (count === expected) return;
      if (Date.now() > deadline) throw new Error(`web holds ${count} documents, not ${expected}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({ gatewayMode: "stable" });
    await harness.start();
    gatewayUrl = harness.gatewayUrl;
    gatewayLogPath = harness.getGatewayLogPath();
    // The device the Mac app makes for itself on a library: a cli device with the owner's scopes.
    mac = await (async () => {
      const created = await harness.gatewayJson<{ device: { id: string }; token: string }>(
        "/admin/devices",
        {
          method: "POST",
          body: JSON.stringify({
            name: "Omnesis on fictional-mac",
            kind: "cli",
            scopes: ["admin", "read", "write:*"],
          }),
        },
      );
      return { id: created.device.id, token: created.token };
    })();
    storage = new MemoryStorage();
    background = createSafariBackground({
      storage,
      sendNative,
      runtimeId: RUNTIME_ID,
      popupUrl: POPUP_URL,
      now: () => clock,
    });
  }, 180000);

  afterAll(async () => {
    await harness.destroy();
  }, 15000);

  test("(1) the app's own device mints a web-only credential for itself", async () => {
    const res = await fetch(`${gatewayUrl}/admin/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${mac.token}` },
      body: JSON.stringify({ deviceId: mac.id, scopes: ["write:web"], name: "safari" }),
    });
    expect(res.status).toBe(200);
    const minted = (await res.json()) as { token: string; deviceId: string; scopes: string[] };
    expect(minted).toMatchObject({ deviceId: mac.id, scopes: ["write:web"] });
    safariToken = minted.token;

    const withSafari = { authorization: `Bearer ${safariToken}` };
    expect((await fetch(`${gatewayUrl}/documents/count/web`, { headers: withSafari })).status).toBe(
      403,
    );
    expect((await fetch(`${gatewayUrl}/admin/sources`, { headers: withSafari })).status).toBe(403);
  });

  test("(2) a page read in Safari on the Mac lands labelled with the Mac's device", async () => {
    await background.start();
    const before = await webDocCount();
    const url = "https://recipes.example.org/winter-soup";
    expect(await read(url, "Winter soup", "Roast the squash before the stock goes in.")).toEqual({
      accepted: true,
    });
    await untilWebDocCount(before + 1);

    const found = (await harness.gatewayJson(
      `/documents/search?q=${encodeURIComponent("roast the squash")}&limit=50`,
    )) as { results?: Array<{ id: string; source_id: string }> };
    const doc = found.results?.find((d) => d.source_id === "web");
    expect(doc, "the page is found as a web document").toBeDefined();
    const stored = (await harness.gatewayJson(`/documents/${doc!.id}`)) as { metadata: string };
    expect(JSON.parse(stored.metadata)).toMatchObject({
      sourceUrl: url,
      extra: { browserDeviceId: mac.id, browserProfileLabel: SAFARI_PROFILE_LABEL },
    });
    const visits = await untilPageVisits(
      harness,
      `SELECT browser_device_id, browser_profile_label FROM page_visits WHERE url = '${url}'`,
      (rows) => rows.length > 0,
      { timeoutMs: 20_000, intervalMs: 100 },
    );
    expect(visits).toEqual([[mac.id, SAFARI_PROFILE_LABEL]]);
    expect(refusedByService).toEqual([]);
  });

  test("(3) web is registered to the Mac's device as push-based and cannot be resynced", async () => {
    const listed = (await harness.gatewayJson("/admin/sources")) as {
      items: Array<{ id: string; deviceId: string; pushBased: boolean; resyncModes: string[] }>;
    };
    expect(listed.items.find((source) => source.id === "web")).toMatchObject({
      deviceId: mac.id,
      pushBased: true,
      resyncModes: [],
    });
    const res = await fetch(`${gatewayUrl}/admin/sources/web/resync`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${mac.token}` },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code?: string }).code).toBe("RESYNC_PUSH_ONLY");
  });

  test("(4) a page read while the library is away waits in Safari and arrives later", async () => {
    const before = await webDocCount();
    reachable = false;
    const url = "https://recipes.example.org/flatbread";
    expect(await read(url, "Flatbread", "Rest the dough for an hour before rolling.")).toEqual({
      accepted: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(String(storage.data.get("omnesis.push.queue.v1"))).toContain("flatbread");
    expect(await webDocCount()).toBe(before);

    reachable = true;
    // A later wake, after the retry delay, sends what waited from the same queue: the page,
    // then its visit.
    const deadline = Date.now() + 20_000;
    while (String(storage.data.get("omnesis.push.queue.v1") ?? "[]").includes("flatbread")) {
      if (Date.now() > deadline) throw new Error("the waiting page was never sent");
      clock += 60 * 60 * 1000;
      await background.start();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await untilWebDocCount(before + 1);
    await untilPageVisits(
      harness,
      "SELECT url FROM page_visits WHERE url = 'https://recipes.example.org/flatbread'",
      (rows) => rows.length > 0,
      { timeoutMs: 20_000, intervalMs: 100 },
    );
  });

  test("(5) a pause and an exclusion from the Safari popup are the gateway's settings", async () => {
    expect(
      await ask<SafariPopupAck>({ type: "safari-exclude", domain: "forum.example.net" }, popup),
    ).toMatchObject({ ok: true, status: { excludedDomains: ["forum.example.net"] } });
    expect(
      ((await harness.gatewayJson("/web-capture-policy")) as { excludedDomains: string[] })
        .excludedDomains,
    ).toEqual(["forum.example.net"]);
    expect(
      await read("https://forum.example.net/thread/9", "Thread", "Never leaves this Mac."),
    ).toEqual({ accepted: false });

    expect(
      await ask<SafariPopupAck>({ type: "safari-set-pause", until: null }, popup),
    ).toMatchObject({ ok: true, status: { paused: true } });
    expect(
      ((await harness.gatewayJson("/web-capture-policy")) as { pause: unknown }).pause,
    ).toEqual({ until: null });
    expect(await ask<SafariPopupAck>({ type: "safari-resume" }, popup)).toMatchObject({
      ok: true,
      status: { paused: false },
    });
    await ask<SafariPopupAck>({ type: "safari-include", domain: "forum.example.net" }, popup);
  });

  test("(6) once the Mac's device is revoked, its Safari credential writes nothing", async () => {
    const before = await webDocCount();
    await harness.gatewayJson(`/admin/devices/${mac.id}`, { method: "DELETE" });
    const res = await nodeFetch(`${gatewayUrl}/documents`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${safariToken}` },
      body: JSON.stringify({ documents: [] }),
    });
    expect(res.status).toBe(401);
    expect(await webDocCount()).toBe(before);
  });
});
