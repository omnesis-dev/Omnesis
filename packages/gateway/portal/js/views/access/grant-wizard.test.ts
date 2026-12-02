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

describe("GrantWizard permissions step", () => {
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

  async function renderStepOne(rules: Record<string, unknown>, requiresAnswer = false) {
    await act(async () =>
      render(
        h(GrantWizard, {
          steps: ["Permissions", "Data", "Review"],
          step: 1,
          onStep: vi.fn(),
          rules,
          onRules: vi.fn(),
          requiresAnswer,
          offerWatches: true,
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

  it("disables Continue and says why when Watches is chosen without Answer", async () => {
    await renderStepOne({ watches: newGrantRule("watches") });
    expect(continueButton().disabled).toBe(true);
    expect(alerts()).toEqual([WATCHES_MESSAGE]);
  });

  it("says why even where the request requires Answer but the rules lack it", async () => {
    await renderStepOne({ watches: newGrantRule("watches") }, true);
    expect(continueButton().disabled).toBe(true);
    expect(alerts()).toEqual([WATCHES_MESSAGE]);
  });

  it("continues once Answer is chosen beside Watches", async () => {
    await renderStepOne({
      answer: newGrantRule("answer", "policy-1"),
      watches: newGrantRule("watches"),
    });
    expect(continueButton().disabled).toBe(false);
    expect(alerts()).toEqual([]);
  });
});
