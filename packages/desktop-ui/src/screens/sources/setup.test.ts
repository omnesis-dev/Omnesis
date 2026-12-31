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
import { refusal, type StubRequest } from "../../testing/library-stub.js";
import { pass, stopClock } from "../../testing/timers.js";
import { showAddSource } from "../links.js";
import type { Hello } from "../../protocol/host.js";
import type { App } from "../../app/app.js";

vi.mock("node:timers/promises", () => import("../../testing/timers.js"));

const ADD = "/admin/sources/add";
const FLOW = "/admin/auth-flows/f1";
const SIGN_IN = "https://signin.example.com/authorize";

let library: CollectingLibrary;
let app: App;
let ui: TestApplication;

beforeEach(() => {
  stopClock();
  library = new CollectingLibrary();
  library.on("POST", ADD, {});
  library.on("POST", "/admin/sources/validate-param", { valid: true });
});

afterEach(async () => {
  await app.close();
  library.restore();
  vi.useRealTimers();
});

async function open(type = "", hello: Partial<Hello> = {}, state = collectingState): Promise<void> {
  ({ app, ui } = await openTestApp(state, hello));
  showAddSource(app, type);
  await ui.settle();
}

const added = () => library.to("POST", ADD).map(({ body }) => body);
const opened = () =>
  ui.calls.filter(({ method }) => method === "openUrl").map(({ params }) => params.url);

const GUIDE = {
  intro: "Example needs a key of your own",
  why: "It keeps your access yours.",
  estMinutes: 3,
  steps: [{ kind: "text", title: "Register", body: "Create a key." }],
};
const KEY_REFUSED = {
  state: "error",
  errorMessage: "Example doesn’t know this Client ID",
  errorDetail: { code: "credential-rejected", remedy: "Copy it from the console again." },
};

/** Goes from a refused key straight to its field, and signs in with the one entered. */
async function entersKeyAgain(flow: ReturnType<typeof signIn>): Promise<void> {
  expect(ui.get("source-auth-attention").props.message).toBe(
    "Example doesn’t know this Client ID. Copy it from the console again.",
  );
  expect(ui.get("source-recovery-credentials").props).toMatchObject({
    title: "Enter Them Again",
    style: "suggested",
  });
  expect(ui.find("source-recovery-sign-in")).toBeUndefined();
  await ui.act("source-recovery-credentials");
  expect(ui.find("source-credentials-step")).toBeUndefined();
  expect(ui.find("source-credentials-steps")).toBeDefined();
  await ui.act("source-credentials-id", "change", "id-2");
  await flow.say(redirect());
  await ui.act("source-credentials-connect");
  expect(library.to("POST", "/admin/credentials/example")[0]!.body).toMatchObject({
    fields: { id: "id-2" },
  });
  expect(library.to("POST", "/admin/auth-flows")).toHaveLength(2);
}

/** A sign-in whose reports the test changes as it goes. */
function signIn(first: Record<string, unknown>) {
  const flow = { report: first };
  library.on("POST", "/admin/auth-flows", { flowId: "f1" });
  library.on("GET", FLOW, () => flow.report);
  library.on("POST", `${FLOW}/cancel`, {});
  return {
    say: async (report: Record<string, unknown>) => {
      flow.report = report;
      await pass(ui, 1_000);
    },
  };
}

const redirect = (more: object = {}) => ({
  state: "pending",
  pendingChallenge: {
    id: "c1",
    expectsAnswer: false,
    challenge: { kind: "redirect", title: "Sign in to Example", url: SIGN_IN, ...more },
  },
});

const mail = (more: object = {}) =>
  kind("mail", "Mail", {
    hasAuthFlow: true,
    provider: { id: "example", name: "Example" },
    ...more,
  });

describe("choosing what to add", () => {
  beforeEach(() => {
    library.kinds = [
      kind("notes", "Notes"),
      kind("mail", "Mail", { hasAuthFlow: true, provider: { id: "example", name: "Example" } }),
      kind("steps", "Steps", { pushBased: true, setupGuide: "steps" }),
      kind("silent", "Silent", { pushBased: true }),
      kind("lab", "Lab", { experimental: true }),
    ];
  });

  it("groups the kinds, leaves out those nobody can add here and says what is there", async () => {
    library.sources = [source("mail", { accountId: "a" }), source("mail", { accountId: "b" })];
    await open();
    const titles = ui
      .all()
      .filter(({ kind: type }) => type === "group")
      .map(({ props }) => props.title);
    expect(titles.filter((title) => title !== "More connections")).toEqual([
      "On your computer",
      "Online accounts",
      "Apps and devices",
      "Experimental",
    ]);
    expect(ui.find("add-source-silent")).toBeUndefined();
    expect(ui.get("add-source-mail").props.detail).toBe("2 accounts added");
  });

  it("opens the page of the one source of a kind there is", async () => {
    library.sources = [source("mail", { enabled: false })];
    await open();
    expect(ui.get("add-source-mail").props.detail).toBe("Paused");
    await ui.act("add-source-mail");
    expect(ui.page.name).toBe("source-settings");
    expect(ui.find("source-settings-resume")).toBeDefined();
  });

  it("lists the accounts of a kind that has several, and adds another from there", async () => {
    library.sources = ["maya@example.com", "team@example.org"].map((accountId) =>
      source("mail", { accountId }),
    );
    await open();
    await ui.act("add-source-mail");
    expect(ui.page.name).toBe("added-sources");
    expect(ui.get("added-source-mail:maya@example.com").props.title).toBe("maya@example.com");
    await ui.act("added-source-mail:team@example.org");
    expect(ui.page.props.subtitle).toBe("team@example.org");
    app.nav.back();
    await ui.settle();
    await ui.act("added-sources-another");
    expect(ui.page.props.title).toBe("Connect Mail");
  });

  it("takes a kind of which only history is left for one that is not there", async () => {
    library.sources = [source("mail", { archived: true })];
    await open();
    expect(ui.get("add-source-mail").props.detail).toBe("Add");
    await ui.act("add-source-mail");
    expect(ui.page.props.title).toBe("Connect Mail");
  });

  it("finds a kind by its provider and says when there is none", async () => {
    await open();
    await ui.act("add-source-search", "change", "example");
    expect(ui.find("add-source-mail")).toBeDefined();
    expect(ui.find("add-source-lab")).toBeUndefined();
    await ui.act("add-source-search", "change", "zebra");
    expect(ui.text()).toContain("No source matches “zebra”");
  });

  it("says why it finds no sources once this computer was removed on another device", async () => {
    library.kinds = [];
    library.devices = [computer(HERE, "Desk", { online: false, revokedAt: 5 })];
    await open("", {}, joinedState);
    expect(ui.find("add-source-loading")).toBeUndefined();
    await ui.act("add-source-loading-reconnect");
    expect(ui.find("collecting-reconnect")).toBeDefined();
  });

  it("says that it is still finding sources until a computer names its own", async () => {
    const all = library.kinds;
    library.kinds = [kind("web", "Web", { gatewayHosted: true, setupGuide: "web" })];
    await open();
    expect(ui.get("add-source-loading").props.kind).toBe("working");
    expect(ui.find("add-source-web")).toBeDefined();
    await ui.act("add-source-search", "change", "example");
    expect(ui.text()).not.toContain("No source matches");
    library.kinds = [...library.kinds, ...all];
    await pass(ui, 5_000);
    expect(ui.find("add-source-loading")).toBeUndefined();
    expect(ui.find("add-source-mail")).toBeDefined();
  });

  it("leads to Devices for what lives on another system", async () => {
    await open();
    expect(ui.get("add-source-devices").props.subtitle).toContain("only on a Mac, an iPhone");
    await ui.act("add-source-devices");
    expect(app.nav.place).toBe("devices");
  });
});

