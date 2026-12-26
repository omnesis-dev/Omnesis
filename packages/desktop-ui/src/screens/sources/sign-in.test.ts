// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { once } from "node:events";
import { createServer, get, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import {
  collectingState,
  CollectingLibrary,
  computer,
  HERE,
  kind,
  source,
  THERE,
} from "../../testing/collecting-library.js";
import { refusal } from "../../testing/library-stub.js";
import { pass, stopClock } from "../../testing/timers.js";
import { showAddSource } from "../links.js";
import type { AddressInfo } from "node:net";
import type { App } from "../../app/app.js";

vi.mock("node:timers/promises", () => import("../../testing/timers.js"));

const FLOW = "/admin/auth-flows/f1";
const ACCOUNT = "maya@example.com";

let library: CollectingLibrary;
let app: App;
let ui: TestApplication;
let port: number;
let report: Record<string, unknown>;
const servers: Server[] = [];

async function hold(at: number, body = ""): Promise<Server> {
  const server = createServer((_request, response) => response.end(body));
  servers.push(server);
  server.listen(at, "127.0.0.1");
  await once(server, "listening");
  return server;
}

async function release(server: Server): Promise<void> {
  server.close();
  await once(server, "close");
}

const isFree = async (): Promise<boolean> => {
  try {
    await release(await hold(port));
    return true;
  } catch {
    return false;
  }
};

/** Lets real connections happen while the page's clock stands still. */
async function until(what: string, holds: () => boolean): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!holds()) {
    if (performance.now() > deadline) throw new Error(`Still waiting for ${what}.`);
    await ui.settle();
  }
}

/** The browser, at the address the provider sent it to. */
function browse(target: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    get(
      { host: "127.0.0.1", port, path: target, headers: { host: `localhost:${port}` } },
      (response) => {
        let body = "";
        response.setEncoding("utf8").on("data", (chunk: string) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      },
    ).on("error", reject);
  });
}

const page = (state = "s1"): string => {
  const url = new URL("https://signin.example.com/authorize");
  url.searchParams.set("redirect_uri", `http://localhost:${port}/callback`);
  url.searchParams.set("state", state);
  return url.href;
};

const redirect = (state?: string) => ({
  state: "awaiting-user",
  pendingChallenge: {
    id: "c1",
    expectsAnswer: true,
    challenge: {
      kind: "redirect",
      title: "Sign in to Mail",
      url: page(state),
      via: "loopback",
      catchable: true,
    },
  },
});

const finished = { state: "completed", resolvedAccountIds: [ACCOUNT] };
const opened = () =>
  ui.calls.filter(({ method }) => method === "openUrl").map(({ params }) => params.url);
const presented = () => ui.calls.filter(({ method }) => method === "presentWindow").length;

async function say(next: Record<string, unknown>): Promise<void> {
  report = next;
  await pass(ui, 1_000);
}

async function connect(): Promise<void> {
  ({ app, ui } = await openTestApp(collectingState));
  showAddSource(app, "mail");
  await ui.settle();
  await ui.act("source-setup-continue");
}

beforeEach(async () => {
  const server = await hold(0);
  ({ port } = server.address() as AddressInfo);
  await release(server);
  stopClock();
  report = redirect();
  library = new CollectingLibrary();
  library.devices = [computer(HERE, "Desk"), computer(THERE, "Studio")];
  library.kinds = [
    kind("mail", "Mail", {
      hasAuthFlow: true,
      acceptsAuthCode: true,
      provider: { id: "example", name: "Example" },
      devices: [{ id: THERE, name: "Studio" }],
    }),
  ];
  library.on("POST", "/admin/sources/add", {});
  library.on("POST", "/admin/sources/reauth-finalize", {});
  library.on("POST", "/admin/auth-flows", { flowId: "f1" });
  library.on("GET", FLOW, () => report);
  library.on("POST", `${FLOW}/code`, {});
  library.on("POST", `${FLOW}/cancel`, {});
});

afterEach(async () => {
  await app.close();
  library.restore();
  vi.useRealTimers();
  for (const server of servers.splice(0)) server.close();
});

