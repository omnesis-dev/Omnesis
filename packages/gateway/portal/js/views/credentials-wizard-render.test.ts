// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// DOMPurify needs a browser DOM; real sanitization is checked in browser validation.
vi.mock("dompurify", () => ({ default: { sanitize: (value: string) => value } }));
vi.mock("../api.js", () => ({
  getAdminConfig: vi.fn(async () => ({})),
  setProviderCredentials: vi.fn(),
}));
// @ts-expect-error — portal modules are plain JS.
import { CredentialsWizard } from "./credentials-wizard.js";

let host: HTMLElement;
const writeText = vi.fn(async (_text: string) => {});
beforeEach(() => {
  const parsed = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  host = document.querySelector("main")!;
  writeText.mockClear();
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
});

async function click(selector: string) {
  await act(async () => {
    // Linkedom replays the target handler at ancestors when clicks bubble.
    // Browser validation covers the modal's actual event propagation.
    host.querySelector<HTMLElement>(selector)!.dispatchEvent(new window.Event("click", { bubbles: false }));
  });
}

test("renders setup Markdown and copies every exact value across wizard steps", async () => {
  await act(async () => {
    render(h(CredentialsWizard, {
      entry: {
        fileKey: "example",
        providerName: "Example",
        spec: {
          fields: [],
          wizard: {
            intro: "Create an **application** named Omnesis at https://example.org/apps.",
            why: "Allow `read:documents` and use localhost for local sign-in.",
            estMinutes: 2,
            steps: [
              { title: "Redirect", body: "Under **OAuth**, enter `http://localhost:3002/oauth2callback`.\n\nSee https://example.org/help." },
              { title: "Scope", body: "Add `read:items` and `localhost`." },
            ],
          },
        },
      },
      onClose: vi.fn(),
    }), host);
  });
  expect(host.querySelector(".creds-wizard-intro strong")!.textContent).toBe("application");
  expect(host.querySelector(".creds-wizard-intro a")!.getAttribute("href")).toBe("https://example.org/apps");
  expect(host.querySelector(".creds-wizard-intro code")).toBeNull();
  expect(host.querySelectorAll(".creds-wizard-why code")).toHaveLength(1);
  await click(".creds-wizard-why .agent-value-copy-btn");
  expect(writeText).toHaveBeenLastCalledWith("read:documents");

  await click(".creds-wizard-btn-primary");
  expect(host.querySelector(".creds-wizard-step-body strong")!.textContent).toBe("OAuth");
  expect(host.querySelector(".creds-wizard-step-body a code")!.textContent).toBe("http://localhost:3002/oauth2callback");
  expect(host.querySelector(".creds-wizard-step-body a code")!.parentElement!.getAttribute("href")).toBe("http://localhost:3002/oauth2callback");
  expect(host.querySelector('a[href="https://example.org/help"]')).not.toBeNull();
  expect(host.querySelector("a .agent-value-copy-btn")).toBeNull();
  await click(".agent-value-copy-btn");
  expect(writeText).toHaveBeenLastCalledWith("http://localhost:3002/oauth2callback");

  await click(".creds-wizard-btn-primary");
  const buttons = host.querySelectorAll<HTMLButtonElement>(".agent-value-copy-btn");
  expect(buttons).toHaveLength(2);
  await act(async () => { buttons[0].dispatchEvent(new window.Event("click", { bubbles: false })); });
  expect(writeText).toHaveBeenLastCalledWith("read:items");
  await act(async () => { buttons[1].dispatchEvent(new window.Event("click", { bubbles: false })); });
  expect(writeText).toHaveBeenLastCalledWith("localhost");
});

test("an optional field may be left empty", async () => {
  const saveCredentials = vi.fn(async () => {});
  await act(async () => { render(h(CredentialsWizard, {
    entry: { fileKey: "example", providerName: "Example", spec: {
      fields: [
        { name: "key", label: "Application key" },
        { name: "team", label: "Team", required: false },
      ],
      wizard: { intro: "Configure access", why: "Read documents", estMinutes: 1, steps: [] },
    } }, saveCredentials, onClose: vi.fn(),
  }), host); });
  await click(".creds-wizard-btn-primary");
  const labels = [...host.querySelectorAll(".creds-wizard-field-label")].map((label) => label.textContent!.trim());
  expect(labels).toEqual(["Application key", "Team (optional)"]);
  const [key, team] = host.querySelectorAll<HTMLInputElement>("input");
  expect(team!.getAttribute("aria-required")).toBe("false");
  await click(".creds-wizard-btn-primary");
  expect(saveCredentials).not.toHaveBeenCalled();
  expect(host.querySelectorAll(".creds-wizard-field-error")).toHaveLength(1);
  await act(async () => { key!.value = "invented-key"; key!.dispatchEvent(new window.Event("input")); });
  await click(".creds-wizard-btn-primary");
  expect(saveCredentials).toHaveBeenCalledOnce();
});

