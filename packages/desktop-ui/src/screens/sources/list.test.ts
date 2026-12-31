// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import {
  collectingState,
  CollectingLibrary,
  computer,
  HERE,
  joinedState,
  kind,
  source,
  THERE,
} from "../../testing/collecting-library.js";
import { refusal } from "../../testing/library-stub.js";
import { pass, stopClock } from "../../testing/timers.js";
import type { App } from "../../app/app.js";
import type { DataRow } from "../../protocol/shapes.js";

let library: CollectingLibrary;
let app: App;
let ui: TestApplication;

beforeEach(() => {
  stopClock();
  library = new CollectingLibrary();
});

afterEach(async () => {
  await app.close();
  library.restore();
  vi.useRealTimers();
});

async function open(state = collectingState): Promise<void> {
  ({ app, ui } = await openTestApp(state));
  app.show("sources");
  await ui.settle();
}

const rows = () => ui.get("sources-table").props.rows as DataRow[];
const row = (id: string) => rows().find((entry) => entry.id === id)!;
const state = (id: string) => row(id).cells[1]!.status?.label;
const menu = (id: string) => row(id).menu!.map((item) => item.id);
const choose = (id: string, choice: string) => ui.act("sources-table", "menu", { row: id, choice });

describe("the list of sources", () => {
  it("leaves out the ending that keeps two folders of one name apart", async () => {
    library.kinds = [kind("vault", "Vault")];
    library.sources = [source("vault", { accountId: "Garden-0123456789abcdef" })];
    await open();
    expect(row("vault:Garden-0123456789abcdef").cells[0]!.detail).toBe("Garden");
    library.sources.push(source("vault", { accountId: "Garden-fedcba9876543210fedcba9876543210" }));
    app.library.refresh();
    await ui.settle();
    expect(rows().map(({ cells }) => cells[0]!.detail)).toEqual([
      "Garden · 012345",
      "Garden · fedcba",
    ]);
    for (const vault of library.sources) {
      Object.assign(vault, { account: { id: vault.accountId, label: "Garden" } });
    }
    app.library.refresh();
    await ui.settle();
    expect(rows().map(({ cells }) => cells[0]!.detail)).toEqual([
      "Garden · 012345",
      "Garden · fedcba",
    ]);
  });

  it("shows every source in order with its state, its items and where it is collected", async () => {
    library.kinds = [kind("notes", "Notes"), kind("mail", "Mail", { unitName: "emails" })];
    library.sources = [
      source("notes"),
      source("mail", { accountId: "maya@example.com" }),
      source("mail", { accountId: "team@example.com", deviceId: THERE, enabled: false }),
    ];
    library.devices.push(computer(THERE, "Studio"));
    library.health = [
      { sourceId: "notes:local", state: "synced" },
      {
        sourceId: "mail:maya@example.com",
        state: "syncing",
        progress: { total: 400, processed: 100, phase: "Reading messages" },
      },
    ];
    library.on("GET", "/status", {
      documents: { total: 1305, bySource: { "notes:local": 1200, "mail:maya@example.com": 1 } },
    });
    await open();
    expect(rows().map(({ id }) => id)).toEqual([
      "mail:maya@example.com",
      "mail:team@example.com",
      "notes:local",
    ]);
    expect(rows().map(({ id }) => state(id))).toEqual(["Collecting", "Paused", "Up to date"]);
    const mail = row("mail:maya@example.com").cells;
    expect(mail[0]).toMatchObject({
      text: "Mail",
      detail: "maya@example.com\nReading messages · 100 of 400",
    });
    expect(mail[2]).toMatchObject({ text: "1 email" });
    expect(row("mail:team@example.com").cells[6]!.text).toBe("Studio");
    expect(ui.get("sources-summary").props.text).toBe("3 sources · 1,305 documents");
    expect(ui.get("sources-status").props).toMatchObject({
      text: "Collecting",
      status: "working",
    });
  });

  it("never calls a source up to date that was not heard from for too long", async () => {
    library.sources = [source("mail"), source("notes")];
    library.health = [
      { sourceId: "mail:local", state: "synced", currency: { standard: "read", stopped: true } },
      { sourceId: "notes:local", state: "synced", currency: { standard: "read" } },
    ];
    await open();
    expect(row("mail:local").cells[1]!.status).toEqual({
      kind: "attention",
      label: "May be behind",
    });
    expect(state("notes:local")).toBe("Up to date");
    expect(ui.get("sources-status").props.text).toBe("1 source needs you");
  });

  it("shows a source's own words for its progress, never a code", async () => {
    library.sources = [source("mail"), source("notes"), source("photos")];
    library.health = [
      {
        sourceId: "mail:local",
        state: "syncing",
        progress: { total: 10_000, processed: 900, phase: "bootstrap" },
      },
      { sourceId: "notes:local", state: "syncing", progress: { phase: "edit-sweep" } },
      {
        sourceId: "photos:local",
        state: "syncing",
        progress: { processed: 3, phase: "library", message: "Checking your library" },
      },
    ];
    await open();
    const shown = (id: string) => row(id).cells[0]!.detail?.split("\n").at(-1);
    expect(shown("mail:local")).toBe("900 of 10,000");
    expect(shown("notes:local")).toBe("Starting…");
    expect(shown("photos:local")).toBe("Checking your library · 3 so far");
  });

  it("opens with one state for all of them", async () => {
    library.sources = [source("notes"), source("mail")];
    const status = async (...states: (string | undefined)[]) => {
      library.health = ["notes", "mail"].flatMap((type, index) =>
        states[index] ? [{ sourceId: `${type}:local`, state: states[index] }] : [],
      );
      await pass(ui, 5_000);
      const { text, status: kind } = ui.get("sources-status").props;
      return [text, kind];
    };
    await open();
    expect(await status("synced")).toEqual(["Waiting for updates", "off"]);
    expect(await status("synced", "synced")).toEqual(["All up to date", "ready"]);
    expect(await status("synced", "needs-auth")).toEqual(["1 source needs you", "attention"]);
    expect(await status("error", "needs-auth")).toEqual(["2 sources need you", "attention"]);
    expect(await status("synced", "unavailable")).toEqual([
      "Some sources aren’t collecting",
      "off",
    ]);
    expect(await status("unavailable", "unavailable")).toEqual(["Computer offline", "off"]);
  });

  it("says how far pictures are before it says that all is up to date", async () => {
    library.imageUnderstanding = true;
    library.sources = [source("notes")];
    library.health = [{ sourceId: "notes:local", state: "synced" }];
    const status = async (answer: object) => {
      library.on("GET", "/status", answer);
      await pass(ui, 15_000);
      const { text, status: kind } = ui.get("sources-status").props;
      return [text, kind];
    };
    await open();
    const reading = { state: "indexing", images: 300, embedded: 100, failed: 1 };
    const describing = { state: "describing", images: 900, described: 40, nothing: 5 };
    expect(await status({ imageSearch: reading, imageCaptions: describing })).toEqual([
      "Reading pictures 33%",
      "working",
    ]);
    const ready = { ...reading, state: "ready" };
    expect(
      await status({
        imageSearch: ready,
        imageCaptions: { ...describing, failed: 5, waiting: 50 },
      }),
    ).toEqual(["Describing pictures 50%", "working"]);
    // An older library counts neither the failed ones nor those that wait.
    expect(await status({ imageCaptions: describing })).toEqual([
      "Describing pictures 5%",
      "working",
    ]);
    expect(
      await status({ imageSearch: ready, imageCaptions: { ...describing, state: "ready" } }),
    ).toEqual(["All up to date", "ready"]);
    expect(await status({})).toEqual(["All up to date", "ready"]);

    library.health = [{ sourceId: "notes:local", state: "needs-auth" }];
    expect(await status({ imageSearch: reading })).toEqual(["1 source needs you", "attention"]);
  });

  it("says the state is the last known one while the library is out of reach", async () => {
    let down = false;
    library.sources = [source("notes")];
    library.on("GET", "/admin/sources", () => {
      if (down) throw refusal(503);
      return { items: library.sources };
    });
    await open();
    down = true;
    await pass(ui, 30_000);
    expect(ui.get("sources-status").props.text).toBe("Last known status");
  });

  it("suggests what to connect first when there is nothing yet", async () => {
    library.kinds = [
      kind("mail", "Mail", { catalogRank: 1 }),
      kind("lab", "Lab", { experimental: true }),
      kind("steps", "Steps", { pushBased: true }),
    ];
    await open();
    expect(ui.find("sources-table")).toBeUndefined();
    expect(ui.find("sources-start-lab")).toBeUndefined();
    expect(ui.find("sources-start-steps")).toBeUndefined();
    await ui.act("sources-start-mail");
    expect(ui.page.props.title).toBe("Connect Mail");
  });

  it("starts with what one scanned code connects when the library ranks nothing", async () => {
    library.kinds = [
      kind("bank", "Bank", {
        authType: "qr",
        hasAuthFlow: true,
        credentials: { fileKey: "bank", fields: [] },
      }),
      kind("chats", "Chats", { authType: "qr", hasAuthFlow: true }),
      kind("albums", "Albums"),
    ];
    await open();
    const names = ui
      .all()
      .flatMap(({ name }) => (name?.startsWith("sources-start-") ? [name] : []));
    expect(names).toEqual(["sources-start-chats", "sources-start-albums", "sources-start-bank"]);
  });

  it("says when the library is out of reach and recovers without the owner", async () => {
    let down = true;
    library.sources = [source("notes")];
    library.on("GET", "/admin/sources", () => {
      if (down) throw refusal(503);
      return { items: library.sources };
    });
    await open();
    expect(ui.get("sources-unreachable").props.title).toContain("Can’t reach");
    down = false;
    await pass(ui, 30_000);
    expect(ui.find("sources-unreachable")).toBeUndefined();
    expect(rows()).toHaveLength(1);
  });

  it("offers a phone, the browser extension and an assistant until each is connected", async () => {
    library.sources = [source("notes")];
    library.kinds = [
      kind("pages", "Web pages", {
        pushBased: true,
        setupGuideContent: {
          version: 1,
          title: "Install it",
          paragraphs: ["Add it to your browser."],
          pairing: { deviceKind: "browser", label: "Pair it" },
        },
      }),
    ];
    library.on("GET", "/admin/access", { principals: [], oauth: {} });
    await open();
    for (const name of ["sources-phone", "sources-browser-extension", "sources-assistant"]) {
      expect(ui.find(name)).toBeDefined();
    }
    library.devices.push(
      computer("p1", "Maya’s phone", { kind: "ios" }),
      computer("b1", "Browser", { kind: "browser" }),
    );
    library.on("GET", "/admin/access", { principals: [{ id: "a1" }], oauth: {} });
    await pass(ui, 30_000);
    expect(ui.text()).not.toContain("More connections");
  });

  it("shows the logos of assistants the library has a logo for", async () => {
    library.sources = [source("notes")];
    library.on("GET", "/admin/access", { principals: [], oauth: {} });
    library.on("GET", "/portal/img/agents/claude.svg", {
      mime: "image/svg+xml",
      data: Buffer.from("<svg/>"),
    });
    library.on("GET", "/model-logos/openai.svg", () => {
      throw refusal(404);
    });
    await open();
    await ui.settle();
    const logos = ui
      .all()
      .filter(({ kind: type }) => type === "icon")
      .map(({ props }) => (props.icon as { asset?: string }).asset);
    expect(logos).toContain("/portal/img/agents/claude.svg");
    expect(logos).not.toContain("/model-logos/openai.svg");
    expect(logos).not.toContain(undefined);
  });

  it("offers no assistant without an address for one, and no phone after one collected", async () => {
    library.sources = [
      source("steps", { archivedDevices: [{ deviceId: "p1", name: "Pocket", kind: "android" }] }),
    ];
    library.on("GET", "/admin/access", { principals: [], oauth: null });
    await open();
    expect(ui.text()).not.toContain("More connections");
    library.sources = [source("steps", { deviceId: "p2" })];
    library.devices.push(computer("p2", "Pocket", { kind: "ios", revokedAt: 4 }));
    await pass(ui, 30_000);
    expect(ui.text()).not.toContain("More connections");
  });

  it("shows a computer that only uses the library what others collect, and how to join in", async () => {
    library.sources = [source("notes", { deviceId: THERE })];
    library.devices = [computer(THERE, "Studio")];
    library.health = [{ sourceId: "notes:local", state: "needs-auth" }];
    await open({
      ...joinedState,
      collecting: false,
      connection: { url: "https://library.example.com", token: "test-token" },
    });
    expect(ui.find("add-source")).toBeUndefined();
    expect(ui.text()).not.toContain("More connections");
    expect(menu("notes:local")).toEqual(["recent"]);
    expect(ui.find(`source-fix-notes:local-${THERE}`)).toBeUndefined();
    await ui.act("sources-start-collecting");
    expect(ui.page.name).toBe("collecting");
  });
});

