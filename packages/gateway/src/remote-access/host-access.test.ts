// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { HostAccess, marksFunnelRequests, TAILSCALE_TOO_OLD } from "./host-access.js";
import { RemoteAccessSettingsStore } from "./settings.js";
import type { HostTailscale, PublishOutcome, UnpublishOutcome } from "./host-tailscale.js";

const URL_ = "https://studio.example-net.ts.net";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "host-access-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function access(over: Partial<Extract<HostTailscale, { state: "available" }>> = {}) {
  const found: HostTailscale = {
    state: "available",
    dnsName: "studio.example-net.ts.net",
    version: "1.104.6",
    port: 443,
    url: URL_,
    servesGateway: true,
    publicGateway: true,
    publicUrls: [URL_],
    taken: [],
    ...over,
  };
  const host = {
    status: vi.fn(async (): Promise<HostTailscale> => found),
    publish: vi.fn(async (): Promise<PublishOutcome> => ({ ok: true, url: URL_ })),
    unpublish: vi.fn(async (): Promise<UnpublishOutcome> => ({ ok: true })),
  };
  const settings = new RemoteAccessSettingsStore(dir);
  return { host, settings, access: new HostAccess(host, settings) };
}

describe("HostAccess", () => {
  test("a computer without Tailscale is reported as it was found", async () => {
    const { access: hostAccess, host } = access();
    host.status.mockResolvedValue({ state: "missing", reason: "not installed" });
    expect(await hostAccess.status()).toEqual({ state: "missing", reason: "not installed" });
  });

  test("Funnel puts on the Internet only what the owner left there", async () => {
    const { access: hostAccess, settings } = access();
    expect(await hostAccess.status()).toMatchObject({
      funnel: true,
      publicGateway: true,
      publicMcp: true,
    });
    settings.update({ hostApi: "private", mcp: { host: "private" } });
    expect(await hostAccess.status()).toMatchObject({
      funnel: true,
      publicGateway: false,
      publicMcp: false,
    });
  });

  test("where MCP answers follows the owner's choice, and Funnel", () => {
    const { access: hostAccess, settings } = access();
    expect([hostAccess.mcpReach(true), hostAccess.mcpReach(false)]).toEqual(["public", "private"]);
    settings.update({ mcp: { host: "private" } });
    expect(hostAccess.mcpReach(true)).toBe("private");
    settings.update({ mcp: { host: false } });
    expect(hostAccess.mcpReach(true)).toBe("off");
  });

  test("serving privately keeps the choice and leaves Funnel off", async () => {
    const { access: hostAccess, host, settings } = access();
    expect(await hostAccess.publish(false)).toEqual({ ok: true, url: URL_ });
    expect(host.publish).toHaveBeenCalledWith(false);
    expect(host.status).not.toHaveBeenCalled();
    expect(settings.get().hostApi).toBe("private");
  });

  test("pages kept private while MCP is public need a Tailscale that marks Funnel requests", async () => {
    const old = access({ version: "1.98.0" });
    old.settings.update({ mcp: { host: "public" } });
    expect(await old.access.publish(false)).toEqual({ ok: false, reason: TAILSCALE_TOO_OLD });
    expect(old.host.publish).not.toHaveBeenCalled();
    expect(old.settings.get().hostApi).toBeUndefined();

    const current = access();
    expect(await current.access.publish(false)).toMatchObject({ ok: true });
    expect(current.host.publish).toHaveBeenCalledWith(true);
  });

  test("a refusal to publish is passed on, and the choice is kept", async () => {
    const { access: hostAccess, host, settings } = access();
    const refusal = { ok: false as const, reason: "not allowed", command: "tailscale funnel" };
    host.publish.mockResolvedValue(refusal);
    expect(await hostAccess.publish(true)).toEqual(refusal);
    expect(settings.get().hostApi).toBe("public");
  });

  test("no longer serving keeps the owner's choices for next time", async () => {
    const { access: hostAccess, host, settings } = access();
    settings.update({ hostApi: "public", mcp: { host: "private" } });
    expect(await hostAccess.unpublish()).toEqual({ ok: true });
    expect(host.unpublish).toHaveBeenCalledOnce();
    expect(settings.get()).toMatchObject({ hostApi: "public", mcp: { host: "private" } });
  });

  test("a version that says nothing does not mark Funnel requests", () => {
    expect(
      ["1.104.0", "1.105.1", "2.0.0", "1.103.9", "0.200.0", "1", "nightly", "", null].map(
        marksFunnelRequests,
      ),
    ).toEqual([true, true, true, false, false, false, false, false, false]);
  });
});
