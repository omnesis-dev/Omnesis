// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestApp, type FakeLifecycle, type TestApplication } from "../../testing/harness.js";
import {
  collectingState,
  CollectingLibrary,
  computer,
  HERE,
  joinedState,
  kind,
  THERE,
  source,
} from "../../testing/collecting-library.js";
import { refusal } from "../../testing/library-stub.js";
import { pass, stopClock } from "../../testing/timers.js";
import { openCollecting } from "../links.js";
import type { App } from "../../app/app.js";
import type { Icon, MenuItem } from "../../protocol/shapes.js";

vi.mock("node:timers/promises", () => import("../../testing/timers.js"));

const PAIR = "/admin/devices/pair";
const PHONE = "phone-1";

let library: CollectingLibrary;
let app: App;
let ui: TestApplication;
let lifecycle: FakeLifecycle;
let codes: number;

const phone = (more: object = {}) => computer(PHONE, "Maya’s phone", { kind: "ios", ...more });
const relay = (more: object = {}) => ({
  enabled: true,
  account: { linked: true },
  certificate: { state: "valid" },
  tunnel: { state: "online" },
  publicMcp: { ready: true },
  publicOrigin: "https://home.example.com",
  ...more,
});

beforeEach(() => {
  stopClock();
  codes = 0;
  library = new CollectingLibrary();
  library.on("GET", "/admin/cloud-relay", relay());
  library.on("POST", PAIR, () => ({
    pairingCode: `CODE-${++codes}`,
    expiresAt: Date.now() + 60_000,
  }));
  library.on("DELETE", PAIR, {});
  library.on("POST", "/admin/devices/pair-addresses", {
    addresses: [
      { usable: true, reach: "home", gatewayUrl: "https://lan.example.com" },
      { kind: "relay", usable: true, reach: "anywhere", gatewayUrl: "https://home.example.com" },
    ],
  });
  library.on("POST", "/admin/devices/pair-qr", { qrPayload: "invented-payload" });
});

afterEach(async () => {
  await app.close();
  library.restore();
  vi.useRealTimers();
});

async function open(state = collectingState): Promise<void> {
  ({ app, ui, lifecycle } = await openTestApp(state));
  app.show("devices");
  await ui.settle();
}

const rows = () =>
  ui.all().flatMap(({ name }) => (name?.startsWith("device-row-") ? [name.slice(11)] : []));
const menu = (name: string) => (ui.get(name).props.menu as MenuItem[]).map(({ id }) => id);