describe("an empty library on a computer that only uses it", () => {
  const uses = {
    ...joinedState,
    collecting: false,
    connection: { url: "https://library.example.com", token: "test-token" },
  };

  it("says where sources are added, and offers none here", async () => {
    library.sources = [];
    await open(uses);
    expect(ui.get("sources-uses-library-only").props.message).toBe(
      "Sources are added on the computers that collect for your library.",
    );
    expect(ui.find("add-source-empty")).toBeUndefined();
    expect(ui.find("sources-table")).toBeUndefined();
  });

  it("claims no other computer for sources of which only history is left", async () => {
    library.sources = [source("notes", { archived: true })];
    await open(uses);
    expect(ui.get("sources-uses-library-only").props.message).toContain("No computer collects");
  });

  it("opens the newest items of a source on a page of their own", async () => {
    library.sources = [source("notes", { deviceId: THERE })];
    library.on("GET", "/sources/notes:local/recent", {
      documents: [
        { id: "d1", title: "Trail notes", sourceCreatedAt: "2026-01-02T09:00:00Z" },
        { id: "d2", title: "Q4 budget review", sourceCreatedAt: "2026-01-01T09:00:00Z" },
      ],
    });
    await open(uses);
    await ui.act("sources-table", "activate", "notes:local");
    expect(ui.page.name).toBe("source-recent");
    expect(ui.page.props).toMatchObject({ title: "Recent items", subtitle: "Notes" });
    expect(ui.get("source-recent-d1").props.title).toBe("Trail notes");
  });
});

