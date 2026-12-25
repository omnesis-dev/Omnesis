// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { overview } from "../../testing/access.js";
import { StubApprovals } from "../../testing/approvals-stub.js";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { readyState } from "../../testing/library-stub.js";
import { pass, stopClock } from "../../testing/timers.js";
import { CREDENTIAL_WORDS, setCredentialApproval, setDecision } from "./policy-sections.js";
import type { App } from "../../app/app.js";

const PATH = "/admin/privacy/policies";
const fixture = JSON.parse(
  readFileSync(
    new URL("../../../../../wire-fixtures/privacy-policy-sections.json", import.meta.url),
    "utf8",
  ),
) as { policies: { name: string; text: string }[] };
const textOf = (name: string): string =>
  fixture.policies.find((policy) => policy.name === name)!.text;
const document = (policy: string, version: number): object => ({
  policy,
  revision: `r${version}`,
  familyVersion: version,
  familyId: "p2",
  familyName: "Strict",
  updatedAt: 1_000,
});

vi.mock("node:timers/promises", () => import("../../testing/timers.js"));

let library: StubApprovals;
let app: App;
let ui: TestApplication;

async function open(policy: string): Promise<void> {
  library = new StubApprovals();
  library.on("GET", "/admin/access", overview());
  library.on("GET", PATH, {
    policies: [
      {
        id: "p2",
        name: "Strict",
        currentVersion: 2,
        updatedAt: 1_000,
        deletionBlockedReason: null,
      },
    ],
  });
  library.on("GET", `${PATH}/p2`, document(policy, 2));
  library.on("GET", `${PATH}/p2/history`, { versions: [], pageInfo: { hasMore: false } });
  library.on("PATCH", `${PATH}/p2`, document(policy, 3));
  ({ app, ui } = await openTestApp(readyState));
  app.show("assistants");
  await ui.settle();
  await ui.act("assistant-policies");
  await ui.act("policy-row-p2");
}
afterEach(async () => {
  await app.close();
  library.restore();
  vi.useRealTimers();
});

const back = async (): Promise<void> => {
  app.nav.back();
  await ui.settle();
};
const named = (prefix: string) => ui.all().filter(({ name }) => name?.startsWith(prefix));
const ruleOf = (label: string): string =>
  named("policy-rule-").find(({ props }) => props.title === label)!.name!;
const sectionOf = (title: string): string =>
  named("policy-section-").find(({ props }) => props.title === title)!.name!;
const offered = (name: string): string[] =>
  (ui.get(name).props.options as { value: string }[]).map(({ value }) => value);
async function saved(): Promise<string> {
  await ui.act("policy-review");
  await ui.act("policy-save");
  return (library.to("PATCH", `${PATH}/p2`)[0]!.body as { policy: string }).policy;
}