describe("the list of devices", () => {
  it("puts first what needs its owner, names this computer and hides the app’s own access", async () => {
    library.devices = [
      computer("own", "This application", { kind: "cli" }),
      computer(HERE, "Desk"),
      computer(THERE, "Studio", { online: false, lastSeenAt: Date.now() - 3_600_000 }),
      phone({ needsPairing: true, revokedAt: 5 }),
      computer("old", "Old laptop", { revokedAt: 5 }),
    ];
    await open({
      ...collectingState,
      connection: { ...collectingState.connection!, deviceId: "own" },
    });
    expect(rows()).toEqual(["Maya’s phone", "Desk", "Studio"]);
    expect(ui.get("device-row-Desk").props.subtitle).toBe("This computer");
    expect(ui.get("device-row-Studio").props.subtitle).toContain("last seen");
    expect(menu("device-row-Desk")).toEqual(["rename"]);
    expect(ui.get("device-row-Maya’s phone").props.status).toMatchObject({ kind: "attention" });
    expect(ui.find("device-removed-old")).toBeDefined();
  });

  it("never calls the computer in use offline", async () => {
    library.devices = [computer("own", "Desk", { kind: "cli", online: false, lastSeenAt: 1 })];
    await open({
      ...joinedState,
      collecting: false,
      connection: {
        ...collectingState.connection!,
        collectorDeviceId: undefined,
        deviceId: "own",
      },
    });
    expect(ui.get("device-row-Desk").props).toMatchObject({
      subtitle: "This computer",
      status: { label: "Online" },
    });
  });

  it("answers a device that asks to join, and says why new ones are held, on every pairing page", async () => {
    library.on("GET", "/admin/cloud-relay", relay({ incidentHold: { certificates: ["ab"] } }));
    library.on("GET", "/admin/cloud-pairing/requests", {
      items: [
        {
          requestId: "r1",
          kind: "ios",
          name: "Maya’s phone",
          status: "pending",
          verificationCode: "0417 92",
          expiresAt: Date.now() + 600_000,
          signIn: "passkey",
        },
      ],
    });
    await open();
    expect(ui.text()).toContain("Your devices");
    const drawn = (name: string) => ui.all().filter((node) => node.name === name).length;
    // The pages behind stay drawn, so each one opened adds its own.
    for (const pages of [1, 2, 3]) {
      expect(drawn("security-hold-banner")).toBe(pages);
      expect(drawn("approval-device-r1")).toBe(pages);
      if (pages === 1) await ui.act("devices-connect");
      if (pages === 2) await ui.act("connect-device-ios");
    }
  });

  it("invites the first device", async () => {
    await open();
    expect(ui.text()).not.toContain("Your devices");
    expect(ui.text()).toContain("Use your library everywhere");
    // The computer that keeps the library stays below, where it can be renamed.
    expect(rows()).toEqual(["Desk"]);
    await app.close();
    library.devices.push(phone());
    await open();
    expect(ui.find("devices-none")).toBeUndefined();
    await app.close();
    library.devices = [];
    await open();
    expect(ui.get("devices-none")).toBeDefined();
    await ui.act("devices-connect");
    expect(ui.page.name).toBe("connect-device");
  });

  it("draws a computer as its name says, and this one as the system does", async () => {
    library.devices.push(computer(THERE, "Studio iMac"), computer("travel", "Travel notebook"));
    await open();
    const symbol = (name: string) => (ui.get(`device-row-${name}`).props.icon as Icon).symbol;
    expect(symbol("Studio iMac")).toBe("computer");
    expect(symbol("Travel notebook")).toBe("laptop");
    ui.results.set("readComputer", { portable: false });
    await app.readiness.refreshComputer();
    await ui.settle();
    expect(symbol("Desk")).toBe("computer");
  });

  it("renames a device, and says when the name is taken", async () => {
    library.devices.push(phone());
    library.on("PATCH", `/admin/devices/${PHONE}`, () => {
      throw refusal(409, "DEVICE_NAME_TAKEN");
    });
    await open();
    await ui.act("device-row-Maya’s phone", "menu", "rename");
    await ui.act("device-rename-name", "change", "  ");
    expect(ui.get("device-rename-save").props.disabled).toBe(true);
    await ui.act("device-rename-name", "change", " Desk ");
    await ui.act("device-rename-save");
    expect(ui.get("device-rename-name").props.error).toBe("Another device already has that name.");
    library.on("PATCH", `/admin/devices/${PHONE}`, ({ body }: { body: unknown }) => {
      Object.assign(library.devices[1]!, body);
    });
    await ui.act("device-rename-name", "change", "Pocket");
    await ui.act("device-rename-save");
    expect(ui.find("device-rename")).toBeUndefined();
    expect(rows()).toContain("Pocket");
  });

  it("removes a device after asking, then forgets it for good", async () => {
    library.devices.push(phone());
    library.on("DELETE", `/admin/devices/${PHONE}`, ({ query }: { query: URLSearchParams }) => {
      if (query.get("forget")) library.devices.pop();
      else library.devices[1]!.revokedAt = 9;
    });
    await open();
    await ui.act("device-row-Maya’s phone", "menu", "remove");
    await ui.act("device-remove", "choose", "cancel");
    expect(library.to("DELETE", `/admin/devices/${PHONE}`)).toEqual([]);
    await ui.act("device-row-Maya’s phone", "menu", "remove");
    await ui.act("device-remove", "choose", "confirm");
    expect(rows()).toEqual(["Desk"]);
    await ui.act(`device-removed-${PHONE}`, "menu", "forget");
    await ui.act("device-forget", "choose", "confirm");
    expect(ui.find(`device-removed-${PHONE}`)).toBeUndefined();
  });

  it("says when a device could not be removed", async () => {
    library.devices.push(phone());
    library.on("DELETE", `/admin/devices/${PHONE}`, () => {
      throw refusal(502);
    });
    await open();
    await ui.act("device-row-Maya’s phone", "menu", "remove");
    await ui.act("device-remove", "choose", "confirm");
    expect(ui.find("devices-failure")).toBeDefined();
    expect(rows()).toContain("Maya’s phone");
  });
});