describe("a source that needs its owner", () => {
  it("asks once to sign in again for the sources that share a sign-in", async () => {
    library.sources = [source("mail"), source("calendar")];
    library.health = ["mail", "calendar"].map((type) => ({
      sourceId: `${type}:local`,
      state: "needs-auth",
      providerId: "example:maya@example.com",
    }));
    await open();
    expect(ui.all().filter(({ name }) => name?.startsWith("source-problem-"))).toHaveLength(1);
    expect(ui.get(`source-problem-calendar:local-${HERE}`).props.title).toBe(
      "Sign in to Calendar and Mail again",
    );
    library.kinds = [kind("calendar", "Calendar", { hasAuthFlow: true })];
    library.on("POST", "/admin/auth-flows", { flowId: "f1" });
    library.on("GET", "/admin/auth-flows/f1", { state: "pending" });
    library.on("POST", "/admin/auth-flows/f1/cancel", {});
    await ui.act(`source-reauth-calendar:local-${HERE}`);
    expect(ui.page.props.title).toBe("Sign in to Calendar again");
  });

  it("names the computer whose sign-in stopped when others go on collecting", async () => {
    library.devices.push(computer(THERE, "Desk two"));
    library.sources = [source("mail", { members: [HERE, THERE] })];
    library.health = [{ sourceId: "mail:local", state: "needs-auth", deviceId: HERE }];
    await open();
    expect(ui.get(`source-problem-mail:local-${HERE}`).props.message).toMatch(
      /^Omnesis can’t collect .+ on this computer until you do\.$/,
    );
  });

  it("takes the lost sign-in an older collector reports as an error for what it is", async () => {
    const report = (command: string) => [
      {
        sourceId: "mail:local",
        state: "error",
        errorMessage: `Unlinked. Run 'omnesis sources ${command} other:account' to reconnect.`,
      },
    ];
    library.sources = [source("mail")];
    library.health = report("reauth");
    await open();
    expect(ui.get(`source-reauth-mail:local-${HERE}`)).toBeDefined();
    expect(ui.text()).not.toContain("omnesis sources");
    library.health = report("resync");
    await open();
    expect(ui.find(`source-reauth-mail:local-${HERE}`)).toBeUndefined();
    expect(ui.text()).not.toContain("omnesis sources");
  });

  it("never guesses the sign-in computer from an ambiguous or unrelated report", async () => {
    library.devices.push(computer(THERE, "Desk two"));
    library.sources = [source("mail", { members: [HERE, THERE] }), source("notes")];
    library.health = [
      { sourceId: "mail:local", state: "needs-auth" },
      { sourceId: "notes:local", state: "needs-auth", deviceId: THERE },
    ];
    await open();
    expect(ui.all().some(({ name }) => name?.startsWith("source-reauth-"))).toBe(false);
  });

  it("offers to reconnect a computer once, whatever each of its sources reports", async () => {
    library.sources = [
      source("mail", { deviceId: THERE }),
      source("notes", { deviceId: THERE }),
      source("photos"),
    ];
    library.devices.push(computer(THERE, "studio-pc", { revokedAt: 4, needsPairing: true }));
    library.health = [
      { sourceId: "mail:local", state: "needs-auth", deviceId: THERE },
      {
        sourceId: "notes:local",
        state: "error",
        deviceId: THERE,
        remediation: { summary: "This device needs to be paired again", steps: ["Pair it."] },
      },
      { sourceId: "photos:local", state: "synced", deviceId: HERE },
    ];
    await open();
    expect(ui.all().filter(({ name }) => name?.startsWith("source-problem-"))).toHaveLength(1);
    expect(rows().map(({ id }) => state(id))).toEqual([
      "Needs reconnecting",
      "Needs reconnecting",
      "Up to date",
    ]);
    const card = ui.get(`source-problem-mail:local-${THERE}`);
    expect(card.props.title).toBe("Reconnect studio-pc");
    expect(card.props.message).toContain("Mail and Notes");
    await ui.act(`source-fix-mail:local-${THERE}`);
    expect(ui.page.props.title).toContain("studio-pc");
  });

  it("says which permission is missing, where, and tries again when asked", async () => {
    library.sources = [source("notes")];
    library.health = [
      {
        sourceId: "notes:local",
        state: "permission-degraded",
        deviceId: HERE,
        remediation: {
          summary: "Omnesis can’t open the notes folder.",
          steps: ["Open the folder’s properties.", "Allow your account to read it."],
          executable: "/opt/omnesis/bin/omnesis",
        },
      },
    ];
    library.on("POST", "/admin/sources/notes:local/sync", {});
    await open();
    expect(state("notes:local")).toBe("Needs permission");
    const card = ui.get(`source-problem-notes:local-${HERE}`);
    expect(card.props.title).toBe("Omnesis needs permission to read Notes");
    expect(ui.text()).toContain("2. Allow your account to read it.");
    await ui.act(`source-fix-notes:local-${HERE}`);
    expect(library.to("POST", "/admin/sources/notes:local/sync")).toHaveLength(1);
  });

  it("says the reason on the card, in words instead of a network library’s", async () => {
    library.sources = [source("steps")];
    library.health = [
      {
        sourceId: "steps:local",
        state: "error",
        deviceId: HERE,
        errorMessage: "NSURLErrorDomain Code=-1200 failure",
        erroredAt: new Date().toISOString(),
      },
    ];
    await open();
    const name = `source-problem-steps:local-${HERE}`;
    expect(ui.get(name).props).toMatchObject({
      title: "Steps can’t be collected on this computer",
      message:
        "The device couldn’t complete the request. Check its connection. Omnesis keeps trying.",
    });
    // The source is the row right below, so the card has nothing to unfold.
    expect(ui.get(name).props.detailsTitle).toBeUndefined();
    expect(ui.text()).not.toContain("NSURLErrorDomain");
  });

  it.each([
    [
      507,
      { error: "Storage limit reached. Open Settings → Storage.", code: "INSUFFICIENT_STORAGE" },
      "There isn’t enough free space for new items. Collection continues by itself once there is room.",
    ],
    [
      409,
      { error: "Another computer is collecting this source." },
      "Another computer is collecting this source. Omnesis keeps trying.",
    ],
    [
      500,
      { error: "SQLITE_IOERR at /home/example/omnesis.db" },
      "Your library couldn’t take in the new items. Omnesis keeps trying.",
    ],
  ])("says why the library refused new items with HTTP %i", async (status, body, message) => {
    library.sources = [source("notes")];
    const detail = `Gateway error ${status}: ${JSON.stringify(body)}`;
    library.health = [
      {
        sourceId: "notes:local",
        state: "error",
        deviceId: HERE,
        errorMessage: detail,
        notices: [
          {
            kind: "error",
            severity: "error",
            title: "Sync failed",
            detail,
            steps: ["It is retried on the next sync."],
          },
        ],
      },
    ];
    await open();
    expect(ui.get(`source-problem-notes:local-${HERE}`).props).toMatchObject({
      title: "Notes can’t be collected on this computer",
      message,
    });
    expect(ui.text()).not.toContain("Gateway error");
  });

  it.each([
    [
      "Cannot read the folder at /home/maya/Notes: ENOENT: no such file or directory, lstat '/home/maya/Notes'",
      "Cannot read the folder at /home/maya/Notes: it isn’t there any more. It may have been moved, or its disk disconnected.",
    ],
    [
      "EACCES: permission denied, scandir '/home/maya/Notes'",
      "Omnesis can’t read /home/maya/Notes: its permissions don’t allow it.",
    ],
    ["EIO: i/o error, read", "Omnesis can’t read a file or folder: its disk doesn’t answer."],
  ])("puts a system’s words for a file into the owner’s: %s", async (errorMessage, message) => {
    library.sources = [source("notes")];
    library.health = [{ sourceId: "notes:local", state: "error", deviceId: HERE, errorMessage }];
    await open();
    expect(ui.get(`source-problem-notes:local-${HERE}`).props.message).toBe(
      `${message} Omnesis keeps trying.`,
    );
  });

  it.each([
    "fetch failed",
    "TypeError: fetch failed",
    "getaddrinfo EAI_AGAIN mail.example.com",
    "Mail: getaddrinfo ENOTFOUND mail.example.com",
    "connect ENETUNREACH 203.0.113.7:443 - Local (0.0.0.0:0)",
  ])("waits for a computer that is only offline: %s", async (errorMessage) => {
    library.sources = [source("mail")];
    library.health = [
      {
        sourceId: "mail:local",
        state: "error",
        deviceId: HERE,
        errorMessage,
        erroredAt: new Date().toISOString(),
      },
    ];
    await open();
    expect(ui.find(`source-problem-mail:local-${HERE}`)).toBeUndefined();
    expect(ui.text()).toContain("Retrying soon");
  });

  it("says once that a source is tried again", async () => {
    library.sources = [source("steps")];
    library.health = [
      {
        sourceId: "steps:local",
        state: "error",
        deviceId: HERE,
        errorMessage: "The phone is locked. Omnesis tries again by itself.",
      },
    ];
    await open();
    expect(ui.get(`source-problem-steps:local-${HERE}`).props.message).toBe(
      "The phone is locked. Omnesis tries again by itself.",
    );
  });

  it("leads to each source that one problem stops", async () => {
    library.sources = [source("steps"), source("notes")];
    library.health = ["steps", "notes"].map((type) => ({
      sourceId: `${type}:local`,
      state: "error",
      deviceId: HERE,
      errorMessage: "The disk is full.",
    }));
    await open();
    const card = ui.all().find(({ name }) => name?.startsWith("source-problem-"))!.name!;
    expect(ui.get(card).props.detailsTitle).toBe("Sources");
    await ui.act(card, "toggle", true);
    await ui.act("source-details-steps:local");
    expect(ui.page.name).toBe("source-settings");
  });

  it("keeps a report too long to read at a glance behind the card", async () => {
    const report = `SQLITE_CORRUPT at page 7\n${"frame ".repeat(60)}`;
    library.sources = [source("steps")];
    library.health = [
      { sourceId: "steps:local", state: "error", deviceId: HERE, errorMessage: report },
    ];
    await open();
    const name = `source-problem-steps:local-${HERE}`;
    expect(ui.get(name).props.message).toBe("Omnesis keeps trying.");
    await ui.act(name, "toggle", true);
    expect(ui.text()).toContain("SQLITE_CORRUPT");
  });

  it("keeps what is wrong in its place while the source tries again", async () => {
    const card = `source-problem-mail:local-${HERE}`;
    const says = (report: object): Promise<void> => {
      library.health = [{ sourceId: "mail:local", deviceId: HERE, ...report }];
      return pass(ui, 15_000);
    };
    library.sources = [source("mail"), source("notes")];
    library.health = [
      { sourceId: "mail:local", deviceId: HERE, state: "error", errorMessage: "It broke." },
    ];
    await open();
    const { props } = ui.get(card);
    await says({ state: "syncing" });
    await says({ state: "syncing", progress: { phase: "Connecting" } });
    expect(ui.get(card).props).toEqual(props);
    expect(state("mail:local")).toBe("Needs attention");
    await says({ state: "syncing", progress: { processed: 3 } });
    expect(ui.find(card)).toBeUndefined();
    expect(state("mail:local")).toBe("Collecting");
    await says({ state: "error", errorMessage: "It broke." });
    expect(ui.get(card)).toBeDefined();
    await says({ state: "syncing" });
    await says({ state: "synced" });
    expect(ui.find(card)).toBeUndefined();
    await says({ state: "syncing" });
    expect(ui.find(card)).toBeUndefined();
  });

  it("keeps a missing permission through an attempt, and drops a lost sign-in once one starts", async () => {
    const both = (...states: string[]): Record<string, unknown>[] =>
      ["mail", "notes"].map((type, index) => ({
        sourceId: `${type}:local`,
        state: "syncing",
        members: [{ sourceId: `${type}:local`, deviceId: HERE, state: states[index] }],
      }));
    library.sources = [source("mail"), source("notes")];
    library.health = both("needs-auth", "permission-degraded");
    await open();
    expect([state("mail:local"), state("notes:local")]).toEqual([
      "Sign in again",
      "Needs permission",
    ]);
    library.health = both("syncing", "syncing");
    await pass(ui, 15_000);
    expect([state("mail:local"), state("notes:local")]).toEqual(["Collecting", "Needs permission"]);
    library.health = both("synced", "synced");
    await pass(ui, 15_000);
    expect(state("notes:local")).not.toBe("Needs permission");
  });

  it("waits half an hour before a lost connection becomes a problem", async () => {
    library.sources = [source("steps")];
    library.health = [
      {
        sourceId: "steps:local",
        state: "error",
        errorMessage: "java.net.ConnectException: failed",
        erroredAt: new Date().toISOString(),
      },
    ];
    await open();
    expect(state("steps:local")).toBe("Retrying soon");
    await pass(ui, 31 * 60_000);
    expect(state("steps:local")).toBe("Needs attention");
  });
});

