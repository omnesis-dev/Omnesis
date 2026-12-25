// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { readFileSync } from "node:fs";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  forkPrivacyPolicy: vi.fn(),
  getAccessOverview: vi.fn(),
  getNamedPrivacyPolicy: vi.fn(),
  getNamedPrivacyPolicyHistory: vi.fn(),
  getNamedPrivacyPolicyVersion: vi.fn(),
  listPrivacyPolicies: vi.fn(),
  restoreNamedPrivacyPolicy: vi.fn(),
  updateNamedPrivacyPolicy: vi.fn(),
}));

vi.mock("../../api.js", () => api);
vi.mock("../../lib/router.js", () => ({ navigate: vi.fn() }));
vi.mock("../../lib/json-editor.js", async () => {
  const { h } = await import("preact");
  return {
    // Hands every line ending back as "\n", as the real field does.
    TextEditor: ({ value, onChange, ariaLabel }: any) => h("textarea", {
      value: value.replace(/\r\n?/g, "\n"),
      "aria-label": ariaLabel,
      onInput: (event: Event) => onChange((event.target as HTMLTextAreaElement).value),
    }),
  };
});

// @ts-expect-error — portal modules are intentionally plain JavaScript.
import { PrivacyPolicyPane } from "./policy.js";
// @ts-expect-error — portal modules are intentionally plain JavaScript.
import { CREDENTIAL_WORDS, setCredentialApproval, setDecision } from "../../lib/policy-sections.js";

const POLICY_ID = "00000000-0000-4000-8000-000000000001";
const fixture = JSON.parse(readFileSync(
  new URL("../../../../../../wire-fixtures/privacy-policy-sections.json", import.meta.url), "utf8"));
const textOf = (name: string): string =>
  fixture.policies.find((entry: { name: string }) => entry.name === name).text;

let host: HTMLDivElement;
let undoGlobals: () => void;