describe("a source on a computer", () => {
  const folder = {
    name: "folder",
    label: "Folder",
    type: "path",
    required: true,
    scope: "member",
  };

  it("takes a folder chosen here, checks it where it is and adds the source", async () => {
    library.kinds = [kind("notes", "Notes", { params: [folder], hasAuthFlow: true })];
    library.on("POST", "/admin/auth-flows", { flowId: "f1" });
    library.on("GET", FLOW, { state: "completed", resolvedAccountId: "vault" });
    await open("notes");
    expect(ui.get("source-setup-continue").props.title).toBe("Connect");
    await ui.act("source-setup-continue");
    expect(ui.get("source-param-folder").props.error).toBe("Enter the folder.");
    ui.results.set("pickFolder", ["/home/maya/Notes"]);
    await ui.act("source-param-folder-browse");
    await ui.act("source-setup-continue");
    expect(library.to("POST", "/admin/sources/validate-param")[0]!.body).toEqual({
      descriptorId: "notes",
      deviceId: HERE,
      paramName: "folder",
      value: "/home/maya/Notes",
    });
    expect(added()).toEqual([
      {
        descriptorId: "notes",
        deviceId: HERE,
        accountIds: ["vault"],
        params: { folder: "/home/maya/Notes" },
      },
    ]);
    expect(ui.page.props.title).toBe("Notes added");
    expect(ui.get("source-setup-added").props).toMatchObject({
      kind: "ready",
      title: "Connected as vault",
      message: "Omnesis is reading it now.",
    });
    await ui.act("source-setup-done");
    expect(ui.page.name).toBe("sources");
  });

  it("keeps what was typed when the page is left, but no secret, and forgets it once added", async () => {
    const key = { name: "key", label: "Key", type: "secret", required: true };
    library.kinds = [kind("notes", "Notes", { params: [folder, key] })];
    await open("notes");
    await ui.act("source-param-folder", "change", "/home/maya/Notes");
    await ui.act("source-param-key", "change", "s3cret");
    app.nav.back();
    showAddSource(app, "notes");
    await ui.settle();
    expect(ui.get("source-param-folder").props.value).toBe("/home/maya/Notes");
    expect(ui.get("source-param-key").props.value).toBe("");
  });

  it("goes back past the catalogue it was chosen from", async () => {
    library.kinds = [kind("notes", "Notes", { params: [folder] })];
    await open();
    await ui.act("add-source-notes");
    await ui.act("source-param-folder", "change", "/home/maya/Notes");
    await ui.act("source-setup-continue");
    await ui.act("source-setup-done");
    expect(ui.page.name).toBe("sources");
    showAddSource(app, "notes");
    await ui.settle();
    expect(ui.get("source-param-folder").props.value).toBe("");
  });

  it("adds each chosen folder to a list of them", async () => {
    const roots = { name: "roots", label: "Folders to index", type: "string", required: true };
    const of = { kind: "path", label: "Folder", mustExist: "directory" };
    const settings = [{ name: "roots", label: "Folders to index", kind: "list", of }];
    library.kinds = [kind("files", "Files", { params: [roots], settings })];
    await open("files");
    expect(ui.get("source-param-roots").props.input).toBe("multiline");
    ui.results.set("pickFolder", ["/home/maya/Garden"]);
    await ui.act("source-param-roots-browse");
    ui.results.set("pickFolder", ["/home/maya/Kitchen"]);
    await ui.act("source-param-roots-browse");
    await ui.act("source-setup-continue");
    expect(added()).toMatchObject([{ params: { roots: "/home/maya/Garden\n/home/maya/Kitchen" } }]);
  });

  it("writes an example folder the way the computer that reads it does", async () => {
    library.devices.push(computer(THERE, "Studio"));
    const mail = { ...folder, placeholder: "~/Mail/example" };
    const devices = [
      { id: HERE, name: "Desk" },
      { id: THERE, name: "Studio" },
    ];
    library.kinds = [kind("notes", "Notes", { params: [mail], devices })];
    const shown = () => ui.get("source-param-folder").props.placeholder;
    await open("notes", { platform: "windows" });
    expect(shown()).toBe("~\\Mail\\example");
    await ui.act("source-setup-computer", "change", THERE);
    expect(shown()).toBe("~/Mail/example");
    await app.close();
    await open("notes");
    expect(shown()).toBe("~/Mail/example");
  });

  it("shows beside the field what the computer says is wrong with it", async () => {
    library.kinds = [kind("notes", "Notes", { params: [folder] })];
    library.on("POST", "/admin/sources/validate-param", {
      valid: false,
      error: "That folder doesn’t exist.",
    });
    await open("notes");
    await ui.act("source-param-folder", "change", "/nowhere");
    await ui.act("source-setup-continue");
    expect(ui.get("source-param-folder").props.error).toBe("That folder doesn’t exist.");
    expect(added()).toEqual([]);
  });

  it("offers another computer, whose folders cannot be chosen here", async () => {
    library.devices.push(computer(THERE, "Studio"));
    library.kinds = [
      kind("notes", "Notes", {
        params: [folder],
        devices: [
          { id: HERE, name: "Desk" },
          { id: THERE, name: "Studio" },
        ],
      }),
    ];
    await open("notes");
    await ui.act("source-param-folder", "change", "/here");
    await ui.act("source-setup-computer", "change", THERE);
    expect(ui.get("source-param-folder").props.value).toBe("");
    expect(ui.find("source-param-folder-browse")).toBeUndefined();
    await ui.act("source-param-folder", "change", "/there");
    await ui.act("source-setup-continue");
    expect(added()).toMatchObject([{ deviceId: THERE, params: { folder: "/there" } }]);
  });

  it("says plainly that this computer can’t collect what only another one can", async () => {
    library.devices.push(computer(THERE, "Studio"));
    library.kinds = [kind("reminders", "Reminders", { devices: [{ id: THERE, name: "Studio" }] })];
    await open("reminders");
    expect(ui.get("source-setup-elsewhere").props.text).toBe(
      "This computer can’t collect Reminders. Studio can, and what it collects is searchable here too.",
    );
  });

  it("waits for a computer that can collect it, and goes on when one is there", async () => {
    await open("reminders");
    expect(ui.get("source-setup-unavailable").props.title).toContain("No computer that is on");
    library.kinds = [kind("reminders", "Reminders")];
    await pass(ui, 5_000);
    expect(ui.find("source-setup-continue")).toBeDefined();
  });

  it("offers to collect on a computer that so far only uses the library", async () => {
    ({ app, ui } = await openTestApp({ ...collectingState, mode: "joined", collecting: false }));
    showAddSource(app, "reminders");
    await ui.settle();
    await ui.act("source-setup-start-collecting");
    expect(ui.get("collecting-off")).toBeDefined();
  });

  it("goes on soon after the computer that can collect it comes on", async () => {
    library.kinds = [kind("reminders", "Reminders")];
    library.devices = [{ ...computer(HERE, "Desk"), online: false }];
    await open("reminders");
    expect(ui.find("source-setup-unavailable")).toBeDefined();
    library.devices = [computer(HERE, "Desk")];
    await pass(ui, 5_000);
    expect(ui.find("source-setup-continue")).toBeDefined();
  });

  it("shows the form once the computer said which settings it can apply", async () => {
    const settings = [{ name: "depth", kind: "number", label: "Depth" }];
    library.kinds = [kind("notes", "Notes", { settings })];
    library.devices = [computer(HERE, "Desk", { protocolVersion: null, capabilities: {} })];
    await open("notes");
    expect(ui.find("source-setup-unavailable")).toBeUndefined();
    expect(ui.find("source-setup-continue")).toBeUndefined();
    library.devices = [computer(HERE, "Desk", { protocolVersion: 2 })];
    await pass(ui, 5_000);
    expect(ui.find("source-setup-continue")).toBeDefined();
    expect(ui.find("source-setup-settings")).toBeDefined();
  });

  it("applies the settings chosen while adding, and checks them first", async () => {
    library.kinds = [
      kind("notes", "Notes", {
        settings: [{ name: "depth", kind: "number", label: "Depth", min: 1 }],
        frameworkSettings: [{ name: "maxAge", kind: "string", label: "Keep for" }],
      }),
    ];
    await open("notes");
    await ui.act("source-setting-depth", "change", "0");
    await ui.act("source-setting-maxAge", "change", "1y");
    await ui.act("source-setup-continue");
    expect(ui.get("source-setting-depth").props.error).toBe("Depth must be at least 1.");
    await ui.act("source-setting-depth", "change", "3");
    await ui.act("source-setup-continue");
    expect(added()).toMatchObject([{ params: { depth: "3" }, settings: { maxAge: "1y" } }]);
  });

  it("shows that it is being added until the library has it", async () => {
    let answer = (_: object): void => {};
    library.kinds = [kind("notes", "Notes")];
    library.on("POST", ADD, () => new Promise((resolve) => (answer = resolve)));
    await open("notes");
    await ui.act("source-setup-continue");
    expect(ui.page.props.title).toBe("Connect Notes");
    expect(ui.get("source-setup-progress").props.label).toBe("Adding it to your library…");
    expect(ui.find("source-setup-continue")).toBeUndefined();
    answer({});
    await ui.settle();
    expect(ui.page.props.title).toBe("Notes added");
    // The only account there is has no name worth showing.
    expect(ui.get("source-setup-added").props.title).toBe("Omnesis is reading it now");
  });

  it("says why the library refused, and tries again", async () => {
    library.kinds = [kind("notes", "Notes")];
    library.on("POST", ADD, () => {
      throw refusal(502);
    });
    await open("notes");
    await ui.act("source-setup-continue");
    expect(ui.get("source-auth-attention").props.title).toBe("Couldn’t connect Notes");
    library.on("POST", ADD, {});
    await ui.act("source-recovery-sign-in");
    expect(ui.page.props.title).toBe("Notes added");
  });

  it("waits for permission and moves on by itself once it is given", async () => {
    let status = "denied";
    library.kinds = [kind("notes", "Notes", { permissionRequirements: [{}] })];
    library.on("POST", "/admin/sources/permissions", () => ({
      status,
      requirements: [{ kind: "full-disk", summary: "Read the notes database", blocking: true }],
    }));
    await open("notes");
    await ui.act("source-setup-continue");
    expect(ui.get("collection-access-denied").props.title).toBe(
      "Allow Omnesis to read Notes on this computer",
    );
    expect(ui.text()).toContain("Read the notes database.");
    expect(ui.get("collection-access-waiting").props.label).toBe("Waiting for access…");
    status = "readable";
    await pass(ui, 10_000);
    expect(ui.page.props.title).toBe("Notes added");
  });

  it("names a source on this computer that cannot be checked, and checks again when asked", async () => {
    let answers = false;
    library.kinds = [kind("notes", "Notes", { permissionRequirements: [{}] })];
    library.on("POST", "/admin/sources/permissions", () => {
      if (!answers) throw refusal(502);
      return {
        status: "readable",
        requirements: [{ kind: "full-disk", summary: "Read the notes database", blocking: true }],
      };
    });
    await open("notes");
    await ui.act("source-setup-continue");
    expect(ui.get("collection-access-unavailable").props).toMatchObject({
      title: "Can’t check access to Notes",
      message: "Omnesis keeps checking access on this computer.",
    });
    answers = true;
    await ui.act("collection-access-retry");
    expect(ui.page.props.title).toBe("Notes added");
  });

  it("sends the owner to the other computer to give access there", async () => {
    library.devices = [computer(HERE, "Desk"), computer(THERE, "Studio")];
    library.kinds = [
      kind("notes", "Notes", {
        permissionRequirements: [{}],
        devices: [{ id: THERE, name: "Studio" }],
      }),
    ];
    library.on("POST", "/admin/sources/permissions", {
      status: "denied",
      requirements: [{ kind: "full-disk", summary: "Read the notes database", blocking: true }],
    });
    await open("notes");
    await ui.act("source-setup-continue");
    expect(ui.get("collection-access-remote").props).toMatchObject({
      title: "Allow Omnesis to read Notes on Studio",
      message:
        "Read the notes database. Give access on that computer. This page moves on by itself.",
    });
  });

  it("says when access cannot be checked in advance, and adds nothing until then", async () => {
    library.kinds = [kind("notes", "Notes", { permissionRequirements: [{}] })];
    library.on("POST", "/admin/sources/permissions", {
      status: "unsupported",
      requirements: [{ kind: "full-disk", summary: "Read the notes database", blocking: true }],
    });
    await open("notes");
    await ui.act("source-setup-continue");
    expect(ui.get("collection-access-unsupported").props.message).toBe(
      "Update Omnesis on this computer to continue.",
    );
    expect(ui.find("collection-access-try")).toBeUndefined();
    expect(added()).toEqual([]);
  });

  it("asks to wake another computer that cannot be checked", async () => {
    library.devices = [computer(HERE, "Desk"), computer(THERE, "Studio")];
    library.kinds = [
      kind("notes", "Notes", {
        permissionRequirements: [{}],
        devices: [{ id: THERE, name: "Studio" }],
      }),
    ];
    library.on("POST", "/admin/sources/permissions", () => {
      throw refusal(502);
    });
    await open("notes");
    await ui.act("source-setup-continue");
    expect(ui.get("collection-access-unavailable").props.message).toBe(
      "Make sure Studio is on and awake. Omnesis keeps checking.",
    );
    expect(ui.find("collection-access-retry")).toBeUndefined();
  });
});

