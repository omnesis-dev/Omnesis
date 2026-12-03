// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error — Portal modules are plain JavaScript.
import { GrantWizard } from "./grant-wizard.js";
// @ts-expect-error — Portal modules are plain JavaScript.
import { newGrantRule } from "../../components/grant-builder-state.js";

const WATCHES_MESSAGE =
  "Watches needs Answer over every source: the agent learns what a watch saw only by asking Answer.";
const COPY = {
  one: { heading: "What may it do?" },
  two: { heading: "Which sources?" },
  three: { heading: "Review" },
};

describe("GrantWizard data step", () => {
  let host: HTMLDivElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><div id='root'></div></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLDivElement;
  });

  afterEach(() => {
    act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  async function renderDataStep(rules: Record<string, unknown>, offerWatches = true) {
    await act(async () =>
      render(
        h(GrantWizard, {
          steps: ["Permissions", "Data", "Review"],
          step: 2,
          onStep: vi.fn(),
          rules,
          onRules: vi.fn(),
          sources: [{ id: "mail:personal" }, { id: "github:work" }],
          policies: [{ id: "policy-1", name: "Work-safe" }],
          offerWatches,
          idPrefix: "wizard-test",
          copy: COPY,
        }),
        host,
      ),
    );
  }

  function continueButton(): HTMLButtonElement {
    const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === "Continue",
    );
    if (!button) throw new Error("Missing Continue button");
    return button;
  }

  function alerts(): string[] {
    return [...host.querySelectorAll("[role='alert']")].map((node) => node.textContent ?? "");
  }

  const everySource = () => ({
    ...newGrantRule("answer", "policy-1"),
    sources: { mode: "all", sourceIds: [] },
  });

  it("offers watches beside Answer's privacy only while the Lab feature is on", async () => {
    await renderDataStep({ answer: everySource() });
    expect(host.querySelector(".grant-builder-watches")?.textContent).toContain(
      "Let agents keep watches",
    );
    await act(async () => render(null, host));
    await renderDataStep({ answer: everySource() }, false);
    expect(host.querySelector(".grant-builder-watches")).toBeNull();
  });

  it("disables Continue and says why when watches are on but Answer is narrower than every source", async () => {
    await renderDataStep({
      answer: { ...everySource(), sources: { mode: "allowlist", sourceIds: ["mail:personal"] }, watches: "ask" },
    });
    expect(continueButton().disabled).toBe(true);
    expect(alerts()).toContain(WATCHES_MESSAGE);
  });

  it("continues with watches on over every source", async () => {
    await renderDataStep({ answer: { ...everySource(), watches: "ask" } });
    expect(continueButton().disabled).toBe(false);
    expect(alerts()).toEqual([]);
  });
});