describe("the commands of a source", () => {
  it("sets its kind up once more where that adds something", async () => {
    library.kinds = [
      kind("mail", "Mail"),
      kind("notes", "Notes", { singleInstance: true }),
      kind("steps", "Steps", { pushBased: true }),
    ];
    library.sources = [source("mail"), source("notes"), source("steps")];
    await open();
    expect(menu("notes:local")).not.toContain("set-up");
    expect(menu("steps:local")).not.toContain("set-up");
    expect(row("mail:local").menu).toContainEqual(
      expect.objectContaining({ id: "set-up", title: "Add Another Account" }),
    );
    await choose("mail:local", "set-up");
    expect(ui.page.props.title).toBe("Connect Mail");
  });

  it("collects now, pauses and resumes, saying so beside the source", async () => {
    library.sources = [source("notes")];
    library.on("POST", "/admin/sources/notes:local/sync", {});
    library.on("PATCH", "/admin/sources/notes:local", ({ body }: { body: unknown }) => {
      Object.assign(library.sources[0]!, body);
    });
    await open();
    await choose("notes:local", "sync");
    expect(library.to("POST", "/admin/sources/notes:local/sync")).toHaveLength(1);
    await choose("notes:local", "pause");
    expect(row("notes:local").cells[1]!.status).toMatchObject({ kind: "paused", label: "Paused" });
    expect(menu("notes:local")).toContain("resume");
    await choose("notes:local", "resume");
    await pass(ui, 5_000);
    expect(library.sources[0]!.enabled).toBe(true);
    expect(menu("notes:local")).toContain("pause");
  });

  it("explains a refusal above the list, and tries again from there", async () => {
    library.sources = [source("notes")];
    library.on("POST", "/admin/sources/notes:local/sync", () => {
      throw refusal(502);
    });
    await open();
    await choose("notes:local", "sync");
    expect(ui.get("source-failure-notes:local").props.title).toBe("Couldn’t collect Notes now");
    library.on("POST", "/admin/sources/notes:local/sync", {});
    await ui.act("source-failure-retry-notes:local");
    expect(library.to("POST", "/admin/sources/notes:local/sync")).toHaveLength(2);
    expect(ui.find("source-failure-notes:local")).toBeUndefined();
    expect(state("notes:local")).toBe("Collection started");
  });

  it("does not let a request to collect hide what is still wrong", async () => {
    library.sources = [source("notes")];
    library.health = [
      { sourceId: "notes:local", state: "error", deviceId: HERE, errorMessage: "The disk is full" },
    ];
    library.on("POST", "/admin/sources/notes:local/sync", {});
    await open();
    await choose("notes:local", "sync");
    expect(library.to("POST", "/admin/sources/notes:local/sync")).toHaveLength(1);
    expect(state("notes:local")).toBe("Needs attention");
  });

  it("closes a refusal, and removes on a second try without asking twice", async () => {
    library.sources = [source("notes")];
    library.on("GET", "/admin/sources/notes:local", { revision: "r7" });
    library.on("DELETE", "/admin/sources/notes:local", () => {
      throw refusal(502);
    });
    await open();
    await choose("notes:local", "remove");
    await ui.act("source-remove", "choose", "confirm");
    await ui.act("source-failure-retry-notes:local");
    expect(ui.find("source-remove")).toBeUndefined();
    expect(library.to("DELETE", "/admin/sources/notes:local")).toHaveLength(2);
    await ui.act("source-failure-notes:local", "close");
    expect(ui.find("source-failure-notes:local")).toBeUndefined();
  });

  it("reads a source again in place, or from the start, only after asking", async () => {
    library.sources = [source("notes")];
    library.on("POST", "/admin/sources/notes:local/resync", {});
    await open();
    await choose("notes:local", "read-again");
    await ui.act("source-read-again", "choose", "cancel");
    await choose("notes:local", "read-again");
    await ui.act("source-read-again", "choose", "in-place");
    await pass(ui, 5_000);
    await choose("notes:local", "read-again");
    expect(ui.get("source-read-again").props.message).toContain("deletes what Omnesis collected");
    await ui.act("source-read-again", "choose", "from-scratch");
    expect(library.to("POST", "/admin/sources/notes:local/resync").map(({ body }) => body)).toEqual(
      [{ mode: "in-place" }, { mode: "from-scratch" }],
    );
  });

  it("says when pictures inside a message can be missed", async () => {
    library.sources = [
      source("notes", {
        resyncContents: [{ content: "pictures", narrow: true, note: "may-miss-inline" }],
      }),
    ];
    await open();
    await choose("notes:local", "read-again");
    const options = ui.get("source-read-again-choice").props.options as { detail: string }[];
    expect(options[1]!.detail).toMatch(
      /Pictures placed inside the text of a message can be missed\.$/,
    );
  });

  it("says when files kept only in the cloud can be missed", async () => {
    library.sources = [
      source("notes", {
        resyncContents: [{ content: "pictures", narrow: true, note: "may-miss-cloud-only" }],
      }),
    ];
    await open();
    await choose("notes:local", "read-again");
    const options = ui.get("source-read-again-choice").props.options as { detail: string }[];
    expect(options[1]!.detail).toMatch(
      /Files that are only in the cloud, not on the computer, can’t be fetched\.$/,
    );
  });

  it("reads only the pictures or PDFs again, for a source that can", async () => {
    const path = "/admin/sources/notes:local/resync";
    library.sources = [
      source("notes", {
        resyncContents: [
          { content: "pictures", narrow: true, note: "may-miss-expired" },
          { content: "pdfs", narrow: false },
          { content: "songs", narrow: true },
        ],
      }),
    ];
    library.on("POST", path, {});
    await open();
    await choose("notes:local", "read-again");
    const options = ui.get("source-read-again-choice").props.options as {
      value: string;
      detail: string;
    }[];
    expect(options.map(({ value }) => value)).toEqual([
      "in-place",
      "pictures",
      "pdfs",
      "from-scratch",
    ]);
    expect(options[1]!.detail).toBe(
      "Reads pictures in Notes again and adds the ones that are missing. Nothing is deleted. What can no longer be fetched keeps what Omnesis already read from it. Files the service no longer keeps cannot be fetched.",
    );
    expect(options[2]!.detail).toContain(
      "The whole source is read again. This can take long and cannot be stopped, only paused in Sources.",
    );
    await ui.act("source-read-again-cancel");
    expect(library.to("POST", path)).toEqual([]);
    await choose("notes:local", "read-again");
    await ui.act("source-read-again-choice", "change", "pictures");
    await ui.act("source-read-again-start");
    expect(ui.find("source-read-again")).toBeUndefined();
    await pass(ui, 5_000);
    await choose("notes:local", "read-again");
    await ui.act("source-read-again-choice", "change", "from-scratch");
    expect(ui.get("source-read-again-start").props).toMatchObject({
      title: "Delete and Start Over",
      style: "destructive",
    });
    await ui.act("source-read-again-start");
    expect(library.to("POST", path).map(({ body }) => body)).toEqual([
      { mode: "in-place", content: "pictures" },
      { mode: "from-scratch" },
    ]);
  });

  it.each([undefined, []])(
    "offers no second reading unless the library does: %s",
    async (modes) => {
      library.sources = [source("notes", { resyncModes: modes })];
      await open();
      expect(menu("notes:local")).not.toContain("read-again");
    },
  );

  it("offers no fresh start where a source cannot be read twice", async () => {
    library.sources = [source("notes", { resyncModes: ["in-place"] })];
    await open();
    await choose("notes:local", "read-again");
    const actions = ui.get("source-read-again").props.actions as { id: string }[];
    expect(actions.map(({ id }) => id)).toEqual(["cancel", "in-place"]);
  });

  it("removes a source against the version it was shown, and follows the deletion", async () => {
    library.sources = [source("notes")];
    library.on("GET", "/admin/sources/notes:local", { revision: "r7" });
    library.on("DELETE", "/admin/sources/notes:local", () => {
      library.removing = library.sources.splice(0);
    });
    await open();
    await choose("notes:local", "remove");
    expect(ui.get("source-remove").props.message).toContain("original accounts and files");
    await ui.act("source-remove", "choose", "confirm");
    const [request] = library.to("DELETE", "/admin/sources/notes:local");
    expect(request!.headers["if-match"]).toBe('"r7"');
    expect(ui.text()).toContain("Being removed");
    library.removing = [];
    await pass(ui, 30_000);
    expect(ui.text()).not.toContain("Being removed");
  });

  it("counts a removal as done when only its answer was lost", async () => {
    library.sources = [source("notes")];
    library.on("GET", "/admin/sources/notes:local", { revision: "r7" });
    library.on("DELETE", "/admin/sources/notes:local", () => {
      library.sources = [];
      throw refusal(502);
    });
    await open();
    await choose("notes:local", "remove");
    await ui.act("source-remove", "choose", "confirm");
    expect(ui.find("source-failure-notes:local")).toBeUndefined();
  });

  it("adds a computer that has nothing to ask, and stops collecting on one", async () => {
    library.devices.push(computer(THERE, "Studio"));
    library.kinds = [kind("notes", "Notes")];
    library.sources = [
      source("notes", { multiDeviceMode: "replicated", members: [HERE], joinCandidates: [THERE] }),
    ];
    library.on("POST", "/admin/sources/notes:local/members", () => {
      library.sources[0]!.members = [HERE, THERE];
    });
    library.on("DELETE", `/admin/sources/notes:local/members/${THERE}`, {});
    await open();
    await choose("notes:local", `join:${THERE}`);
    expect(library.to("POST", "/admin/sources/notes:local/members")[0]!.body).toEqual({
      deviceId: THERE,
    });
    await pass(ui, 5_000);
    expect(row("notes:local").cells[6]!.text).toBe("2 devices");
    await choose("notes:local", `detach:${THERE}`);
    expect(ui.get("source-detach").props.title).toBe("Stop collecting Notes on Studio?");
    expect(ui.get("source-detach").props.message).toContain("The other computer keeps collecting.");
    await ui.act("source-detach", "choose", "confirm");
    expect(library.to("DELETE", `/admin/sources/notes:local/members/${THERE}`)).toHaveLength(1);
  });
});