describe("removing a computer that collects", () => {
  const impact = (fingerprint: string) => ({
    fingerprint,
    sources: [{ id: "notes:local", type: "notes", otherDeviceCount: 0 }],
  });
  const asked = () =>
    library.to("DELETE", `/admin/devices/${THERE}`).map(({ query }) => Object.fromEntries(query));

  beforeEach(() => {
    library.devices.push(computer(THERE, "Studio", { needsPairing: true, revokedAt: 5 }));
    library.on("GET", `/admin/devices/${THERE}/forget-impact`, impact("v1"));
    library.on("DELETE", `/admin/devices/${THERE}`, () => void library.devices.pop());
  });

  it("removes it for good and keeps what it collected", async () => {
    await open();
    await ui.act("device-row-Studio", "menu", "remove");
    expect(ui.page.props.title).toBe("Remove Studio");
    expect(ui.text()).toContain("Sources Studio collects");
    await ui.act("device-remove-confirm");
    expect(asked()).toEqual([{ forget: "true", data: "keep", impactFingerprint: "v1" }]);
    expect(ui.page.props.title).toBe("Devices");
    expect(rows()).toEqual(["Desk"]);
  });

  it("deletes what it collected only after asking a second time", async () => {
    await open();
    await ui.act("device-row-Studio", "menu", "remove");
    await ui.act("device-remove-data", "change", "delete");
    await ui.act("device-remove-confirm");
    await ui.act("device-remove-delete", "choose", "cancel");
    expect(asked()).toEqual([]);
    await ui.act("device-remove-confirm");
    await ui.act("device-remove-delete", "choose", "confirm");
    expect(asked()).toMatchObject([{ data: "delete" }]);
  });

  it("shows the sources again when they changed in the meantime", async () => {
    await open();
    await ui.act("device-row-Studio", "menu", "remove");
    library.on("GET", `/admin/devices/${THERE}/forget-impact`, impact("v2"));
    library.on("DELETE", `/admin/devices/${THERE}`, () => {
      throw refusal(409, "DEVICE_FORGET_IMPACT_CHANGED");
    });
    await ui.act("device-remove-confirm");
    expect(ui.get("device-remove-failure").props.title).toContain("changed. Review them");
    await ui.act("device-remove-confirm");
    expect(asked().map(({ impactFingerprint }) => impactFingerprint)).toEqual(["v1", "v2"]);
  });

  it("says when the library could not tell what it collects", async () => {
    library.on("GET", `/admin/devices/${THERE}/forget-impact`, () => {
      throw refusal(502);
    });
    await open();
    await ui.act("device-row-Studio", "menu", "remove");
    expect(ui.find("devices-failure")).toBeDefined();
    expect(asked()).toEqual([]);
  });

  it("only leaves the list when it collects nothing any more", async () => {
    library.on("GET", `/admin/devices/${THERE}/forget-impact`, { fingerprint: "v1", sources: [] });
    await open();
    await ui.act("device-row-Studio", "menu", "remove");
    await ui.act("device-remove", "choose", "confirm");
    expect(asked()).toEqual([{ forget: "true" }]);
  });
});

describe("forgetting a computer that collected", () => {
  const GONE = "/admin/devices/studio";

  beforeEach(() => {
    library.devices.push(computer("studio", "Studio", { revokedAt: 5 }));
    library.on("GET", `${GONE}/forget-impact`, {
      fingerprint: "v1",
      sources: [{ id: "notes:local", type: "notes", otherDeviceCount: 0 }],
    });
    library.on("DELETE", GONE, () => void library.devices.pop());
  });

  it("asks what happens to what it collected", async () => {
    await open();
    await ui.act("device-removed-studio", "menu", "forget");
    expect(ui.page.props.title).toMatch(/^Forget .*Studio$/);
    expect(ui.text()).toContain("Sources Studio collects");
    await ui.act("device-remove-confirm");
    expect(library.to("DELETE", GONE).map(({ query }) => Object.fromEntries(query))).toEqual([
      { forget: "true", data: "keep", impactFingerprint: "v1" },
    ]);
    expect(ui.find("device-removed-studio")).toBeUndefined();
  });
});