describe("a source with accounts", () => {
  it("signs in with the browser and adds the account", async () => {
    library.kinds = [mail()];
    const flow = signIn(redirect());
    await open("mail");
    expect(ui.get("source-setup-continue").props.title).toBe("Sign In with Example");
    expect(ui.find("source-setup-sign-in")).toBeDefined();
    expect(ui.text()).toContain("Allow Omnesis to read Mail");
    await ui.act("source-setup-continue");
    expect(opened()).toEqual([SIGN_IN]);
    expect(ui.get("source-auth-title").props.text).toBe("Sign in to Example");
    expect(ui.text()).toContain("Sign in and approve the access Omnesis asks for.");
    expect(ui.find("source-auth-waiting")).toBeDefined();
    await ui.act("source-auth-reopen");
    expect(opened()).toHaveLength(2);
    await flow.say({
      state: "completed",
      resolvedAccountIds: ["maya@example.com"],
      resolvedNotices: [{ title: "Shared folders are not included." }],
    });
    expect(added()).toMatchObject([{ accountIds: ["maya@example.com"] }]);
    expect(ui.text()).toContain("Shared folders are not included.");
  });

  it("hands the link to the computer that collects, and opens nothing here unasked", async () => {
    library.devices = [computer(HERE, "Desk"), computer(THERE, "Studio")];
    library.kinds = [mail({ devices: [{ id: THERE, name: "Studio" }] })];
    const flow = signIn(redirect({ via: "loopback" }));
    await open("mail");
    await ui.act("source-setup-continue");
    expect(opened()).toEqual([]);
    expect(ui.get("source-auth-elsewhere").props).toMatchObject({
      kind: "attention",
      title: "Sign in on Studio",
    });
    await ui.act("source-auth-copy-link");
    expect(ui.calls).toContainEqual({ method: "copyText", params: { text: SIGN_IN } });
    // Nobody takes an address here, so there is nothing to paste.
    expect(ui.find("source-auth-paste")).toBeUndefined();
    expect(opened()).toEqual([]);
    await flow.say({ state: "completed", resolvedAccountIds: ["maya@example.com"] });
    expect(added()).toMatchObject([{ accountIds: ["maya@example.com"] }]);
  });

  it("keeps a sign-in that returns to this computer in its own browser", async () => {
    library.kinds = [mail()];
    signIn(redirect({ via: "loopback" }));
    await open("mail");
    await ui.act("source-setup-continue");
    expect(opened()).toEqual([SIGN_IN]);
    expect(ui.find("source-auth-elsewhere")).toBeUndefined();
  });

  it("takes the address of the page when another computer collects", async () => {
    library.devices = [computer(HERE, "Desk"), computer(THERE, "Studio")];
    library.kinds = [mail({ devices: [{ id: THERE, name: "Studio" }] })];
    const report = redirect({ via: "loopback" });
    signIn({ ...report, pendingChallenge: { ...report.pendingChallenge, expectsAnswer: true } });
    library.on("POST", `${FLOW}/code`, {});
    await open("mail");
    await ui.act("source-setup-continue");
    expect(ui.get("source-auth-paste").props.title).toBe("Paste it yourself");
    expect(ui.find("source-auth-answer")).toBeUndefined();
    await ui.act("source-auth-paste");
    await ui.act("source-auth-open");
    expect(opened()).toEqual([SIGN_IN]);
    expect(ui.get("source-auth-submit").props.disabled).toBe(true);
    await ui.act("source-auth-answer", "change", " http://127.0.0.1:3000/?code=abc ");
    await ui.act("source-auth-submit");
    expect(library.to("POST", `${FLOW}/code`)[0]!.body).toEqual({ code: "abc" });
  });

  it("asks for the address of an error page once the browser takes long", async () => {
    library.kinds = [mail({ acceptsAuthCode: true })];
    signIn(redirect());
    library.on("POST", `${FLOW}/code`, {});
    await open("mail");
    await ui.act("source-setup-continue");
    expect(ui.find("source-auth-answer")).toBeUndefined();
    await pass(ui, 70_000);
    expect(ui.text()).toContain("Did your browser show an error page?");
    expect(ui.text()).toContain("copy the whole address from your browser’s address bar");
    expect(ui.find("source-auth-reopen")).toBeDefined();
    expect(ui.get("source-auth-submit").props.disabled).toBe(true);
    await ui.act("source-auth-answer", "change", "http://127.0.0.1:3000/?code=abc");
    await ui.act("source-auth-submit");
    expect(library.to("POST", `${FLOW}/code`)[0]!.body).toEqual({ code: "abc" });
  });

  it("asks for a code, refuses one that looks wrong and sends it as declared", async () => {
    library.kinds = [mail()];
    signIn({
      state: "pending",
      pendingChallenge: {
        id: "c2",
        expectsAnswer: true,
        challenge: {
          kind: "code",
          title: "Enter the code we sent",
          pattern: "^\\d{6}$",
          patternHint: "Six digits.",
        },
      },
    });
    library.on("POST", `${FLOW}/answer`, {});
    await open("mail");
    await ui.act("source-setup-continue");
    await ui.act("source-auth-answer", "change", "12");
    await ui.act("source-auth-submit");
    expect(ui.get("source-auth-answer").props.error).toBe("Six digits.");
    expect(library.to("POST", `${FLOW}/answer`)).toHaveLength(0);
    await ui.act("source-auth-answer", "change", "123456");
    expect(ui.get("source-auth-answer").props.error).toBeUndefined();
    await ui.act("source-auth-submit");
    expect(library.to("POST", `${FLOW}/answer`)[0]!.body).toEqual({
      challengeId: "c2",
      answer: { code: "123456" },
    });
  });

  it("asks several questions at once, with their own kinds of answer", async () => {
    library.kinds = [mail()];
    signIn({
      state: "pending",
      pendingChallenge: {
        id: "c3",
        expectsAnswer: true,
        challenge: {
          kind: "fields",
          title: "Your server",
          fields: [
            { name: "host", label: "Server", type: "string", required: true },
            { name: "password", label: "Password", type: "secret", required: true },
            { name: "port", label: "Port", type: "number" },
          ],
          prefill: { host: "mail.example.com" },
        },
      },
    });
    library.on("POST", `${FLOW}/answer`, {});
    await open("mail");
    await ui.act("source-setup-continue");
    expect(ui.get("source-auth-answer-password").props.input).toBe("secret");
    expect(ui.get("source-auth-submit").props.disabled).toBe(true);
    await ui.act("source-auth-answer-password", "change", "invented");
    await ui.act("source-auth-answer-port", "change", "993");
    await ui.act("source-auth-submit");
    expect(library.to("POST", `${FLOW}/answer`)[0]!.body).toMatchObject({
      answer: { host: "mail.example.com", password: "invented", port: 993 },
    });
  });

  it("draws the code that a phone scans, and takes it away once it was scanned", async () => {
    library.kinds = [mail()];
    const flow = signIn({
      state: "pending",
      pendingChallenge: {
        id: "c4",
        expectsAnswer: false,
        challenge: { kind: "qr", title: "Scan with the app", data: "invented-code" },
      },
    });
    await open("mail");
    await ui.act("source-setup-continue");
    const modules = ui.get("source-auth-qr").props.modules as string[];
    expect(modules.length).toBeGreaterThanOrEqual(21);
    expect(modules.every((line) => line.length === modules.length)).toBe(true);
    await flow.say({
      state: "pending",
      pendingChallenge: {
        id: "c5",
        expectsAnswer: false,
        challenge: { kind: "wait", title: "Code scanned. Finishing the connection…" },
      },
    });
    expect(ui.find("source-auth-qr")).toBeUndefined();
    expect(ui.get("source-auth-waiting").props.label).toBe(
      "Code scanned. Finishing the connection…",
    );
  });

  it("says what to do in a step that waits, and opens its page when asked", async () => {
    library.kinds = [mail()];
    const wait = (more: object) => ({
      state: "pending",
      pendingChallenge: {
        id: "c6",
        expectsAnswer: false,
        challenge: {
          kind: "wait",
          title: "Open Example in a tab",
          instructions: "Open the inbox; the sign-in continues on its own.",
          ...more,
        },
      },
    });
    const flow = signIn(wait({ url: "https://inbox.example.com/" }));
    await open("mail");
    await ui.act("source-setup-continue");
    expect(ui.get("source-auth-waiting").props.label).toBe("Open Example in a tab");
    expect(ui.text()).toContain("Open the inbox; the sign-in continues on its own.");
    expect(opened()).toEqual([]);
    await ui.act("source-auth-browse");
    expect(opened()).toEqual(["https://inbox.example.com/"]);
    await flow.say(wait({ url: "file:///etc/hosts" }));
    expect(ui.find("source-auth-browse")).toBeUndefined();
  });

  it("offers the page that a question refers to", async () => {
    library.kinds = [mail()];
    signIn({
      state: "pending",
      pendingChallenge: {
        id: "c7",
        expectsAnswer: true,
        challenge: { kind: "code", title: "Enter the code", url: "https://code.example.com/" },
      },
    });
    await open("mail");
    await ui.act("source-setup-continue");
    await ui.act("source-auth-browse");
    expect(opened()).toEqual(["https://code.example.com/"]);
    expect(ui.find("source-auth-answer")).toBeDefined();
  });

  it("only adds the source again when that failed after the sign-in worked", async () => {
    library.kinds = [mail()];
    const flow = signIn(redirect());
    library.on("POST", ADD, () => {
      throw refusal(502);
    });
    await open("mail");
    await ui.act("source-setup-continue");
    await flow.say({ state: "completed", resolvedAccountId: "maya@example.com" });
    expect(ui.get("source-auth-attention").props.title).toBe("Couldn’t finish connecting Mail");
    library.on("POST", ADD, {});
    await ui.act("source-recovery-registration");
    expect(library.to("POST", "/admin/auth-flows")).toHaveLength(1);
    expect(added()).toHaveLength(2);
    expect(added()[1]).toMatchObject({ accountIds: ["maya@example.com"] });
    expect(ui.page.props.title).toBe("Mail added");
  });

  it("signs in anew after the owner changed what they entered", async () => {
    library.kinds = [mail({ params: [{ name: "folder", label: "Folder", type: "string" }] })];
    const flow = signIn(redirect());
    library.on("POST", ADD, () => {
      throw refusal(502);
    });
    await open("mail");
    await ui.act("source-setup-continue");
    await flow.say({ state: "completed", resolvedAccountId: "maya@example.com" });
    await ui.act("source-setup-form");
    await ui.act("source-setup-continue");
    expect(library.to("POST", "/admin/auth-flows")).toHaveLength(2);
  });

  it("opens the library’s page for a sign-in that only works inside a browser", async () => {
    library.kinds = [mail()];
    signIn({
      state: "pending",
      pendingChallenge: {
        id: "c5",
        expectsAnswer: true,
        challenge: { kind: "widget", title: "Connect" },
      },
    });
    await open("mail");
    await ui.act("source-setup-continue");
    await ui.act("source-auth-portal");
    expect(opened()).toEqual(["https://library.example.com/portal/sources/add/mail"]);
  });

  it("says why a sign-in ended, tries again, and withdraws one that is cancelled", async () => {
    library.kinds = [mail()];
    const flow = signIn(redirect());
    await open("mail");
    await ui.act("source-setup-continue");
    await flow.say({
      state: "error",
      errorDetail: { code: "expired", remedy: "The page expired. Sign in again." },
    });
    expect(ui.get("source-auth-attention").props.message).toBe("The page expired. Sign in again.");
    await flow.say(redirect());
    await ui.act("source-recovery-sign-in");
    await ui.act("source-cancel-sign-in");
    expect(library.to("POST", `${FLOW}/cancel`)).toHaveLength(1);
    expect(ui.find("source-setup-continue")).toBeDefined();
  });

  it("lists the ways beside the computer that collects", async () => {
    library.devices = [computer(HERE, "Desk"), computer(THERE, "Studio")];
    library.kinds = [mail({ devices: [{ id: THERE, name: "Studio" }] })];
    const ways = [
      { via: "gateway", address: "https://gw.example.com/oauth/callback", skip: ["localhost"] },
      { via: "loopback", address: "http://localhost:3000/", skip: ["gw"], current: true },
    ];
    signIn(redirect({ via: "loopback", ways }));
    await open("mail");
    await ui.act("source-setup-continue");
    expect(ui.get("source-auth-way-2").props).toMatchObject({
      title: "Studio",
      value: "Using this one",
    });
    await ui.act("source-auth-way-1");
    expect(library.to("POST", "/admin/auth-flows")[1]!.body).toMatchObject({
      returns: { skip: ["localhost"] },
    });
  });

  it("says that a sign-in was cancelled without blaming anyone, and tries again", async () => {
    library.kinds = [mail()];
    const flow = signIn({
      state: "error",
      errorMessage: "The token was refused",
      errorDetail: { code: "denied", remedy: "Create a new one." },
    });
    await open("mail");
    await ui.act("source-setup-continue");
    expect(ui.get("source-auth-cancelled").props).toMatchObject({
      kind: "off",
      title: "Nothing was connected",
      message: "The token was refused. Create a new one.",
    });
    await flow.say({ state: "error", errorDetail: { code: "denied" } });
    await ui.act("source-recovery-sign-in");
    expect(ui.get("source-auth-cancelled").props).toMatchObject({
      kind: "off",
      title: "Sign-in cancelled",
      message: "Nothing was connected.",
    });
    expect(ui.find("source-recovery-account")).toBeUndefined();
    await flow.say(redirect());
    await ui.act("source-recovery-sign-in");
    expect(opened()).toEqual([SIGN_IN]);
  });

  it("offers no second try the provider would end in the same way", async () => {
    library.kinds = [mail()];
    signIn({
      state: "error",
      errorDetail: { code: "unsupported", remedy: "Your provider said no." },
    });
    await open("mail");
    await ui.act("source-setup-continue");
    expect(ui.find("source-recovery-sign-in")).toBeUndefined();
    expect(ui.find("source-recovery-account")).toBeDefined();
    // Nothing was entered that could be changed, so the way back is a fresh start.
    expect(ui.get("source-setup-form").props.title).toBe("Start Over");
  });

  it("leads back to the owner’s own key when the provider refused it", async () => {
    library.kinds = [
      mail({
        credentials: {
          fileKey: "example",
          fields: [{ name: "id", label: "Client ID" }],
          wizard: GUIDE,
        },
      }),
    ];
    library.on("GET", "/admin/credentials", {
      items: [{ fileKey: "example", configured: true }],
    });
    library.on("POST", "/admin/credentials/example", {});
    const flow = signIn(KEY_REFUSED);
    await open("mail");
    await ui.act("source-setup-continue");
    await entersKeyAgain(flow);
    await flow.say({ state: "completed", resolvedAccountId: "maya@example.com" });
    expect(added()).toHaveLength(1);
  });

  it("withdraws the sign-in when its page is left, and adds nothing", async () => {
    library.kinds = [mail()];
    const flow = signIn(redirect());
    await open("mail");
    await ui.act("source-setup-continue");
    app.show("devices");
    await ui.settle();
    expect(library.to("POST", `${FLOW}/cancel`)).toHaveLength(1);
    await flow.say({ state: "completed", resolvedAccountId: "maya@example.com" });
    expect(added()).toEqual([]);
  });

  it("connects the accounts chosen among those the computer already has", async () => {
    library.kinds = [mail({ hasDiscover: true })];
    library.sources = [source("mail", { accountId: "old@example.com" })];
    library.on("POST", "/admin/sources/discover", {
      accounts: ["team@example.com", "maya@example.com", "old@example.com"],
    });
    await open("mail");
    await ui.act("source-setup-continue");
    expect(ui.find("source-account-old@example.com")).toBeUndefined();
    await ui.act("source-account-team@example.com", "change", false);
    await ui.act("source-accounts-connect");
    expect(added()).toMatchObject([{ accountIds: ["maya@example.com"] }]);
  });

  it("walks through the provider’s key, checks it and stores it before signing in", async () => {
    library.kinds = [
      mail({
        credentials: {
          fileKey: "example",
          required: true,
          fields: [
            {
              name: "id",
              label: "Client ID",
              pattern: "^id-",
              patternHint: "Looks like id-1234",
            },
            { name: "secret", label: "Client secret", secret: true },
          ],
          wizard: {
            intro: "Example needs a key of your own",
            why: "It keeps your access yours.",
            estMinutes: 3,
            steps: [
              {
                kind: "open-url",
                title: "Open the console",
                body: "Create a key.",
                url: "https://console.example.com/keys",
              },
              {
                kind: "text",
                title: "Copy it",
                body: "Enter `https://omnesis.example.com/back` there.",
              },
            ],
          },
        },
      }),
    ];
    library.on("GET", "/admin/credentials", {
      items: [{ fileKey: "example", configured: false }],
    });
    library.on("POST", "/admin/credentials/example", {});
    const flow = signIn(redirect());
    await open("mail");
    await ui.act("source-setup-continue");
    await ui.act("source-credentials-open");
    expect(opened()).toEqual(["https://console.example.com/keys"]);
    await ui.act("source-credentials-next");
    await ui.act("source-credentials-value", "copy");
    expect(ui.calls.at(-1)).toMatchObject({
      method: "copyText",
      params: { text: "https://omnesis.example.com/back" },
    });
    await ui.act("source-credentials-next");
    await ui.act("source-credentials-id", "change", "wrong");
    await ui.act("source-credentials-connect");
    expect(ui.get("source-credentials-id").props.error).toBe(
      "This doesn’t look like the client ID. Looks like id-1234. Copy it again.",
    );
    expect(ui.text()).toContain("Omnesis keeps them on this computer.");
    expect(ui.get("source-credentials-secret").props.error).toBe("Enter the client secret.");
    await ui.act("source-credentials-id", "change", "id-1");
    await ui.act("source-credentials-secret", "change", "invented");
    await ui.act("source-credentials-connect");
    expect(library.to("POST", "/admin/credentials/example")[0]!.body).toEqual({
      deviceId: HERE,
      fields: { id: "id-1", secret: "invented" },
    });
    await flow.say({ state: "completed", resolvedAccountId: "maya@example.com" });
    expect(added()).toHaveLength(1);
  });

  it("leads to Settings when the provider needs an address the library does not have", async () => {
    library.kinds = [
      mail({
        credentials: {
          fileKey: "example",
          required: true,
          fields: [{ name: "origin", label: "Origin", default: "{gatewayOrigin}" }],
          wizard: GUIDE,
        },
      }),
    ];
    library.on("GET", "/admin/credentials", { items: [{ fileKey: "example", configured: false }] });
    library.on("GET", "/admin/config", { config: {} });
    library.on("GET", "/admin/cloud-relay", { account: { linked: false } });
    await open("mail");
    await ui.act("source-setup-continue");
    expect(ui.get("source-setup-error").props.message).toContain("Connect your Omnesis account");
    await ui.act("source-recovery-settings");
    expect(ui.page.props.title).toBe("Settings");
  });

  it("lets the owner choose the domain a provider sends the browser back to", async () => {
    library.kinds = [
      mail({
        credentials: {
          fileKey: "example",
          required: true,
          fields: [
            { name: "id", label: "Client ID" },
            {
              name: "domain",
              label: "Callback domain",
              required: false,
              hidden: true,
              default: "omnesis.example.com",
              options: [
                { value: "omnesis.example.com", label: "omnesis.example.com (your gateway)" },
                { value: "signin.example.com", label: "signin.example.com (the sign-in page)" },
              ],
            },
          ],
          wizard: {
            intro: "Example needs a key of your own",
            why: "It keeps your access yours.",
            estMinutes: 3,
            steps: [
              {
                kind: "text",
                title: "Register",
                body: "Enter `omnesis.example.com`.",
                choose: "domain",
              },
            ],
          },
        },
      }),
    ];
    library.on("GET", "/admin/credentials", {
      items: [{ fileKey: "example", configured: false }],
    });
    library.on("POST", "/admin/credentials/example", {});
    signIn(redirect());
    await open("mail");
    await ui.act("source-setup-continue");
    expect(ui.get("source-credentials-choice").props.value).toBe("omnesis.example.com");
    await ui.act("source-credentials-choice", "change", "signin.example.com");
    expect(ui.text()).toContain('{"code":true,"text":"signin.example.com"}');
    await ui.act("source-credentials-next");
    expect(ui.find("source-credentials-choice")).toBeUndefined();
    await ui.act("source-credentials-id", "change", "id-1");
    await ui.act("source-credentials-connect");
    expect(library.to("POST", "/admin/credentials/example")[0]!.body).toEqual({
      deviceId: HERE,
      fields: { id: "id-1", domain: "signin.example.com" },
    });
  });

  it("sends no address nobody was asked to register when only the key is entered again", async () => {
    library.kinds = [
      mail({
        credentials: {
          fileKey: "example",
          required: true,
          fields: [
            { name: "id", label: "Client ID" },
            {
              name: "addresses",
              label: "Addresses",
              hidden: true,
              default: "http://localhost:1/cb",
            },
          ],
          wizard: GUIDE,
        },
      }),
    ];
    library.on("GET", "/admin/credentials", { items: [{ fileKey: "example", configured: true }] });
    library.on("POST", "/admin/credentials/example", {});
    signIn({ state: "error", errorDetail: { code: "credential-rejected" } });
    await open("mail");
    await ui.act("source-setup-continue");
    await ui.act("source-recovery-credentials");
    await ui.act("source-credentials-id", "change", "id-1");
    await ui.act("source-credentials-connect");
    expect(library.to("POST", "/admin/credentials/example")[0]!.body).toEqual({
      deviceId: HERE,
      fields: { id: "id-1" },
    });
  });
});