describe("a sign-in for another computer, in this computer’s browser", () => {
  it("comes back by itself, and ignores what is not its own", async () => {
    await connect();
    await until("the browser", () => opened().length === 1);
    expect(opened()).toEqual([page()]);
    expect(ui.find("source-auth-elsewhere")).toBeUndefined();
    expect(ui.find("source-auth-answer")).toBeUndefined();

    expect((await browse("/favicon.ico")).status).toBe(404);
    expect((await browse("/callback?code=other&state=s2")).status).toBe(404);
    expect(library.to("POST", `${FLOW}/code`)).toEqual([]);

    const answer = await browse("/callback?code=4%2Fabc&scope=mail.read&state=s1");
    expect(answer).toMatchObject({ status: 200, body: expect.stringContaining("close this page") });
    await until("the code", () => library.to("POST", `${FLOW}/code`).length === 1);
    expect(library.to("POST", `${FLOW}/code`)[0]!.body).toEqual({
      code: "4/abc",
      scope: "mail.read",
    });
    expect(presented()).toBe(1);
    expect(ui.get("source-auth-waiting").props.label).toBe("Finishing the sign-in…");
    expect(await isFree()).toBe(true);

    await say(finished);
    expect(library.to("POST", "/admin/sources/add")[0]!.body).toMatchObject({
      deviceId: THERE,
      accountIds: [ACCOUNT],
    });
  });

  it.each([false, undefined])(
    "is handed to that computer unless the library lets it come back: %s",
    async (catchable) => {
      const asked = redirect();
      report = {
        ...asked,
        pendingChallenge: {
          ...asked.pendingChallenge,
          challenge: { ...asked.pendingChallenge.challenge, catchable },
        },
      };
      await connect();
      await pass(ui, 1_000);
      expect(opened()).toEqual([]);
      expect(ui.find("source-auth-elsewhere")).toBeDefined();
      expect(await isFree()).toBe(true);
    },
  );

  it("listens before the browser opens", async () => {
    let answered = 0;
    ({ app, ui } = await openTestApp(collectingState));
    const call = app.call.bind(app);
    let checked: Promise<void> | undefined;
    vi.spyOn(app, "call").mockImplementation((method, params) => {
      if (method === "openUrl") {
        checked = browse("/favicon.ico").then(({ status }) => void (answered = status));
      }
      return call(method, params);
    });
    showAddSource(app, "mail");
    await ui.settle();
    await ui.act("source-setup-continue");
    await until("the browser", () => checked !== undefined);
    await checked;
    expect(answered).toBe(404);
  });

  it("says that it was declined, and listens again for the next try", async () => {
    await connect();
    await until("the browser", () => opened().length === 1);
    expect((await browse("/callback?error=access_denied&state=s1")).status).toBe(200);
    await until("the answer", () => ui.find("source-auth-attention") !== undefined);
    expect(ui.get("source-auth-attention").props.message).toBe(
      "You declined it, so nothing was connected.",
    );
    expect(library.to("POST", `${FLOW}/cancel`).map(({ body }) => body)).toEqual([
      { reason: "denied" },
    ]);
    expect(presented()).toBe(1);

    report = redirect("s3");
    await ui.act("source-recovery-sign-in");
    await until("the browser again", () => opened().length === 2);
    expect((await browse("/callback?code=late&state=s1")).status).toBe(404);
    await browse("/callback?code=abc&state=s3");
    await until("the code", () => library.to("POST", `${FLOW}/code`).length === 1);
  });

  it("opens the browser and offers the address when something holds it", async () => {
    await hold(port, "the program that collects");
    await connect();
    await until("the browser", () => opened().length === 1);
    expect((await browse("/callback?code=abc&state=s1")).body).toBe("the program that collects");
    expect(library.to("POST", `${FLOW}/code`)).toEqual([]);
    expect(ui.get("source-auth-answer")).toBeDefined();
    await say(finished);
    expect(library.to("POST", "/admin/sources/add")).toHaveLength(1);
  });

  it("frees the address when the sign-in is cancelled or its page is left", async () => {
    await connect();
    await until("the browser", () => opened().length === 1);
    expect(await isFree()).toBe(false);
    await ui.act("source-cancel-sign-in");
    expect(await isFree()).toBe(true);

    await ui.act("source-setup-continue");
    await until("the browser again", () => opened().length === 2);
    app.show("devices");
    await ui.settle();
    expect(await isFree()).toBe(true);
  });

  it("keeps the code until the library can take it", async () => {
    let failures = 2;
    library.on("POST", `${FLOW}/code`, () => {
      if (failures-- > 0) throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
      return {};
    });
    await connect();
    await until("the browser", () => opened().length === 1);
    await browse("/callback?code=abc&state=s1");
    await until("the first try", () => library.to("POST", `${FLOW}/code`).length === 1);
    await pass(ui, 1_000);
    await pass(ui, 2_000);
    expect(library.to("POST", `${FLOW}/code`).map(({ body }) => body)).toEqual(
      Array.from({ length: 3 }, () => ({ code: "abc" })),
    );
    await say(finished);
    expect(library.to("POST", "/admin/sources/add")).toHaveLength(1);
  });

  it("takes an answer that says the code arrived already for success", async () => {
    library.on("POST", `${FLOW}/code`, () => {
      throw refusal(409);
    });
    await connect();
    await until("the browser", () => opened().length === 1);
    await browse("/callback?code=abc&state=s1");
    await until("the code", () => library.to("POST", `${FLOW}/code`).length === 1);
    await pass(ui, 10_000);
    expect(library.to("POST", `${FLOW}/code`)).toHaveLength(1);
    expect(ui.find("source-auth-refused")).toBeUndefined();
  });

  it("still takes the address of the page, which is one step away", async () => {
    await connect();
    await until("the browser", () => opened().length === 1);
    await ui.act("source-auth-help", "toggle", true);
    const paste = async (query: string) => {
      await ui.act("source-auth-answer", "change", ` http://localhost:${port}/callback?${query} `);
      await ui.act("source-auth-submit");
    };
    await paste("code=abc&state=s2");
    expect(ui.get("source-auth-refused").props.title).toContain("isn’t the address");
    expect(library.to("POST", `${FLOW}/code`)).toEqual([]);

    await paste("code=4%2Fabc&scope=mail.read&state=s1");
    expect(library.to("POST", `${FLOW}/code`)[0]!.body).toEqual({
      code: "4/abc",
      scope: "mail.read",
    });
  });

  it("reads a pasted refusal as one", async () => {
    await connect();
    await until("the browser", () => opened().length === 1);
    await ui.act("source-auth-help", "toggle", true);
    await ui.act(
      "source-auth-answer",
      "change",
      `http://localhost:${port}/callback?error=access_denied&state=s1`,
    );
    await ui.act("source-auth-submit");
    await until("the answer", () => ui.find("source-auth-attention") !== undefined);
    expect(library.to("POST", `${FLOW}/code`)).toEqual([]);
    expect(await isFree()).toBe(true);
  });

  it("comes back when an account is signed in again", async () => {
    library.sources = [source("mail", { accountId: ACCOUNT, deviceId: THERE })];
    library.health = [{ sourceId: `mail:${ACCOUNT}`, state: "needs-auth" }];
    ({ app, ui } = await openTestApp(collectingState));
    app.show("sources");
    await ui.settle();
    await ui.act(`source-reauth-mail:${ACCOUNT}-${THERE}`);
    await until("the browser", () => opened().length === 1);
    await browse("/callback?code=abc&state=s1");
    await until("the code", () => library.to("POST", `${FLOW}/code`).length === 1);
    await say(finished);
    expect(library.to("POST", "/admin/sources/reauth-finalize")).toHaveLength(1);
  });
});