describe("connecting a phone", () => {
  const connect = async (kind = "ios"): Promise<void> => {
    await open();
    await ui.act("devices-connect");
    await ui.act(`connect-device-${kind}`);
  };

  it("draws a code for the address that works away from home, and notices the phone", async () => {
    await connect();
    expect(library.to("POST", "/admin/devices/pair-qr")[0]!.body).toEqual({
      pairingCode: "CODE-1",
      gatewayUrl: "https://home.example.com",
    });
    expect((ui.get("phone-pairing-qr").props.modules as string[]).length).toBeGreaterThan(20);
    const numbers = ui.all().flatMap(({ props }) => (props.icon as Icon)?.monogram ?? []);
    expect(numbers).toEqual(["1", "2", "3"]);
    expect(ui.text()).toContain("The code works at home and away, once.");
    await ui.act("phone-pairing-store");
    expect(ui.calls.at(-1)?.params.url).toContain("apps.apple.com");
    library.devices.push(phone());
    await pass(ui, 3_000);
    expect(ui.page.props.title).toBe("Maya’s phone is connected");
    await ui.act("phone-pairing-done");
    expect(ui.page.props.title).toBe("Devices");
    expect(library.to("DELETE", PAIR)).toEqual([]);
  });

  it("shows a browser the address its extension can use, or the library’s own", async () => {
    const issue = (browserCertificate?: object) =>
      library.on("POST", PAIR, () => ({
        pairingCode: `CODE-${++codes}`,
        expiresAt: Date.now() + 60_000,
        browserCertificate,
      }));
    issue({ status: "unknown", gatewayUrl: "https://studio.example-net.ts.net:8443" });
    await connect("browser");
    expect(ui.text()).toContain("https://studio.example-net.ts.net:8443");
    app.nav.back();
    await ui.settle();
    issue({ status: "trusted", gatewayUrl: null });
    await ui.act("connect-device-browser");
    expect(ui.text()).toContain("https://home.example.com");
    expect(ui.text()).not.toContain("ts.net");
  });

  it("replaces a code that ran out and withdraws one nobody used", async () => {
    await connect("android");
    expect(ui.get("pairing-expiry").props.text).toContain("1:00");
    await pass(ui, 61_000);
    expect(library.to("DELETE", PAIR)[0]!.body).toEqual({ pairingCode: "CODE-1" });
    expect(library.to("POST", "/admin/devices/pair-qr")).toHaveLength(2);
    app.nav.back();
    await ui.settle();
    expect(library.to("DELETE", PAIR)[1]!.body).toEqual({ pairingCode: "CODE-2" });
  });

  it("waits while the secure address is being set up, and goes on by itself", async () => {
    library.on("GET", "/admin/cloud-relay", relay({ certificate: { state: "issuing" } }));
    await connect();
    expect(ui.get("phone-pairing-waiting").props.detail).toContain("still setting up");
    library.on("GET", "/admin/cloud-relay", relay());
    await pass(ui, 5_000);
    expect(ui.find("phone-pairing-qr")).toBeDefined();
  });

  it("leads to Setup when the library has no address a phone can use", async () => {
    library.on("GET", "/admin/cloud-relay", relay({ certificate: { state: "failed" } }));
    await connect();
    expect(ui.get("phone-pairing-error").props.text).toBe(
      "Omnesis couldn’t secure the address of this computer. Review remote access in Setup.",
    );
    expect(library.to("POST", PAIR)).toEqual([]);
    await ui.act("phone-pairing-setup");
    expect(app.nav.place).toBe("setup");
  });

  it("asks for the owner’s passkey when the library wants it, and says when it was not given", async () => {
    library.on("POST", PAIR, () => {
      throw refusal(403, "STEP_UP_REQUIRED");
    });
    library.on("POST", "/admin/step-up/page", {
      ceremony: "c1",
      page: "https://library.example.com/confirm",
    });
    await connect();
    await ui.act("passkey-cancel");
    expect(ui.get("phone-pairing-error").props.text).toContain("passkey is needed");
  });

  it("brings a phone back as itself, not as a new one", async () => {
    library.devices.push(phone({ needsPairing: true, revokedAt: 5 }));
    await open();
    expect(ui.get(`device-reconnect-${PHONE}`).props.style).toBe("suggested");
    expect(ui.get("devices-connect").props.style).toBe("suggested");
    await ui.act(`device-reconnect-${PHONE}`);
    expect(library.to("POST", PAIR)[0]!.body).toEqual({ kind: "ios", repairDeviceId: PHONE });
    expect(ui.text()).toContain("choose Reconnect");
    library.devices[1] = phone({ pairedAt: 77 });
    await pass(ui, 3_000);
    expect(ui.page.props.title).toBe("Maya’s phone is connected");
  });
});

