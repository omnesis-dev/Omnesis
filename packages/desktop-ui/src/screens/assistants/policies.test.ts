// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview } from "../../testing/access.js";
import { StubApprovals } from "../../testing/approvals-stub.js";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { readyState, refusal } from "../../testing/library-stub.js";
import type { App } from "../../app/app.js";

const PATH = "/admin/privacy/policies";
const entry = (id: string, name: string, over: object = {}): object => ({
  id,
  name,
  currentVersion: 2,
  updatedAt: 1_000,
  deletionBlockedReason: null,
  ...over,
});
const text = (policy: string, version = 2): object => ({
  policy,
  revision: `r${version}`,
  familyVersion: version,
  familyId: "p2",
  familyName: "Strict",
  updatedAt: 1_000,
});
const versionOf = (number: number, action: string, policy?: string): object => ({
  generation: number + 10,
  familyVersion: number,
  action,
  createdAt: 1_000,
  ...(policy === undefined ? {} : { policy }),
});

let library: StubApprovals;
let app: App;
let ui: TestApplication;

beforeEach(() => {
  library = new StubApprovals();
  library.on("GET", "/admin/access", overview());
  library.on("GET", PATH, { policies: [entry("p2", "Strict"), entry("p1", "Balanced")] });
  library.on("GET", `${PATH}/p2`, text("Share little.\nNever share addresses."));
  library.on("GET", `${PATH}/p2/history`, {
    versions: [versionOf(2, "edit"), versionOf(1, "template")],
    pageInfo: { hasMore: false },
  });
  library.on("GET", `${PATH}/p2/history/1`, { version: versionOf(1, "template", "Share little.") });
});
afterEach(async () => {
  await app.close();
  library.restore();
});

async function open(policy?: string): Promise<void> {
  ({ app, ui } = await openTestApp(readyState));
  app.show("assistants");
  await ui.settle();
  await ui.act("assistant-policies");
  if (policy) await ui.act(`policy-row-${policy}`);
}
const badge = (row: ReturnType<TestApplication["get"]>): unknown =>
  row.slots.get("trailing")?.[0]?.props.text;
const saves = () => library.to("PATCH", `${PATH}/p2`);

describe("the list of policies", () => {
  it("waits for the list before it says there are none", async () => {
    let answer = (_: object): void => {};
    library.on("GET", PATH, () => new Promise((resolve) => (answer = resolve)));
    await open();
    expect(ui.page.name).toBe("policies");
    expect(ui.find("policies-new")).toBeUndefined();
    expect(ui.text()).not.toContain("No privacy policies yet");
    answer({ policies: [] });
    await ui.settle();
    expect(ui.text()).toContain("No privacy policies yet");
    expect(ui.find("policies-new")).toBeDefined();
  });

  it("puts the default first and says who each one reviews", async () => {
    await open();
    const rows = ui.all().filter(({ name }) => name?.startsWith("policy-row-"));
    expect(rows.map(({ props }) => props.title)).toEqual(["Balanced", "Strict"]);
    expect(rows.map(badge)).toEqual(["Default", undefined]);
    expect(rows[0]?.props.subtitle).toContain("Used by Desk helper");
    expect(rows[1]?.props.subtitle).toContain("Not used");
  });

  it("offers to delete only what nothing uses, and asks first", async () => {
    library.on("DELETE", `${PATH}/p2`, {});
    await open();
    const choices = (id: string): string[] =>
      (ui.get(`policy-row-${id}`).props.menu as { id: string }[]).map((item) => item.id);
    expect(choices("p1")).not.toContain("delete");
    expect(choices("p2")).toContain("delete");
    await ui.act("policy-row-p2", "menu", "delete");
    await ui.act("policy-delete-confirm", "choose", "cancel");
    expect(library.to("DELETE", `${PATH}/p2`)).toHaveLength(0);
    await ui.act("policy-row-p2", "menu", "delete");
    library.on("GET", PATH, { policies: [entry("p1", "Balanced")] });
    await ui.act("policy-delete-confirm", "choose", "confirm");
    expect(library.to("DELETE", `${PATH}/p2`)).toHaveLength(1);
    expect(ui.find("policy-row-p2")).toBeUndefined();
  });

  it("keeps a policy that something began to use", async () => {
    library.on("DELETE", `${PATH}/p2`, () => {
      throw refusal(409);
    });
    await open();
    await ui.act("policy-row-p2", "menu", "delete");
    await ui.act("policy-delete-confirm", "choose", "confirm");
    expect(ui.get("policies-action-failure").props.title).toContain("was not deleted");
    expect(ui.find("policy-row-p2")).toBeDefined();
  });

  it("creates one from the template that was read, and opens it", async () => {
    const template = { id: "guarded", name: "Guarded", description: "Shares little." };
    library.on("GET", "/admin/privacy/policy/templates", {
      templates: [
        { ...template, policy: "Ask about everything." },
        { ...template, id: "open", name: "Open", isDefault: true, policy: "Share freely." },
      ],
    });
    library.on("POST", PATH, { ...text("Ask about everything.", 1) });
    await open();
    await ui.act("policies-new");
    expect(ui.get("policy-template-open").props.selected).toBe(true);
    await ui.act("policy-template-guarded");
    expect(JSON.stringify(ui.get("policy-template-preview").props)).toContain(
      "Ask about everything",
    );
    expect(ui.get("policy-create").props.disabled).toBe(true);
    expect(ui.get("policy-create-hint").props.text).toBe("Name the policy to create it.");
    await ui.act("policy-create-name", "change", "Visitors");
    expect(ui.get("policy-create-hint").props.text).toContain("Nothing uses a new policy");
    await ui.act("policy-create");
    expect(library.to("POST", PATH)[0]?.body).toEqual({ name: "Visitors", templateId: "guarded" });
    expect(ui.page.name).toBe("policy");
    app.nav.back();
    await ui.settle();
    expect(ui.page.name).toBe("policies");
  });

  it("keeps the name typed for a new one when it is taken", async () => {
    library.on("GET", "/admin/privacy/policy/templates", {
      templates: [{ id: "open", name: "Open", description: "Shares.", policy: "Share freely." }],
    });
    library.on("POST", PATH, () => {
      throw refusal(409);
    });
    await open();
    await ui.act("policies-new");
    await ui.act("policy-create-name", "change", "Strict");
    await ui.act("policy-create");
    expect(ui.get("policy-create-failure").props.title).toContain("already uses this name");
    expect(ui.get("policy-create-name").props.value).toBe("Strict");
  });
});