function button(label: string): HTMLButtonElement {
  const match = [...host.querySelectorAll<HTMLButtonElement>("button")]
    .find((candidate) => candidate.textContent?.trim() === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}
const press = (label: string) => act(async () => { button(label).click(); });
const sections = () => [...host.querySelectorAll<HTMLButtonElement>(".policy-section-list button")];
async function openSection(title: string) {
  const match = sections().find((row) => row.querySelector("strong")?.textContent === title);
  if (!match) throw new Error(`Missing section: ${title}`);
  await act(async () => { match.click(); });
}
const field = () => host.querySelector("textarea") as HTMLTextAreaElement;
async function type(text: string) {
  field().value = text;
  await act(async () => { field().dispatchEvent(new window.Event("input", { bubbles: true })); });
}
const radio = (column: string, value: string) =>
  host.querySelector(`input[name="policy-rule-${column}"][value="${value}"]`) as HTMLInputElement;
const pick = (column: string, value: string) => act(async () => {
  radio(column, value).dispatchEvent(new window.Event("change", { bubbles: true }));
});

async function open(policy: string) {
  api.getNamedPrivacyPolicy.mockResolvedValue({
    policy, revision: "a".repeat(64), generation: 3, digest: "b".repeat(64),
    updatedAt: 1_700_000_000_000, familyId: POLICY_ID, familyName: "Default policy",
  });
  await act(async () => { render(h(PrivacyPolicyPane, { policyId: POLICY_ID }), host); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

/** What reviewing and saving the draft sends to the gateway. */
async function savedText(): Promise<string> {
  api.updateNamedPrivacyPolicy.mockReturnValue(new Promise(() => {}));
  await press("Review and save");
  await press("Save policy");
  return api.updateNamedPrivacyPolicy.mock.calls[0]![1].policy;
}

describe("editing a policy section by section", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const { document, window, sessionStorage } = globalThis;
    undoGlobals = () => Object.assign(globalThis, { document, window, sessionStorage });
    const parsed = parseHTML("<html><body><div id='root'></div></body></html>");
    const stored = new Map<string, string>();
    Object.assign(globalThis, {
      document: parsed.document,
      window: parsed.window,
      sessionStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
      },
    });
    host = parsed.document.querySelector("#root") as unknown as HTMLDivElement;
    api.getNamedPrivacyPolicyHistory.mockResolvedValue({ versions: [], pageInfo: { hasMore: false, limit: 25 } });
    api.getAccessOverview.mockResolvedValue({ principals: [] });
    api.listPrivacyPolicies.mockResolvedValue({ policyFamilies: [{ id: POLICY_ID, name: "Default policy" }] });
  });

  afterEach(async () => {
    await act(() => render(null, host));
    undoGlobals();
  });

  it("lists the kinds of information and the written sections with their first lines", async () => {
    await open(textOf("guarded"));
    expect(host.querySelectorAll(".policy-rule-row")).toHaveLength(9);
    expect(sections().map((row) => row.querySelector("strong")?.textContent)).toEqual([
      "Introduction", "Additional instructions", "Never released automatically", "Always requires approval",
    ]);
    expect(sections()[1]!.querySelector("span")?.textContent).toContain("When a lower-detail answer");
    expect(host.querySelector("textarea")).toBeNull();
  });

  it.each(["guarded", "windows-line-endings", "code-fences", "duplicate-headings"])(
    "leaves %s unchanged when every section is opened and closed", async (name) => {
      await open(textOf(name));
      const count = sections().length;
      for (let index = 0; index < count; index += 1) {
        await act(async () => { sections()[index]!.click(); });
        await type(field().value);
        await press("Done");
      }
      expect(button("Review and save").disabled).toBe(true);
    });

  it("saves the whole policy with only the chosen cell changed", async () => {
    await open(textOf("guarded"));
    await press("Health");
    expect(radio("existence", "reduce")).toBeNull();
    await pick("summary", "reduce");
    await press("Done");
    const saved = await savedText();
    expect(saved).toBe(setDecision(textOf("guarded"), "Health", "summary", "reduce"));
    expect(saved).toBe(textOf("guarded").replace(
      "| Health | Approval required | Approval required |", "| Health | Approval required | Release with reductions |"));
  });

  it("saves the whole policy with only the edited section changed", async () => {
    await open(textOf("windows-line-endings"));
    await openSection("Additional instructions");
    await type(`${field().value}\n- Never name a clinic.`);
    await press("Done");
    const before = textOf("windows-line-endings");
    const at = before.indexOf("\r\n\r\n## Never released automatically");
    expect(await savedText()).toBe(`${before.slice(0, at)}\r\n- Never name a clinic.${before.slice(at)}`);
  });

  it("leaves a section as it was when its page is cancelled", async () => {
    await open(textOf("guarded"));
    await openSection("Introduction");
    await type("Everything may leave.");
    await press("Cancel");
    expect(button("Review and save").disabled).toBe(true);
  });

  it("asks before credentials are blocked, then changes the table and the written rules together", async () => {
    await open(textOf("guarded"));
    await press(CREDENTIAL_WORDS.rowLabel);
    expect(radio("exact", "allow")).toBeNull();
    await pick("exact", "deny");
    expect(host.textContent).toContain("Block passwords, codes and keys?");
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".confirm-modal .btn-ghost")!.click();
    });
    await press("Done");
    expect(button("Review and save").disabled).toBe(true);

    await press(CREDENTIAL_WORDS.rowLabel);
    await pick("exact", "deny");
    await press("Block them");
    await press("Done");
    const saved = await savedText();
    expect(saved).toBe(setCredentialApproval(textOf("guarded"), false));
    expect(saved).not.toContain(CREDENTIAL_WORDS.clause);
    expect(host.querySelector(".confirm-modal")?.textContent).toContain("you won’t be able to approve them");
  });

  it("asks before credentials are approvable again", async () => {
    await open(textOf("credentials-blocked"));
    await press(CREDENTIAL_WORDS.rowLabel);
    expect(radio("summary", "approve")).toBeNull();
    await pick("exact", "approve");
    await press("Ask every time");
    await press("Done");
    expect(await savedText()).toBe(setCredentialApproval(textOf("credentials-blocked"), true));
  });

  it("says what losing the credentials line does before the section closes", async () => {
    await open(textOf("guarded"));
    await openSection("Always requires approval");
    expect(host.textContent).toContain("Omnesis looks for the exact line");
    await type("## Always requires approval\n\n- Ask me first.");
    await press("Done");
    expect(host.textContent).toContain("no longer has the exact line");
    await press("Keep editing");
    expect(field().value).toContain("Ask me first.");
    await press("Done");
    await press("Block them");
    const saved = await savedText();
    expect(saved).not.toContain(CREDENTIAL_WORDS.clause);
    expect(saved).toContain("- Ask me first.");
    expect(saved).toContain(`| ${CREDENTIAL_WORDS.rowLabel} | Deny | Deny | Deny |`);
    expect(saved).toContain(CREDENTIAL_WORDS.denySentence);
  });

  it("points out a policy that contradicts itself and brings it into line", async () => {
    await open(textOf("row-promises-what-is-blocked"));
    expect(host.textContent).toContain("say different things about passwords");
    await press("Make them agree");
    expect(host.textContent).not.toContain("say different things about passwords");
    expect(await savedText()).toBe(setCredentialApproval(textOf("row-promises-what-is-blocked"), false));
  });

  it("reaches the whole text and comes back without changing it", async () => {
    await open(textOf("windows-line-endings"));
    await press("Edit as text");
    expect(field().value).toBe(textOf("windows-line-endings").replaceAll("\r\n", "\n"));
    await type(field().value);
    expect(button("Review and save").disabled).toBe(true);
    await press("Edit by section");
    expect(sections()).toHaveLength(4);
  });

  it.each(["no-table", "two-tables", "unknown-decision"])("offers only the text for %s", async (name) => {
    await open(textOf(name));
    expect(field().value).toBe(textOf(name));
    expect(host.textContent).toContain("can’t show this policy section by section");
    expect(host.textContent).not.toContain("Edit by section");
  });

  it("warns at review when an edit made as text stops the asking", async () => {
    await open(textOf("guarded"));
    await press("Edit as text");
    await type(textOf("guarded").replace(CREDENTIAL_WORDS.clause, "- Ask me about credentials."));
    await press("Review and save");
    const review = host.querySelector(".confirm-modal")?.textContent;
    expect(review).toContain("you won’t be able to approve them");
    expect(review).toContain("say different things about passwords");
  });
});