describe("connecting something without the app", () => {
  it("gives the command line one command with everything in it", async () => {
    await open();
    await ui.act("devices-connect");
    await ui.act("connect-device-cli");
    expect(ui.text()).toContain("omnesis pair CODE-1 --gateway-url https://home.example.com");
  });

  it("shows a code to type for a computer that has to reconnect", async () => {
    library.devices.push(computer(THERE, "Studio", { needsPairing: true, revokedAt: 5 }));
    await open();
    await ui.act(`device-reconnect-${THERE}`);
    expect(ui.page.props.title).toBe("Reconnect Studio");
    expect(ui.get("pairing-code").props.text).toBe("CODE-1");
    await ui.act("pairing-code", "copy");
    expect(ui.calls).toContainEqual({ method: "copyText", params: { text: "CODE-1" } });
  });

  it("links a browser that has to reconnect to where its extension is installed from", async () => {
    library.kinds = [
      kind("pages", "Web pages", {
        pushBased: true,
        setupGuideContent: {
          version: 1,
          title: "Install the extension",
          paragraphs: ["Add it to your browser."],
          links: [{ label: "Install browser extension", url: "https://extension.example.com/" }],
          pairing: { deviceKind: "browser", label: "Pair it" },
        },
      }),
    ];
    library.devices.push(
      computer(THERE, "Firefox", { kind: "browser", needsPairing: true, revokedAt: 5 }),
    );
    await open();
    await ui.act(`device-reconnect-${THERE}`);
    expect(ui.get("pairing-install-extension").props.title).toBe("Install Browser Extension");
  });

  it("explains another computer first, and keeps the terminal behind it", async () => {
    await open();
    await ui.act("devices-connect");
    await ui.act("connect-device-collector");
    expect(library.to("POST", PAIR)).toEqual([]);
    expect(ui.text()).toContain("Use the same Omnesis account");
    await ui.act("pairing-without-app");
    expect(ui.text()).toContain("--collector --gateway-url https://home.example.com");
    expect(ui.text()).toContain("CODE-1");
  });
});