describe("one policy", () => {
  it("is edited as text when it has no sections, beside who uses it and its versions", async () => {
    library.on("GET", `${PATH}/p1`, {
      ...text("Share plans.\nAsk about health."),
      familyId: "p1",
      familyName: "Balanced",
    });
    library.on("GET", `${PATH}/p1/history`, {
      versions: [versionOf(2, "edit"), versionOf(1, "template")],
      pageInfo: { hasMore: false },
    });
    await open("p1");
    expect(ui.page.props.title).toBe("Balanced");
    expect(ui.text()).toContain("Everyday");
    expect(ui.text()).toContain("Omnesis can’t show this policy section by section");
    expect(ui.get("policy-editor").props.value).toBe("Share plans.\nAsk about health.");
    expect(badge(ui.get("policy-version-2"))).toBe("Current");
    expect(ui.get("policy-editor").props.document).toBe(true);
    expect(ui.find("policy-review")).toBeUndefined();
  });

  it("reads a history that did not load again when asked", async () => {
    let failing = true;
    library.on("GET", `${PATH}/p2/history`, () => {
      if (failing) throw new Error("offline");
      return { versions: [versionOf(2, "edit")], pageInfo: { hasMore: false } };
    });
    await open("p2");
    expect(ui.text()).toContain("The version history could not be read.");
    failing = false;
    await ui.act("try-again");
    expect(ui.text()).not.toContain("The version history could not be read.");
    expect(badge(ui.get("policy-version-2"))).toBe("Current");
  });

  it("saves the text that was compared, from the version it was compared with", async () => {
    await open("p2");
    await ui.act("policy-editor", "change", "Share little.\nNever share health.");
    await ui.act("policy-review");
    expect(ui.get("policy-diff-summary").props.text).toBe("1 line added, 1 removed.");
    expect(saves()).toHaveLength(0);
    library.on("PATCH", `${PATH}/p2`, text("Share little.\nNever share health.", 3));
    await ui.act("policy-save");
    expect(saves()[0]?.body).toEqual({
      policy: "Share little.\nNever share health.",
      beforeVersion: 2,
    });
    expect(library.byOwner).toContain(`PATCH ${PATH}/p2`);
    expect(ui.page.name).toBe("policy");
    expect(ui.page.props.subtitle).toContain("Version 3");
    expect(ui.find("policy-review")).toBeUndefined();
  });

  it("saves nothing over a version made elsewhere, and compares with that one instead", async () => {
    await open("p2");
    await ui.act("policy-editor", "change", "Share nothing.");
    await ui.act("policy-review");
    library.on("PATCH", `${PATH}/p2`, () => {
      library.on("GET", `${PATH}/p2`, text("Share little.\nNever share photos.", 3));
      throw refusal(409);
    });
    await ui.act("policy-save");
    expect(ui.get("policy-save-failure").props.title).toContain("changed elsewhere");
    expect(JSON.stringify(ui.get("policy-diff").props)).toContain("Never share photos.");
    library.on("PATCH", `${PATH}/p2`, text("Share nothing.", 4));
    await ui.act("policy-save");
    expect(saves().map(({ body }) => (body as { beforeVersion: number }).beforeVersion)).toEqual([
      2, 3,
    ]);
  });

  it("keeps an unsaved text when the page is left, until it is discarded", async () => {
    await open("p2");
    await ui.act("policy-editor", "change", "Share nothing.");
    app.nav.back();
    await ui.settle();
    await ui.act("policy-row-p2");
    expect(ui.get("policy-editor").props.value).toBe("Share nothing.");
    await ui.act("policy-discard");
    expect(ui.get("policy-editor").props.value).toBe("Share little.\nNever share addresses.");
    expect(ui.find("policy-discard")).toBeUndefined();
  });

  it("does not save an empty policy", async () => {
    await open("p2");
    await ui.act("policy-editor", "change", "  ");
    expect(ui.get("policy-review").props.disabled).toBe(true);
    expect(ui.get("policy-editor").props.error).toContain("can’t be empty");
  });

  it("restores a version against the text it was compared with", async () => {
    await open("p2");
    await ui.act("policy-version-1");
    expect(ui.get("policy-diff-summary").props.text).toBe("1 line removed.");
    expect(ui.get("policy-version-consequence").props.text).toContain("to the current policy");
    await ui.act("policy-version-showing", "select", "text");
    expect(JSON.stringify(ui.get("policy-version-text").props)).toContain("Share little.");
    library.on("POST", `${PATH}/p2/restore`, text("Share little.", 3));
    await ui.act("policy-restore");
    await ui.act("policy-restore-confirm", "choose", "cancel");
    expect(library.to("POST", `${PATH}/p2/restore`)).toHaveLength(0);
    await ui.act("policy-restore");
    await ui.act("policy-restore-confirm", "choose", "confirm");
    expect(library.to("POST", `${PATH}/p2/restore`)[0]?.body).toEqual({
      version: 1,
      expectedRevision: "r2",
    });
    expect(ui.page.name).toBe("policy");
  });

  it("does not restore over a version made elsewhere", async () => {
    await open("p2");
    await ui.act("policy-version-1");
    library.on("POST", `${PATH}/p2/restore`, () => {
      library.on("GET", `${PATH}/p2`, text("Share some.", 3));
      throw refusal(409);
    });
    await ui.act("policy-restore");
    await ui.act("policy-restore-confirm", "choose", "confirm");
    expect(ui.get("policy-restore-failure").props.title).toContain("changed before");
    expect(ui.page.name).toBe("policy-version-page");
    expect(ui.text()).toContain("Share some.");
  });

  it("is renamed, and copied into one that takes its place on the page", async () => {
    library.on("PATCH", `${PATH}/p2`, {});
    library.on("POST", `${PATH}/p2/fork`, { ...text("Share little.", 1), familyId: "p3" });
    library.on("GET", `${PATH}/p3`, { ...text("Share little.", 1), familyName: "Strict copy" });
    await open("p2");
    await ui.act("policy-actions", "choose", "rename");
    await ui.act("policy-rename-name", "change", "Stricter");
    await ui.act("policy-rename-save");
    expect(saves()[0]?.body).toEqual({ name: "Stricter" });
    await ui.act("policy-actions", "choose", "copy");
    await ui.act("policy-copy-save");
    expect(library.to("POST", `${PATH}/p2/fork`)[0]?.body).toEqual({ name: "Strict copy" });
    expect(ui.page.props.title).toBe("Strict copy");
    app.nav.back();
    await ui.settle();
    expect(ui.page.name).toBe("policies");
  });
});
