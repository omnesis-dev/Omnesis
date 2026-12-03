// SPDX-License-Identifier: AGPL-3.0-or-later

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  getConnectionHook: vi.fn(),
  setConnectionHook: vi.fn(),
  rotateConnectionHookSecret: vi.fn(),
  removeConnectionHook: vi.fn(),
  testConnectionHook: vi.fn(),
}));

vi.mock("../../api.js", () => api);

import {
  ConnectionHook,
  connectionHookFacts,
  connectionHookTestMessage,
  // @ts-expect-error — portal modules are plain JS without sibling declarations.
} from "./connection-hook.js";

const CONNECTION = "00000000-0000-4000-8000-000000000010";
const HOOK = {
  id: "hook_1",
  url: "https://agents.example.com/omnesis",
  host: "agents.example.com",
  createdAt: 1_700_000_000_000,
  secretRotatedAt: null,
  previousSecretSigning: false,
  suspended: false,
  lastDeliveryAt: null,
  lastError: null,
};

describe("what the hook says", () => {
  test("its state, its last delivery and a replaced secret still signing", () => {
    expect(connectionHookFacts(HOOK)).toEqual(["Nothing delivered yet"]);
    const facts = connectionHookFacts({
      ...HOOK,
      suspended: true,
      lastError: "HTTP 503",
      previousSecretSigning: true,
    });
    expect(facts[0]).toMatch(/Suspended/);
    expect(facts).toContain("Last error: HTTP 503");
    expect(facts.at(-1)).toMatch(/previous secret/);
  });

  test("a test firing's result", () => {
    expect(connectionHookTestMessage({ host: "agents.example.com", delivered: true })).toBe(
      "agents.example.com accepted the test firing.",
    );
    expect(
      connectionHookTestMessage({ host: "agents.example.com", delivered: false, status: 401 }),
    ).toBe("agents.example.com did not accept the test firing: it answered HTTP 401.");
    expect(
      connectionHookTestMessage({
        host: "agents.example.com",
        delivered: false,
        failure: "connection_refused",
      }),
    ).toBe("agents.example.com did not accept the test firing: connection refused.");
  });
});

describe("the watch hook section", () => {
  let root: HTMLElement;
  let previous: { document: unknown; window: unknown };

  beforeEach(() => {
    vi.clearAllMocks();
    previous = { document: globalThis.document, window: globalThis.window };
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    root = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(() => {
    render(null, root);
    Object.assign(globalThis, previous);
  });

  async function mount(offered = true) {
    await act(async () => {
      render(h(ConnectionHook, { connectionId: CONNECTION, offered }), root);
    });
    await settle();
  }

  async function settle() {
    for (let i = 0; i < 6; i += 1)
      await act(async () => {
        await Promise.resolve();
      });
  }

  function button(label: string): HTMLButtonElement {
    const found = [...root.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no button ${label}`);
    return found as HTMLButtonElement;
  }

  test("renders nothing while Watches is off", async () => {
    api.getConnectionHook.mockRejectedValue(Object.assign(new Error("off"), { status: 404 }));
    await mount();
    expect(root.textContent).toBe("");
  });

  test("renders nothing while the Lab feature is off and no hook was set", async () => {
    api.getConnectionHook.mockResolvedValue({ hook: null });
    await mount(false);
    expect(root.textContent).toBe("");
    expect(root.querySelector("input")).toBeNull();
  });

  test("with the Lab feature off, shows a hook set before only to see and remove it", async () => {
    api.getConnectionHook.mockResolvedValue({ hook: HOOK });
    await mount(false);
    expect(root.textContent).toContain("https://agents.example.com/omnesis");
    expect(root.textContent).toContain("nothing is sent to this hook");
    const labels = [...root.querySelectorAll("button")].map((found) => found.textContent?.trim());
    expect(labels).toContain("Remove");
    for (const offeredOnly of ["Send test", "New secret", "Change address…", "Set hook"]) {
      expect(labels).not.toContain(offeredOnly);
    }
  });

  test("sets a hook and shows its secret once", async () => {
    api.getConnectionHook.mockResolvedValueOnce({ hook: null }).mockResolvedValue({ hook: HOOK });
    api.setConnectionHook.mockResolvedValue({ hook: HOOK, secret: "whsec_c2VjcmV0" });
    await mount();
    expect(root.textContent).toContain("Without a hook, those firings come to you.");

    const input = root.querySelector("input") as HTMLInputElement;
    await act(async () => {
      input.value = "https://agents.example.com/omnesis";
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await act(async () => {
      root.querySelector("form")!.dispatchEvent(new window.Event("submit", { cancelable: true }));
    });
    await settle();

    expect(api.setConnectionHook).toHaveBeenCalledWith(CONNECTION, "https://agents.example.com/omnesis");
    expect(root.textContent).toContain("whsec_c2VjcmV0");
    expect(root.textContent).toContain("it is not shown again");
    expect(root.textContent).toContain("https://agents.example.com/omnesis");

    await act(async () => {
      button("Done").click();
    });
    expect(root.textContent).not.toContain("whsec_c2VjcmV0");
  });

  test("sends a test firing and says how the host answered", async () => {
    api.getConnectionHook.mockResolvedValue({ hook: HOOK });
    api.testConnectionHook.mockResolvedValue({
      result: { host: "agents.example.com", delivered: true },
    });
    await mount();
    await act(async () => {
      button("Send test").click();
    });
    await settle();
    expect(api.testConnectionHook).toHaveBeenCalledWith(CONNECTION);
    expect(root.textContent).toContain("agents.example.com accepted the test firing.");
  });

  test("a new secret is shown once", async () => {
    api.getConnectionHook.mockResolvedValue({ hook: HOOK });
    api.rotateConnectionHookSecret.mockResolvedValue({ hook: HOOK, secret: "whsec_bmV3" });
    await mount();
    await act(async () => {
      button("New secret").click();
    });
    await settle();
    expect(root.textContent).toContain("whsec_bmV3");
    expect(root.textContent).toContain("The previous one keeps signing for a day.");
  });
});