describe("another way for the sign-in to come back", () => {
  const PAGE = "https://signin.example.com/return";
  const authorize = (redirectUri: string) =>
    `https://provider.example.com/authorize?${new URLSearchParams({ redirect_uri: redirectUri, state: "f1" })}`;
  const ask = (challenge: Record<string, unknown>) => ({
    state: "awaiting-user",
    pendingChallenge: {
      id: `c-${String(challenge.via)}`,
      expectsAnswer: true,
      challenge: { kind: "redirect", title: "Sign in to Mail", catchable: true, ...challenge },
    },
  });
  const viaGateway = (otherWay?: string[]) =>
    ask({ via: "gateway", url: authorize("https://gw.example.com/oauth/callback"), otherWay });
  const viaPage = ask({ via: "page", page: PAGE, url: authorize(PAGE) });
  const begun = () =>
    library
      .to("POST", "/admin/auth-flows")
      .map(({ body }) => (body as { returns: object }).returns);

  it("goes on by itself when another program holds the localhost address", async () => {
    await hold(port, "something else");
    const first = redirect();
    report = {
      ...first,
      pendingChallenge: {
        ...first.pendingChallenge,
        challenge: { ...first.pendingChallenge.challenge, otherWay: ["localhost"] },
      },
    };
    library.on("POST", "/admin/auth-flows", ({ body }) => {
      if ((body as { returns: { skip?: string[] } }).returns.skip) report = viaGateway();
      return { flowId: "f1" };
    });
    await connect();
    await until("the browser", () => opened().length === 1);
    expect(opened()).toEqual([authorize("https://gw.example.com/oauth/callback")]);
    expect(begun()).toMatchObject([{ localhost: "caught" }, { skip: ["localhost"] }]);
    expect(library.to("POST", `${FLOW}/cancel`)).toHaveLength(1);
    await say(finished);
    expect(library.to("POST", "/admin/sources/add")).toHaveLength(1);
  });

  it("is one step away when the page did not open", async () => {
    report = viaGateway(["gateway"]);
    await connect();
    await until("the browser", () => opened().length === 1);
    expect(ui.find("source-auth-other-way")).toBeUndefined();
    await ui.act("source-auth-help", "toggle", true);
    report = viaPage;
    await ui.act("source-auth-other-way");
    await until("the browser again", () => opened().length === 2);
    const start = new URL(opened()[1] as string);
    expect(start.origin + start.pathname).toBe("https://signin.example.com/start");
    const carried = new URLSearchParams(start.hash.slice(1));
    expect(carried.get("next")).toBe(authorize(PAGE));
    expect(carried.get("to")).toBe(new URL(app.library.api.webPage("/")).origin);
    expect(begun()[1]).toMatchObject({ skip: ["gateway"] });
    await ui.act("source-auth-help", "toggle", true);
    expect(ui.find("source-auth-other-way")).toBeUndefined();
    await say(finished);
    expect(library.to("POST", "/admin/sources/add")).toHaveLength(1);
  });
});

it("leaves the address alone when this computer collects", async () => {
  library.kinds = [{ ...library.kinds[0]!, devices: [{ id: HERE, name: "Desk" }] }];
  await connect();
  expect(opened()).toEqual([page()]);
  expect(await isFree()).toBe(true);
});