test.each([undefined, "signin.example.com"])(
  "a value settled on a step is written into it and saved without being asked for: %s",
  async (picked) => {
    const saveCredentials = vi.fn(async (_saved: { fields: Record<string, string> }) => {});
    await act(async () => { render(h(CredentialsWizard, {
      entry: { fileKey: "example", providerName: "Example", spec: {
        fields: [
          { name: "key", label: "Application key" },
          {
            name: "domain", label: "Callback domain", required: false, hidden: true, default: "omnesis.example.com",
            options: [
              { value: "omnesis.example.com", label: "omnesis.example.com (your gateway)" },
              { value: "signin.example.com", label: "signin.example.com (the sign-in page)" },
            ],
          },
          { name: "unset", label: "Never shown", required: false, hidden: true },
        ],
        wizard: { intro: "Configure access", why: "Read documents", estMinutes: 1, steps: [
          { kind: "instruction", title: "Register", body: "Enter `omnesis.example.com`.", choose: "domain" },
        ] },
      } }, saveCredentials, onClose: vi.fn(),
    }), host); });
    await click(".creds-wizard-btn-primary");
    const select = host.querySelector("select")!;
    expect([...select.querySelectorAll("option")].map((option) => option.value)).toEqual([
      "omnesis.example.com",
      "signin.example.com",
    ]);
    if (picked) {
      await act(async () => {
        Object.defineProperty(select, "value", { configurable: true, value: picked });
        select.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
    }
    const domain = picked ?? "omnesis.example.com";
    expect(host.querySelector(".creds-wizard-step-body")!.textContent).toContain(`Enter ${domain}`);
    await click(".creds-wizard-btn-primary");
    const inputs = host.querySelectorAll<HTMLInputElement>("input");
    expect(inputs).toHaveLength(1);
    await act(async () => { inputs[0]!.value = "invented-key"; inputs[0]!.dispatchEvent(new window.Event("input")); });
    await click(".creds-wizard-btn-primary");
    expect(saveCredentials.mock.calls[0]![0].fields).toEqual({ key: "invented-key", domain });
  },
);

test("names the dialog, traps focus, restores its opener, and protects a pending save", async () => {
  let active: Element | null = null;
  const parsedProto = window.HTMLElement.prototype;
  const focus = vi.spyOn(parsedProto, "focus").mockImplementation(function (this: Element) { active = this; });
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => active });
  const opener = document.createElement("button");
  document.body.appendChild(opener);
  opener.focus();
  const onClose = vi.fn();
  let finish: () => void = () => {};
  const saveCredentials = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const key = async (name: string) => {
    const event = new window.Event("keydown", { cancelable: true, bubbles: true });
    Object.assign(event, { key: name });
    await act(async () => { window.dispatchEvent(event); });
  };
  try {
    await act(async () => { render(h(CredentialsWizard, {
      entry: { fileKey: "example", providerName: "Example", spec: {
        fields: [{ name: "key", label: "Application key", secret: true }],
        wizard: { intro: "Configure access", why: "Read documents", estMinutes: 1, steps: [] },
      } }, saveCredentials, onClose,
    }), host); });
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toContain("Example credentials");
    const primary = host.querySelector<HTMLElement>(".creds-wizard-btn-primary")!;
    expect(active).toBe(primary);
    await key("Tab");
    expect(active).toBe(host.querySelector(".creds-wizard-close"));
    await click(".creds-wizard-btn-primary");
    const input = host.querySelector<HTMLInputElement>("input")!;
    expect(input.getAttribute("aria-required")).toBe("true");
    await act(async () => { input.value = "invented-key"; input.dispatchEvent(new window.Event("input")); });
    await click(".creds-wizard-btn-primary");
    await key("Escape");
    expect(onClose).not.toHaveBeenCalled();
    expect(saveCredentials).toHaveBeenCalledOnce();
    await act(async () => { finish(); });
    expect(onClose).toHaveBeenCalledExactlyOnceWith(true);
    await act(async () => { render(null, host); });
    expect(active).toBe(opener);
  } finally { focus.mockRestore(); opener.remove(); }
});
