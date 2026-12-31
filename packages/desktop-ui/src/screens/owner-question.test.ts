// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Screen } from "../app/navigator.js";
import { OwnerQuestion, typedOwner } from "../library/owner-question.js";
import { ui as nodes, type UiNode } from "../runtime/element.js";
import { openTestApp, type TestApplication } from "../testing/harness.js";
import { AgentLibrary } from "../testing/agent-library.js";
import { readyState, refusal } from "../testing/library-stub.js";
import { ownerQuestionCard } from "./owner-question.js";
import type { App } from "../app/app.js";

class Host extends Screen {
  readonly question: OwnerQuestion;
  constructor(private readonly app: App) {
    super();
    this.question = this.adopt(new OwnerQuestion(app));
    void this.question.load();
  }
  render(): UiNode {
    return nodes.page({ title: "People" }, ownerQuestionCard(this.app, this.question));
  }
}

let library: AgentLibrary;
let app: App;
let ui: TestApplication;
let host: Host;

const open = async (): Promise<void> => {
  ({ app, ui } = await openTestApp(readyState));
  host = new Host(app);
  app.nav.push(host);
  await ui.settle();
};

beforeEach(() => {
  library = new AgentLibrary();
  library.on("GET", "/people/stats", { selfDetected: false });
  library.on("GET", "/admin/self/candidate", { candidate: { email: "maya@example.com" } });
  library.on("PUT", "/admin/self", {
    personId: "me",
    self: { name: "Maya", emails: [], phones: [] },
  });
  library.on("GET", "/people", {
    items: [
      { id: "x1", canonicalName: "Maya", documentCount: 1 },
      { id: "x2", canonicalName: "David", documentCount: 12 },
    ],
  });
});
afterEach(async () => {
  await app.close();
  library.restore();
});

it("confirms the address the library suggests", async () => {
  await open();
  expect(ui.get("owner-question").props.title).toBe("Is maya@example.com you?");
  await ui.act("owner-question-yes");
  expect(library.to("PUT", "/admin/self")[0]!.body).toEqual({ email: "maya@example.com" });
  expect(ui.get("owner-question-saved").props.title).toBe("Saved: you are Maya");
});

it("does not ask again about a suggestion that was put off", async () => {
  await open();
  await ui.act("owner-question-later");
  expect(ui.find("owner-question")).toBeUndefined();
  expect(host.question.needsOwner).toBe(true);
});

it("does not ask when the library knows", async () => {
  library.on("GET", "/people/stats", { selfDetected: true });
  await open();
  expect(ui.find("owner-question")).toBeUndefined();
});

it("takes a typed number and explains one the library refuses", async () => {
  library.on("PUT", "/admin/self", () => {
    throw refusal(400);
  });
  library.on("GET", "/admin/self/candidate", { candidate: null });
  await open();
  await ui.act("owner-question-choose");
  await ui.act("owner-typed", "change", "abc");
  expect(ui.get("owner-typed").props.help).toContain("complete email address");
  expect(ui.get("owner-typed-use").props.disabled).toBe(true);
  await ui.act("owner-typed", "change", "555 010 0100");
  await ui.act("owner-typed-use");
  expect(ui.text()).toContain("include the country code");
});

it("chooses a person after asking", async () => {
  await open();
  await ui.act("owner-question-choose");
  await ui.act("owner-search", "change", "dav");
  await vi.waitFor(() => expect(library.to("GET", "/people").at(-1)!.query.get("q")).toBe("dav"));
  await ui.settle();
  await ui.act("owner-choice-x2");
  expect(ui.get("owner-confirm").props.title).toBe("Are you David?");
  await ui.act("owner-confirm", "choose", "confirm");
  expect(library.to("PUT", "/admin/self")[0]!.body).toEqual({ personId: "x2" });
  expect(app.nav.top).toBe(host);
});

it("reads the people again after they could not be loaded", async () => {
  await open();
  library.on("GET", "/people", () => {
    throw refusal(500);
  });
  await ui.act("owner-question-choose");
  library.on("GET", "/people", { items: [{ id: "x1", canonicalName: "Maya", documentCount: 1 }] });
  await ui.act("owner-people-retry");
  await vi.waitFor(async () => {
    await ui.settle();
    expect(ui.find("owner-choice-x1")).toBeDefined();
  });
  expect(ui.find("owner-people-retry")).toBeUndefined();
});

it("tells an address from a number", () => {
  expect(typedOwner(" maya@example.com ")).toEqual({ email: "maya@example.com" });
  expect(typedOwner("maya@example")).toBeUndefined();
  expect(typedOwner("+1 (555) 010-0100")).toEqual({ phone: "+1 (555) 010-0100" });
  expect(typedOwner("12")).toBeUndefined();
});
