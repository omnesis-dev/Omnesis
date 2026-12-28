// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_EXPIRY_ALARM } from "./alarm-names.js";
import { PAIRING_KEY } from "./pairing-record.js";
import { TEST_PAIRING } from "./page-test-fakes.js";
import { installSignInBackground } from "./sign-in-background.js";
import { SIGN_IN_STATE_KEY, type PortalMessage } from "./sign-in-messages.js";

const PORTAL = `${TEST_PAIRING.gatewayUrl}/portal/sources`;
const PORTAL_TAB = 3;
const PROVIDER_TAB = 9;
const MINUTE = 60_000;

const authorization = (state: string, port = 4100): string =>
  `https://accounts.example.com/authorize?state=${state}&redirect_uri=${encodeURIComponent(
    `http://localhost:${port}/callback`,
  )}`;
const redirect = (state: string, port = 4100): string =>
  `http://localhost:${port}/callback?code=invented-code&state=${state}`;

type FailedPage = { tabId: number; frameId: number; url: string; error: string };

function fakeChrome({ session = true, paired = true } = {}) {
  const local: Record<string, unknown> = paired
    ? { [PAIRING_KEY]: JSON.stringify(TEST_PAIRING) }
    : {};
  const held: Record<string, unknown> = {};
  let failed: (page: FailedPage) => void = () => undefined;
  let registered: chrome.scripting.RegisteredContentScript[] = [];
  const tabs = new Map<number, string>([[PROVIDER_TAB, "https://accounts.example.com/"]]);
  const api = {
    runtime: { id: "extension-id", getURL: (path: string) => `chrome-extension://id/${path}` },
    storage: {
      local: { get: (key: string) => Promise.resolve({ [key]: local[key] }) },
      ...(session
        ? {
            session: {
              get: (key: string) => Promise.resolve({ [key]: structuredClone(held[key]) }),
              set: (items: Record<string, unknown>) =>
                Promise.resolve(void Object.assign(held, structuredClone(items))),
              remove: (key: string) => Promise.resolve(void delete held[key]),
            },
          }
        : {}),
    },
    alarms: { create: vi.fn(), clear: vi.fn(() => Promise.resolve(true)) },
    permissions: { contains: vi.fn(() => Promise.resolve(true)) },
    scripting: {
      getRegisteredContentScripts: () => Promise.resolve(registered),
      registerContentScripts: vi.fn((scripts: typeof registered) => {
        registered = scripts;
        return Promise.resolve();
      }),
      updateContentScripts: vi.fn((scripts: typeof registered) => {
        registered = scripts;
        return Promise.resolve();
      }),
      unregisterContentScripts: vi.fn(() => {
        registered = [];
        return Promise.resolve();
      }),
      executeScript: vi.fn(() => Promise.resolve([])),
    },
    tabs: {
      query: vi.fn(() => Promise.resolve([{ id: PORTAL_TAB }])),
      sendMessage: vi.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve(true)),
      get: (id: number) => Promise.resolve({ id, url: tabs.get(id) }),
      update: vi.fn((id: number, { url }: { url: string }) => {
        tabs.set(id, url);
        return Promise.resolve();
      }),
    },
    webNavigation: {
      onErrorOccurred: {
        addListener: vi.fn((listener: typeof failed) => void (failed = listener)),
      },
    },
  };
  vi.stubGlobal("chrome", api);
  return {
    api,
    local,
    held,
    tabs,
    state: () => (held[SIGN_IN_STATE_KEY] ?? []) as Record<string, unknown>[],
    fail: (page: Partial<FailedPage> & { url: string }) => {
      const whole = {
        tabId: PROVIDER_TAB,
        frameId: 0,
        error: "net::ERR_CONNECTION_REFUSED",
        ...page,
      };
      tabs.set(whole.tabId, whole.url);
      failed(whole);
    },
  };
}

/** The gateway lists only the address the browser paired with, unless a case says otherwise. */
const install = (origins: string[] = [TEST_PAIRING.gatewayUrl]) =>
  installSignInBackground(() => Promise.resolve(origins));

type Background = ReturnType<typeof installSignInBackground>;

function say(
  background: Background,
  message: PortalMessage,
  { tab = PORTAL_TAB, url = PORTAL, id = "extension-id" } = {},
): Promise<unknown> {
  return new Promise((resolve) => {
    const taken = background.message(
      { type: "portal-sign-in", message },
      { id, url, tab: { id: tab } } as chrome.runtime.MessageSender,
      resolve,
    );
    if (!taken) resolve("not taken");
  });
}

/** Everything asked of the worker so far is done once a later question is answered. */
const settle = (background: Background): Promise<void> => background.sync();

beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 0, 15, 10) }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("who is answered", () => {
  it("answers the paired gateway's portal", async () => {
    fakeChrome();
    const background = install();
    await expect(say(background, { type: "hello", id: "a" })).resolves.toBe(true);
  });

  it.each([
    "https://gateway.example.com.example.org/portal/",
    "https://gateway.example.com:8443/portal/",
    "http://gateway.example.com/portal/",
    "https://gateway.example.com/portals/",
    "https://other.example.com/portal/",
  ])("refuses %s", async (url) => {
    const fake = fakeChrome();
    const background = install();
    await expect(say(background, { type: "hello", id: "a" }, { url })).resolves.toBe(false);
    await expect(
      say(background, { type: "expect", id: "a", url: authorization("s") }, { url }),
    ).resolves.toBe(false);
    expect(fake.state()).toEqual([]);
  });

  it("answers the portal on every address the gateway lists, and on no other", async () => {
    const relay = "https://g-example.relay.example.com";
    const fake = fakeChrome();
    const background = install([TEST_PAIRING.gatewayUrl, relay]);
    await background.sync();
    expect(fake.api.scripting.registerContentScripts).toHaveBeenCalledWith([
      expect.objectContaining({
        matches: [`${relay}/portal/*`, `${TEST_PAIRING.gatewayUrl}/portal/*`],
      }),
    ]);
    const hello = (url: string) => say(background, { type: "hello", id: "a" }, { url });
    await expect(hello(PORTAL)).resolves.toBe(true);
    await expect(hello(`${relay}/portal/sources`)).resolves.toBe(true);
    await expect(hello(`${relay}/other`)).resolves.toBe(false);
    await expect(hello("https://g-other.relay.example.com/portal/")).resolves.toBe(false);
    await expect(hello(`${relay}.example.org/portal/`)).resolves.toBe(false);
  });

  it("refuses everyone while unpaired", async () => {
    fakeChrome({ paired: false });
    await expect(say(install(), { type: "hello", id: "a" })).resolves.toBe(false);
  });

  it("stays silent in a browser with no in-memory storage", async () => {
    fakeChrome({ session: false });
    await expect(say(install(), { type: "hello", id: "a" })).resolves.toBe(false);
  });

  it("does not take a message from another extension", async () => {
    fakeChrome();
    await expect(say(install(), { type: "hello", id: "a" }, { id: "another" })).resolves.toBe(
      "not taken",
    );
  });

  it("refuses a sign-in that does not end on this computer", async () => {
    const fake = fakeChrome();
    const url = "https://accounts.example.com/authorize?state=s&redirect_uri=https://example.com/";
    await expect(say(install(), { type: "expect", id: "a", url })).resolves.toBe(false);
    expect(fake.state()).toEqual([]);
  });
});

describe("a tab that cannot open its page", () => {
  it("hands the address over once, replaces the page and keeps no state value", async () => {
    const fake = fakeChrome();
    const background = install();
    await say(background, { type: "expect", id: "a", url: authorization("secret-state") });
    fake.fail({ url: redirect("secret-state") });
    await settle(background);

    expect(fake.api.tabs.sendMessage).toHaveBeenCalledExactlyOnceWith(
      PORTAL_TAB,
      { type: "sign-in-returned", id: "a", address: redirect("secret-state") },
      { frameId: 0 },
    );
    const [signIn] = fake.state();
    expect(fake.tabs.get(PROVIDER_TAB)).toBe(
      `chrome-extension://id/sign-in.html#${String(signIn!.ticket)}`,
    );
    expect(JSON.stringify(fake.held)).not.toMatch(/secret-state|invented-code/);

    fake.fail({ url: redirect("secret-state") });
    await settle(background);
    expect(fake.api.tabs.sendMessage).toHaveBeenCalledOnce();

    await say(background, { type: "finished", id: "a", outcome: "done" });
    expect(fake.state()[0]).toMatchObject({ outcome: "done" });
  });

  it.each([
    ["another state", { url: redirect("other") }],
    ["another port", { url: redirect("s", 4101) }],
    ["a frame inside a page", { url: redirect("s"), frameId: 4 }],
    ["a navigation that was replaced", { url: redirect("s"), error: "net::ERR_ABORTED" }],
    [
      "a server that answered with an error",
      { url: redirect("s"), error: "net::ERR_HTTP_RESPONSE_CODE_FAILURE" },
    ],
  ])("leaves %s alone", async (_name, page) => {
    const fake = fakeChrome();
    const background = install();
    await say(background, { type: "expect", id: "a", url: authorization("s") });
    fake.fail(page);
    await settle(background);
    expect(fake.api.tabs.sendMessage).not.toHaveBeenCalled();
    expect(fake.api.tabs.update).not.toHaveBeenCalled();
  });

  it("asks Chrome only about pages on this computer", () => {
    const fake = fakeChrome();
    install();
    expect(fake.api.webNavigation.onErrorOccurred.addListener).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      {
        url: ["localhost", "127.0.0.1", "[::1]"].map((hostEquals) => ({
          hostEquals,
          schemes: ["http"],
        })),
      },
    );
  });

  it("keeps the address in the tab when no portal takes it", async () => {
    const fake = fakeChrome();
    const background = install();
    await say(background, { type: "expect", id: "a", url: authorization("s") });
    fake.api.tabs.sendMessage.mockRejectedValueOnce(new Error("no receiver"));
    fake.fail({ url: redirect("s") });
    await settle(background);
    expect(fake.api.tabs.update).not.toHaveBeenCalled();

    fake.api.tabs.sendMessage.mockReturnValueOnce(new Promise(() => undefined));
    fake.fail({ url: redirect("s") });
    await vi.advanceTimersByTimeAsync(5_000);
    await settle(background);
    expect(fake.api.tabs.update).not.toHaveBeenCalled();
    expect(fake.state()[0]).toHaveProperty("plan");
  });

  it("does not replace a tab that has moved on", async () => {
    const fake = fakeChrome();
    const background = install();
    await say(background, { type: "expect", id: "a", url: authorization("s") });
    fake.api.tabs.sendMessage.mockImplementationOnce(() => {
      fake.tabs.set(PROVIDER_TAB, "https://news.example.com/");
      return Promise.resolve(true);
    });
    fake.fail({ url: redirect("s") });
    await settle(background);
    expect(fake.api.tabs.update).not.toHaveBeenCalled();
  });

  it("gives each portal its own sign-in, and drops those of a closed one", async () => {
    const fake = fakeChrome();
    const background = install();
    await say(background, { type: "expect", id: "a", url: authorization("first") });
    await say(background, { type: "expect", id: "a", url: authorization("second") }, { tab: 4 });
    fake.fail({ url: redirect("second") });
    await settle(background);
    expect(fake.api.tabs.sendMessage.mock.calls.map(([tab]) => tab)).toEqual([4]);

    await background.tabClosed(PORTAL_TAB);
    fake.fail({ url: redirect("first") });
    await settle(background);
    expect(fake.api.tabs.sendMessage).toHaveBeenCalledOnce();
  });
});