describe("a policy a part at a time", () => {
  it("lists the kinds of information and the written sections with their first lines", async () => {
    await open(textOf("guarded"));
    expect(named("policy-rule-")).toHaveLength(9);
    expect(ui.get(ruleOf("Health")).props.subtitle).toBe(
      "Existence: Approval required · Summary: Approval required · Exact or original: Approval required",
    );
    expect(named("policy-section-").map(({ props }) => props.title)).toEqual([
      "Introduction",
      "Additional instructions",
      "Never released automatically",
      "Always requires approval",
    ]);
    expect(ui.get(sectionOf("Additional instructions")).props.subtitle).toContain(
      "When a lower-detail answer",
    );
    expect(ui.find("policy-editor")).toBeUndefined();
  });

  it.each(["guarded", "windows-line-endings", "code-fences", "duplicate-headings"])(
    "leaves %s unchanged when every section is opened and closed",
    async (name) => {
      await open(textOf(name));
      for (const { name: section } of named("policy-section-")) {
        await ui.act(section!);
        await ui.act("policy-section-text", "change", ui.get("policy-section-text").props.value);
        await back();
      }
      expect(ui.find("policy-review")).toBeUndefined();
    },
  );

  it("saves the whole policy with only the chosen answer changed", async () => {
    await open(textOf("guarded"));
    await ui.act(ruleOf("Health"));
    expect(offered("policy-rule-existence")).toEqual(["allow", "approve", "deny"]);
    await ui.act("policy-rule-summary", "change", "reduce");
    expect(ui.get("policy-rule-summary").props.value).toBe("reduce");
    await back();
    expect(await saved()).toBe(setDecision(textOf("guarded"), "Health", "summary", "reduce"));
  });

  it("saves the whole policy with only the edited section changed", async () => {
    const before = textOf("windows-line-endings");
    await open(before);
    await ui.act(sectionOf("Additional instructions"));
    const shown = ui.get("policy-section-text").props.value as string;
    await ui.act("policy-section-text", "change", `${shown}\n- Never`);
    await ui.act("policy-section-text", "change", `${shown}\n- Never name a clinic.`);
    await back();
    const at = before.indexOf("\r\n\r\n## Never released automatically");
    expect(await saved()).toBe(
      `${before.slice(0, at)}\r\n- Never name a clinic.${before.slice(at)}`,
    );
  });

  it("asks before credentials are blocked, then changes every place that speaks of them", async () => {
    await open(textOf("guarded"));
    await ui.act(ruleOf(CREDENTIAL_WORDS.rowLabel));
    expect(offered("policy-rule-exact")).toEqual(["approve", "deny"]);
    await ui.act("policy-rule-exact", "change", "deny");
    expect(ui.get("policy-credentials-confirm").props.message).toContain(
      "won’t be able to approve",
    );
    await ui.act("policy-credentials-confirm", "choose", "cancel");
    expect(ui.get("policy-rule-exact").props.value).toBe("approve");
    await ui.act("policy-rule-exact", "change", "deny");
    await ui.act("policy-credentials-confirm", "choose", "confirm");
    expect(ui.get("policy-rule-exact").props.value).toBe("deny");
    expect(offered("policy-rule-summary")).not.toContain("approve");
    await back();
    await ui.act("policy-review");
    expect(ui.get("policy-review-credentials").props.title).toContain("will be blocked");
    await back();
    expect(await saved()).toBe(setCredentialApproval(textOf("guarded"), false));
  });

  it("says at once what losing the credentials line does, and can bring the rest into line", async () => {
    await open(textOf("guarded"));
    await ui.act(sectionOf("Always requires approval"));
    expect(ui.get("policy-section-note").props.text).toContain("exact line");
    await ui.act("policy-section-text", "change", "## Always requires approval\n\n- Ask me first.");
    expect(ui.get("policy-section-credentials").props.message).toContain("will be blocked");
    await back();
    expect(ui.get("policy-disagrees").props.message).toContain("is blocked");
    await ui.act(sectionOf("Always requires approval"));
    await ui.act("policy-section-text", "change", "## Always requires approval\n\n- Ask first.");
    await back();
    await ui.act("policy-agree");
    expect(ui.find("policy-disagrees")).toBeUndefined();
    const text = await saved();
    expect(text).toContain("- Ask first.");
    expect(text).toContain(`| ${CREDENTIAL_WORDS.rowLabel} | Deny | Deny | Deny |`);
    expect(text).toContain(CREDENTIAL_WORDS.denySentence);
  });

  it("brings the rest into line from the section itself", async () => {
    await open(textOf("guarded"));
    await ui.act(sectionOf("Always requires approval"));
    await ui.act("policy-section-text", "change", "## Always requires approval\n\n- Ask first.");
    await ui.act("policy-section-align");
    expect(ui.page.name).toBe("policy");
    expect(ui.find("policy-disagrees")).toBeUndefined();
  });

  it("never writes a section over a policy that changed under it", async () => {
    stopClock();
    await open(textOf("guarded"));
    await ui.act(sectionOf("Introduction"));
    library.on("GET", `${PATH}/p2`, document(textOf("open"), 3));
    await pass(ui, 30_000);
    await ui.act("policy-section-text", "change", "Everything may leave.");
    expect(ui.get("policy-section-moved").props.title).toContain("Copy your text");
    expect(ui.get("policy-section-text").props.value).toBe("Everything may leave.");
    await back();
    expect(ui.find("policy-review")).toBeUndefined();
  });

  it("reaches the whole text and comes back without changing it", async () => {
    const before = textOf("windows-line-endings");
    await open(before);
    await ui.act("policy-editing");
    expect(ui.get("policy-editor").props.value).toBe(before.replaceAll("\r\n", "\n"));
    await ui.act("policy-editor", "change", before.replaceAll("\r\n", "\n"));
    expect(ui.find("policy-review")).toBeUndefined();
    await ui.act("policy-editing");
    expect(named("policy-section-")).toHaveLength(4);
  });

  it.each(["no-table", "two-tables", "unknown-decision"])(
    "offers only the text for %s",
    async (name) => {
      await open(textOf(name));
      expect(ui.get("policy-editor").props.value).toBe(textOf(name));
      expect(ui.find("policy-editing")).toBeUndefined();
      expect(ui.text()).toContain("can’t show this policy section by section");
    },
  );
});