it("gives each value of a step its own line to copy it from", async () => {
  const address = "https://signin.example.com/return";
  library.kinds = [
    mail({
      credentials: {
        fileKey: "example",
        fields: [{ name: "id", label: "Client ID" }],
        required: true,
        wizard: {
          ...GUIDE,
          steps: [
            {
              kind: "text",
              title: "Register",
              body: `Enter these:\n  • \`${address}\`\n  • Home page: \`https://example.com\`\n\nThen save.`,
            },
          ],
        },
      },
    }),
  ];
  library.on("GET", "/admin/credentials", { items: [{ fileKey: "example", configured: false }] });
  await open("mail");
  await ui.act("source-setup-continue");
  const step = ui.get("source-credentials-step").slots.get("children")!;
  const values = step.filter((node) => node.kind === "code").map(({ props }) => props);
  expect(values).toEqual([
    { text: address, copyable: true, wrap: true },
    { text: "https://example.com", copyable: true, wrap: true },
  ]);
});

describe("an account that is already in the library", () => {
  const ways = async (more: object): Promise<void> => {
    library.devices.push(computer(THERE, "Studio"));
    library.kinds = [kind("notes", "Notes")];
    library.sources = [source("notes", { deviceId: THERE, ...more })];
    await open("notes");
    await ui.act("source-setup-continue");
  };

  it("is collected here too when several computers may", async () => {
    library.on("POST", "/admin/sources/notes:local/members", {});
    await ways({ multiDeviceMode: "replicated", members: [THERE] });
    expect(library.to("POST", "/admin/sources/notes:local/members")[0]!.body).toEqual({
      deviceId: HERE,
    });
    expect(added()).toEqual([]);
  });

  it.each([
    { members: [THERE], names: undefined },
    { members: [THERE, HERE], names: "notes:local" },
  ])("checks access as a source of this computer only when it is one: $names", async (known) => {
    library.devices.push(computer(THERE, "Studio"));
    library.kinds = [kind("notes", "Notes", { permissionRequirements: [{}] })];
    library.sources = [
      source("notes", { deviceId: THERE, multiDeviceMode: "replicated", members: known.members }),
    ];
    library.on("POST", "/admin/sources/permissions", {
      status: "readable",
      requirements: [{ kind: "selected-folder", summary: "Read the folder", blocking: true }],
    });
    library.on("POST", "/admin/sources/notes:local/members", {});
    await open("notes");
    await ui.act("source-setup-continue");
    const asked = library.to("POST", "/admin/sources/permissions").at(-1)!.body;
    expect((asked as { sourceId?: string }).sourceId).toBe(known.names);
  });

  it("gives a source that may still be loading time before saying it cannot be checked", async () => {
    let status = "unavailable";
    library.kinds = [kind("notes", "Notes", { permissionRequirements: [{}] })];
    library.sources = [source("notes", { deviceId: HERE })];
    library.on("POST", "/admin/sources/permissions", ({ body }) => ({
      status: (body as { sourceId?: string }).sourceId === undefined ? "readable" : status,
      requirements: [{ kind: "full-disk", summary: "Read the notes database", blocking: true }],
    }));
    await open("notes");
    await ui.act("source-setup-continue");
    expect(ui.find("collection-access-checking")).toBeDefined();
    await pass(ui, 9_000);
    expect(ui.find("collection-access-checking")).toBeDefined();
    await pass(ui, 9_000);
    expect(ui.find("collection-access-unavailable")).toBeDefined();
    status = "denied";
    await pass(ui, 4_000);
    expect(ui.find("collection-access-denied")).toBeDefined();
  });

  it("moves here only after the owner agrees, against the version they saw", async () => {
    library.on("GET", "/admin/sources/notes:local", () => ({
      source: library.sources[0],
      revision: "r3",
    }));
    library.on("PATCH", "/admin/sources/notes:local", {});
    await ways({});
    expect(ui.page.props.title).toMatch(/^Move .+ to this computer\?$/);
    expect(library.to("PATCH", "/admin/sources/notes:local")).toEqual([]);
    await ui.act("source-move-confirm");
    expect(library.to("PATCH", "/admin/sources/notes:local")[0]!.body).toEqual({
      deviceId: HERE,
      expectedRevision: "r3",
    });
  });

  it("keeps a paused source paused when it moves", async () => {
    library.on("GET", "/admin/sources/notes:local", () => ({
      source: library.sources[0],
      revision: "r3",
    }));
    library.on("PATCH", "/admin/sources/notes:local", {});
    await ways({ enabled: false });
    expect(ui.find("source-move-paused")).toBeDefined();
    await ui.act("source-move-confirm");
    expect(ui.get("source-setup-added").props).toMatchObject({
      kind: "paused",
      title: "Still paused",
    });
  });

  it("goes on at once with a source that no computer collected any more", async () => {
    library.on("GET", "/admin/sources/notes:local", () => ({
      source: library.sources[0],
      revision: "r3",
    }));
    library.on("PATCH", "/admin/sources/notes:local", {});
    await ways({ archived: true, enabled: false });
    expect(library.to("PATCH", "/admin/sources/notes:local")[0]!.body).toEqual({
      deviceId: HERE,
      expectedRevision: "r3",
      enabled: true,
    });
    expect(ui.get("source-setup-added").props.title).toBe("Collecting now");
  });

  it("resumes when it was only paused", async () => {
    library.on("PATCH", "/admin/sources/notes:local", {});
    await ways({ deviceId: HERE, enabled: false });
    expect(library.to("PATCH", "/admin/sources/notes:local")[0]!.body).toEqual({ enabled: true });
  });
});