describe("how long a sign-in is waited for", () => {
  it("forgets it after fifteen minutes, and at the alarm removes it from storage", async () => {
    const fake = fakeChrome();
    const background = install();
    await say(background, { type: "expect", id: "a", url: authorization("s") });
    expect(fake.api.alarms.create).toHaveBeenCalledWith(SIGN_IN_EXPIRY_ALARM, {
      when: Date.now() + 15 * MINUTE,
    });
    vi.setSystemTime(Date.now() + 15 * MINUTE);
    fake.fail({ url: redirect("s") });
    await settle(background);
    expect(fake.api.tabs.sendMessage).not.toHaveBeenCalled();
    background.alarm(SIGN_IN_EXPIRY_ALARM);
    await settle(background);
    expect(fake.held).toEqual({});
  });

  it("forgets it when the portal cancels, and all of them when cleared", async () => {
    const fake = fakeChrome();
    const background = install();
    await say(background, { type: "expect", id: "a", url: authorization("s") });
    await say(background, { type: "expect", id: "b", url: authorization("t") });
    await say(background, { type: "cancel", id: "a" });
    expect(fake.state().map(({ id }) => id)).toEqual(["b"]);
    await background.clear();
    expect(fake.held).toEqual({});
  });

  it("holds at most twenty", async () => {
    const fake = fakeChrome();
    const background = install();
    for (let index = 0; index < 25; index += 1) {
      await say(background, { type: "expect", id: `s${index}`, url: authorization(`s${index}`) });
    }
    expect(fake.state()).toHaveLength(20);
    expect(fake.state()[0]).toMatchObject({ id: "s24" });
  });
});

describe("where the portal script runs", () => {
  it("is on the paired gateway's portal only, and reaches a portal already open once", async () => {
    const fake = fakeChrome();
    const background = install();
    await background.sync();
    await background.sync();
    expect(fake.api.scripting.registerContentScripts).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ matches: [`${TEST_PAIRING.gatewayUrl}/portal/*`] }),
    ]);
    expect(fake.api.tabs.query).toHaveBeenCalledExactlyOnceWith({
      url: [`${TEST_PAIRING.gatewayUrl}/portal/*`],
    });
    expect(fake.api.scripting.executeScript).toHaveBeenCalledOnce();
  });

  it("goes away with the pairing or the gateway's permission", async () => {
    const fake = fakeChrome();
    const background = install();
    await background.sync();
    fake.api.permissions.contains.mockResolvedValueOnce(false);
    await background.sync();
    expect(fake.api.scripting.unregisterContentScripts).toHaveBeenCalledTimes(1);
    await background.sync();
    delete fake.local[PAIRING_KEY];
    await background.sync();
    expect(fake.api.scripting.unregisterContentScripts).toHaveBeenCalledTimes(2);
  });
});