describe("collecting on this computer", () => {
  const IMPACT = `/admin/devices/${HERE}/forget-impact`;
  const collecting = async (state = joinedState): Promise<void> => {
    ({ app, ui, lifecycle } = await openTestApp(state));
    openCollecting(app);
    await ui.settle();
  };
  const forgotten = () =>
    library.to("DELETE", `/admin/devices/${HERE}`).map(({ query }) => Object.fromEntries(query));
  const commands = () => lifecycle.requests.filter(({ command }) => command === "setCollecting");
  const impact = (fingerprint: string) => ({
    fingerprint,
    sources: [{ id: "notes:local", type: "notes", otherDeviceCount: 1 }],
  });

  beforeEach(() => {
    library.on("GET", IMPACT, impact("v1"));
    library.on("DELETE", `/admin/devices/${HERE}`, {});
  });

  it("cannot be switched off where the library lives", async () => {
    await collecting(collectingState);
    expect(ui.get("collecting-on").props.message).toBe("Your library is kept here too.");
    expect(ui.find("collecting-stop")).toBeUndefined();
  });

  it("signs in again when the library stopped accepting what it collects", async () => {
    const here = library.devices.findIndex(({ id }) => id === HERE);
    const row = library.devices[here]!;
    library.devices[here] = { ...row, needsPairing: true, revokedAt: 5 };
    ({ app, ui, lifecycle } = await openTestApp(joinedState));
    app.show("devices");
    await ui.settle();
    await ui.act(`device-reconnect-${HERE}`);
    lifecycle.raise({
      id: "a",
      kind: "accountConnect",
      intent: "find",
      role: "collector",
      stage: "signIn",
      url: "https://example.com/sign-in",
      code: "ABCD-EF23",
      connectUrl: "https://example.com/connect",
    });
    await ui.settle();
    // The browser asks the owner to compare this code.
    expect(ui.get("account-step-code").props.text).toBe("ABCD-EF23");
    lifecycle.raise({ id: "a", kind: "ended" });
    await ui.settle();
    lifecycle.answers.set("setCollecting", () => {
      library.devices[here] = row;
      return joinedState;
    });
    await ui.act("collecting-reconnect");
    expect(commands()).toEqual([
      { command: "setCollecting", params: { collect: true, reconnect: true } },
    ]);
    expect(library.to("POST", PAIR)).toEqual([]);
    expect(ui.get("collecting-on")).toBeDefined();
  });

  it("offers both ways on after its owner removed it on another device", async () => {
    const here = library.devices.findIndex(({ id }) => id === HERE);
    library.devices[here] = { ...library.devices[here]!, needsPairing: false, revokedAt: 5 };
    await collecting();
    expect(ui.get("collecting-disconnected").props.title).toBe("This computer needs to reconnect");
    expect(ui.find("collecting-reconnect")).toBeDefined();
    library.on("GET", IMPACT, () => {
      throw refusal(404);
    });
    await ui.act("collecting-stop");
    lifecycle.answers.set("setCollecting", () => ({ ...joinedState, collecting: false }));
    await ui.act("collecting-confirm-stop");
    expect(library.to("DELETE", `/admin/devices/${HERE}`)).toEqual([]);
    expect(commands()).toEqual([{ command: "setCollecting", params: { collect: false } }]);
  });

  it("stops and keeps what it collected", async () => {
    await collecting();
    await ui.act("collecting-stop");
    expect(ui.text()).toContain("Your other computers keep collecting it");
    await ui.act("collecting-confirm-stop");
    expect(forgotten()).toEqual([{ forget: "true", data: "keep", impactFingerprint: "v1" }]);
    expect(commands()).toEqual([{ command: "setCollecting", params: { collect: false } }]);
  });

  it("tells two sources of one kind apart", async () => {
    const folders = ["garden", "cellar"];
    library.sources = folders.map((accountId) => source("notes", { accountId }));
    const sources = folders.map((name) => ({
      id: `notes:${name}`,
      type: "notes",
      otherDeviceCount: 0,
    }));
    library.on("GET", IMPACT, { fingerprint: "v1", sources });
    await collecting();
    await ui.act("collecting-stop");
    for (const name of folders) expect(ui.text()).toContain(name);
  });

  it("deletes only after asking a second time", async () => {
    await collecting();
    await ui.act("collecting-stop");
    await ui.act("collecting-data", "change", "delete");
    await ui.act("collecting-confirm-stop");
    await ui.act("collecting-delete", "choose", "cancel");
    expect(forgotten()).toEqual([]);
    await ui.act("collecting-confirm-stop");
    await ui.act("collecting-delete", "choose", "confirm");
    expect(forgotten()).toMatchObject([{ data: "delete" }]);
  });

  it("offers no deletion when the library keeps it all, and says so", async () => {
    const kept = { id: "notes:local", type: "notes", otherDeviceCount: 0, deleteScope: "none" };
    library.on("GET", IMPACT, { fingerprint: "v1", sources: [kept] });
    await collecting();
    await ui.act("collecting-stop");
    expect(ui.find("collecting-data")).toBeUndefined();
    expect(ui.get("collecting-data-stays").props.message).toContain("remove the source in Sources");
    await ui.act("collecting-confirm-stop");
    expect(forgotten()).toMatchObject([{ data: "keep" }]);
  });

  it("asks again when the sources changed in the meantime", async () => {
    await collecting();
    await ui.act("collecting-stop");
    library.on("GET", IMPACT, impact("v2"));
    library.on("DELETE", `/admin/devices/${HERE}`, () => {
      throw refusal(409, "DEVICE_FORGET_IMPACT_CHANGED");
    });
    await ui.act("collecting-confirm-stop");
    expect(ui.get("collecting-failure").props.title).toContain("changed. Review them");
    expect(commands()).toEqual([]);
    library.on("DELETE", `/admin/devices/${HERE}`, {});
    await ui.act("collecting-confirm-stop");
    expect(forgotten().at(-1)).toMatchObject({ impactFingerprint: "v2" });
  });

  it("starts from here", async () => {
    await collecting({ ...joinedState, collecting: false });
    await ui.act("collecting-start");
    expect(commands()).toEqual([{ command: "setCollecting", params: { collect: true } }]);
  });

  it("says when starting failed", async () => {
    await collecting({ ...joinedState, collecting: false });
    lifecycle.answers.set("setCollecting", () => {
      throw new Error("socket closed");
    });
    await ui.act("collecting-start");
    expect(ui.get("collecting-failure").props.title).toBe(
      "This computer couldn’t start collecting. Try again.",
    );
  });
});