describe("an account that is added again with a new sign-in", () => {
  const addAgain = async (more: object): Promise<void> => {
    library.kinds = [mail()];
    library.sources = [source("mail", { accountId: "maya@example.com", ...more })];
    const flow = signIn(redirect());
    library.on("POST", "/admin/sources/reauth-finalize", {});
    await open("mail");
    await ui.act("source-setup-continue");
    await flow.say({ state: "completed", resolvedAccountId: "maya@example.com" });
  };

  it("goes on with the new sign-in where it is collected already", async () => {
    await addAgain({});
    expect(library.to("POST", "/admin/sources/reauth-finalize")[0]!.body).toMatchObject({
      deviceId: HERE,
      accountId: "maya@example.com",
      sourceType: "mail",
    });
    expect(added()).toEqual([]);
    expect(ui.page.props.title).toBe("Mail is connected");
    expect(ui.get("source-setup-added").props).toMatchObject({
      title: "maya@example.com was already connected",
      message: "Its sign-in was renewed.",
    });
  });

  it("only resumes when it was paused", async () => {
    library.on("PATCH", "/admin/sources/mail:maya@example.com", {});
    await addAgain({ enabled: false });
    expect(library.to("PATCH", "/admin/sources/mail:maya@example.com")[0]!.body).toEqual({
      enabled: true,
    });
    expect(library.to("POST", "/admin/sources/reauth-finalize")).toEqual([]);
  });
});

describe("signing in again", () => {
  const again = async (
    health: object = { state: "needs-auth" },
    beforeClick?: () => void,
    more: object = {},
  ): Promise<void> => {
    library.kinds = [
      kind("mail", "Mail", {
        hasAuthFlow: true,
        provider: { id: "example", name: "Example" },
        ...more,
      }),
    ];
    library.sources = [source("mail", { accountId: "maya@example.com" })];
    library.health = [{ sourceId: "mail:maya@example.com", ...health }];
    library.on("POST", "/admin/sources/reauth-finalize", {});
    ({ app, ui } = await openTestApp(collectingState));
    app.show("sources");
    await ui.settle();
    expect(ui.text()).not.toContain("omnesis sources");
    beforeClick?.();
    await ui.act(`source-reauth-mail:maya@example.com-${HERE}`);
  };

  const command = "Run `omnesis sources reauth invented:<account>` on the collector.";
  const notice = { kind: "error", severity: "error", title: "Collection stopped" };
  it.each([
    { errorMessage: "Run 'omnesis sources reauth invented:other' and scan a new code." },
    { errorMessage: command },
    { notices: [{ ...notice, detail: command }] },
    { notices: [{ ...notice, steps: ["Reconnect with: omnesis sources reauth invented:other"] }] },
    { notices: [{ ...notice, kind: "needs-auth" }] },
    { remediation: { summary: "Unlinked", steps: [command] } },
  ])("opens pairing for the registered account from a legacy error %#", async (report) => {
    signIn({ state: "pending", qrData: "invented-code" });
    await again({ state: "error", ...report });
    expect(library.to("POST", "/admin/auth-flows")[0]?.body).toMatchObject({
      deviceId: HERE,
      accountId: "maya@example.com",
    });
    expect(ui.get("source-auth-qr").props.modules).toBeDefined();
    expect(added()).toEqual([]);
  });

  it("refuses to start sign-in if the reporting computer has left the source", async () => {
    signIn(redirect());
    await again({ state: "error", errorMessage: command }, () => {
      library.sources = [source("mail", { accountId: "maya@example.com", deviceId: THERE })];
    });
    expect(library.to("POST", "/admin/auth-flows")).toEqual([]);
    expect(ui.text()).toContain("couldn’t confirm");
  });

  it("keeps terminal instructions out of a refused sign-in", async () => {
    signIn({ state: "error", errorDetail: { code: "denied", remedy: command } });
    await again();
    expect(ui.get("source-auth-cancelled").props.message).toBe(
      "Sign in again to resume collection.",
    );
  });

  it("starts at once and restores every source of the account", async () => {
    const flow = signIn(redirect());
    await again();
    const [start] = library.to("POST", "/admin/auth-flows") as StubRequest[];
    expect(start!.body).toMatchObject({ accountId: "maya@example.com", deviceId: HERE });
    await flow.say({ state: "completed", resolvedAccountId: "maya@example.com" });
    expect(library.to("POST", "/admin/sources/reauth-finalize")[0]!.body).toEqual({
      deviceId: HERE,
      providerType: "example",
      accountId: "maya@example.com",
      sourceType: "mail",
    });
  });

  it("leads back to a key the provider refused, and signs in with the new one", async () => {
    library.on("POST", "/admin/credentials/example", {});
    const flow = signIn(KEY_REFUSED);
    await again(undefined, undefined, {
      credentials: {
        fileKey: "example",
        fields: [{ name: "id", label: "Client ID" }],
        wizard: GUIDE,
      },
    });
    await entersKeyAgain(flow);
    await flow.say({ state: "completed", resolvedAccountId: "maya@example.com" });
    expect(library.to("POST", "/admin/sources/reauth-finalize")).toHaveLength(1);
  });

  it("offers nothing that could not help once the provider refused for good", async () => {
    signIn({
      state: "error",
      errorDetail: { code: "unsupported", remedy: "Your provider said no." },
    });
    await again();
    expect(ui.get("source-auth-attention").props.message).toBe("Your provider said no.");
    for (const way of ["sign-in", "account", "credentials", "registration"]) {
      expect(ui.find(`source-recovery-${way}`)).toBeUndefined();
    }
    expect(ui.find("source-setup-form")).toBeUndefined();
    expect(ui.get("source-setup-cancel").props.title).toBe("Cancel Sign-In");
    await ui.act("source-setup-cancel");
    expect(ui.find("source-setup-cancel")).toBeUndefined();
  });

  it("refuses another account without touching the source", async () => {
    const flow = signIn(redirect());
    await again();
    await flow.say({ state: "completed", resolvedAccountId: "other@example.com" });
    expect(ui.get("source-auth-attention").props.message).toContain("a different account");
    expect(library.to("POST", "/admin/sources/reauth-finalize")).toEqual([]);
    await flow.say(redirect());
    await ui.act("source-recovery-sign-in");
    expect(library.to("POST", "/admin/auth-flows")).toHaveLength(2);
  });

  const mismatch = {
    state: "error",
    errorDetail: { code: "identity-mismatch", remedy: "Sign in to the account being renewed." },
  };

  it("offers the sign-in again when the provider signed in another account", async () => {
    const flow = signIn(mismatch);
    await again();
    expect(ui.get("source-auth-attention").props.message).toBe(
      "Sign in to the account being renewed.",
    );
    expect(ui.get("source-setup-cancel").props.title).toBe("Cancel Sign-In");
    await flow.say(redirect());
    await ui.act("source-recovery-sign-in");
    expect(library.to("POST", "/admin/auth-flows")).toHaveLength(2);
  });

  it("asks for another access key when the key belongs to another account", async () => {
    signIn(mismatch);
    await again(undefined, undefined, {
      credentials: {
        fileKey: "example",
        required: true,
        perAccount: true,
        fields: [{ name: "id", label: "Client ID" }],
      },
    });
    expect(ui.find("source-recovery-sign-in")).toBeUndefined();
    expect(ui.get("source-recovery-credentials")).toBeDefined();
  });

  it("only restores the source again when that failed after the sign-in worked", async () => {
    const flow = signIn(redirect());
    await again();
    library.on("POST", "/admin/sources/reauth-finalize", () => {
      throw refusal(502);
    });
    await flow.say({ state: "completed", resolvedAccountId: "maya@example.com" });
    library.on("POST", "/admin/sources/reauth-finalize", {});
    await ui.act("source-recovery-registration");
    expect(library.to("POST", "/admin/auth-flows")).toHaveLength(1);
    expect(library.to("POST", "/admin/sources/reauth-finalize")).toHaveLength(2);
    expect(ui.find("source-setup-added")).toBeDefined();
  });

  it("leads to the library’s list of sources for a sign-in that only works in a browser", async () => {
    signIn({ state: "awaiting-user", widget: { kind: "example", payload: {} } });
    await again();
    expect(ui.get("source-auth-browser").props.message).toContain(
      "Sign in again on your library’s page",
    );
    await ui.act("source-auth-portal");
    expect(opened()).toEqual(["https://library.example.com/portal/sources"]);
  });
});

describe("a source that an app or the browser sends", () => {
  it("shows its guide and pairs the extension on the same page", async () => {
    library.kinds = [
      kind("pages", "Web pages", {
        pushBased: true,
        setupGuideContent: {
          version: 1,
          title: "Install the extension",
          paragraphs: ["Add it to your browser."],
          links: [{ label: "Install", url: "https://extension.example.com/" }],
          pairing: { deviceKind: "browser", label: "Pair it" },
        },
      }),
    ];
    library.on("GET", "/admin/cloud-relay", { enabled: false });
    library.on("POST", "/admin/devices/pair", {
      pairingCode: "ABCD-1234",
      expiresAt: Date.now() + 600_000,
    });
    library.on("DELETE", "/admin/devices/pair", {});
    await open("pages");
    await ui.act("source-guide-link-0");
    expect(opened()).toEqual(["https://extension.example.com/"]);
    await ui.act("inline-pairing-create");
    expect(library.to("POST", "/admin/devices/pair")[0]!.body).toEqual({ kind: "browser" });
    expect(ui.text()).toContain("ABCD-1234");
    expect(ui.text()).toContain("https://library.example.com");
  });

  it("shows how to set up a phone app, with what to know and a code to pair it", async () => {
    library.kinds = [
      kind("steps", "Steps", {
        pushBased: true,
        setupGuideContent: {
          version: 1,
          title: "Install the phone app",
          paragraphs: ["Your phone sends its steps by itself."],
          note: "It can only add what it collects.",
          links: [{ label: "Get the app", url: "https://app.example.com/" }],
          pairing: { deviceKind: "android", label: "Connect the phone" },
        },
      }),
    ];
    await open("steps");
    expect(ui.get("source-guide-title").props.text).toBe("Install the phone app");
    expect(ui.text()).toContain("It can only add what it collects.");
    expect(ui.get("source-guide-link-0").props.style).toBe("suggested");
    expect(ui.get("source-guide-link-0").props.title).toBe("Get the App");
    expect(ui.get("source-guide-pairing").props.text).toBe("Connect the phone");
    expect(ui.text()).toContain("The code works once, for a few minutes.");
    expect(ui.find("inline-pairing-create")).toBeDefined();
  });

  it("sends the owner to the library’s page when an older library names a guide without its text", async () => {
    library.kinds = [kind("pages", "Web pages", { pushBased: true, setupGuide: "browser" })];
    await open("pages");
    expect(ui.get("source-guide-unavailable").props.title).toBe("Set this up from your browser");
    await ui.act("source-guide-portal");
    expect(opened()).toEqual(["https://library.example.com/portal/sources/add/pages"]);
  });

  it("sends the owner to the library’s page when the guide is not one to show", async () => {
    library.kinds = [
      kind("pages", "Web pages", {
        setupGuideContent: {
          version: 1,
          title: "Install",
          paragraphs: ["Do."],
          links: [{ label: "Install", url: "http://insecure.example.com/" }],
        },
      }),
    ];
    await open("pages");
    await ui.act("source-guide-portal");
    expect(opened()).toEqual(["https://library.example.com/portal/sources/add/pages"]);
  });
});
