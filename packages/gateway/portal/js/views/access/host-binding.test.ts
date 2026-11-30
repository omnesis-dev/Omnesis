// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  bindHostIdentity: vi.fn(),
  unbindHostIdentity: vi.fn(),
  checkHostKeys: vi.fn(),
  setHostAgentDefault: vi.fn(),
  clearHostAgentDefault: vi.fn(),
  setHostAgentLevel: vi.fn(),
  revokeHostAgent: vi.fn(),
}));

vi.mock("../../api.js", () => api);

// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { HostBindingDialog, hostCheckMessage } from "./host-binding.js";
// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { HostAgents, hostAgentName } from "./host-agents.js";

const CONNECTION = "00000000-0000-4000-8000-000000000010";
const ANSWER = "00000000-0000-4000-8000-0000000000a1";
const READER = "00000000-0000-4000-8000-0000000000a2";
const LEVELS = [
  { id: ANSWER, name: "Answer only", revision: 1 },
  { id: READER, name: "Mail reader", revision: 1 },
];
const ENTRY = { id: CONNECTION, name: "Fictional agent host", levelId: ANSWER };
const ISSUER = "https://agents.example.com";
const AUDIENCES = ["https://omnesis.example.com/mcp", "https://omnesis-alias.example.com/mcp"];
const BINDING = {
  connectionId: CONNECTION,
  issuer: ISSUER,
  audience: AUDIENCES[0],
  state: "active",
  agents: [] as unknown[],
  defaults: [] as unknown[],
};

let host: HTMLElement;
let originalDocument: typeof globalThis.document | undefined;
let originalWindow: typeof globalThis.window | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  originalDocument = globalThis.document;
  originalWindow = globalThis.window;
  const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
  Object.assign(globalThis, { document: parsed.document, window: parsed.window });
  host = parsed.document.querySelector("#root") as unknown as HTMLElement;
});

afterEach(() => {
  render(null, host);
  if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else globalThis.document = originalDocument;
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else globalThis.window = originalWindow;
});

async function settle() {
  for (let i = 0; i < 4; i += 1)
    await act(async () => {
      await Promise.resolve();
    });
}

async function mount(vnode: ReturnType<typeof h>) {
  await act(async () => {
    render(vnode, host);
    await Promise.resolve();
  });
}

async function type(input: Element, value: string) {
  await act(async () => {
    Object.defineProperty(input, "value", { configurable: true, get: () => value });
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await settle();
}

async function choose(select: Element, value: string) {
  await act(async () => {
    Object.defineProperty(select, "value", { configurable: true, get: () => value });
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  await settle();
}

// A click that does not bubble: linkedom runs a button's handler again for
// each ancestor that stops propagation, as the modal's panel does.
async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new window.Event("click"));
  });
  await settle();
}

async function submit(form: Element) {
  await act(async () => {
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
}

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === label);

describe("hostCheckMessage", () => {
  test("says what the gateway found at the issuer", () => {
    expect(hostCheckMessage({ ok: true, keys: 1 })).toBe(
      "The host answers and publishes 1 signing key.",
    );
    expect(hostCheckMessage({ ok: true, keys: 2 })).toContain("2 signing keys");
    expect(hostCheckMessage({ ok: false, reason: "not-found" })).toContain(
      "/.well-known/jwks.json",
    );
    expect(hostCheckMessage({ ok: false, reason: "no-signing-keys" })).toContain("P-256");
    expect(hostCheckMessage({ ok: false, reason: "unreachable" })).toBe(
      "The gateway could not reach the host.",
    );
  });
});

describe("HostBindingDialog", () => {
  function dialog(binding: unknown, onDone = vi.fn(), onClose = vi.fn()) {
    return {
      onDone,
      onClose,
      vnode: h(HostBindingDialog, {
        entry: ENTRY,
        binding,
        audiences: AUDIENCES,
        onDone,
        onClose,
      }),
    };
  }

  test("binds a connection once an issuer is entered, on the first of the gateway's addresses", async () => {
    api.bindHostIdentity.mockResolvedValue({ binding: { issuer: ISSUER } });
    const { vnode, onDone } = dialog(null);
    await mount(vnode);
    const save = button("Bind")!;
    expect(save.hasAttribute("disabled")).toBe(true);
    expect(
      [...host.querySelectorAll("option")].map((option) => option.getAttribute("value")),
    ).toEqual(AUDIENCES);
    await type(host.querySelector("input[type=url]")!, ` ${ISSUER} `);
    expect(save.hasAttribute("disabled")).toBe(false);
    expect(button("Unbind…")).toBeUndefined();
    await submit(host.querySelector("form")!);
    expect(api.bindHostIdentity).toHaveBeenCalledWith(CONNECTION, ISSUER, AUDIENCES[0]);
    expect(onDone).toHaveBeenCalledWith(
      `“Fictional agent host” is bound to ${ISSUER}. Each tool call now needs the host's signature.`,
    );
  });

  test("checks the host through the gateway and shows what it found", async () => {
    api.checkHostKeys.mockResolvedValueOnce({ ok: false, issuer: ISSUER, reason: "not-found" });
    api.checkHostKeys.mockResolvedValueOnce({ ok: true, issuer: ISSUER, keys: 1 });
    const { vnode } = dialog(null);
    await mount(vnode);
    const check = button("Check host")!;
    expect(check.hasAttribute("disabled")).toBe(true);
    await type(host.querySelector("input[type=url]")!, ISSUER);
    await click(check);
    expect(api.checkHostKeys).toHaveBeenCalledWith(ISSUER);
    expect(host.querySelector(".access-host-check-failed")?.textContent).toContain(
      "publishes no keys",
    );
    await click(check);
    expect(host.querySelector(".access-host-check-ok")?.textContent).toBe(
      "The host answers and publishes 1 signing key.",
    );
    // Editing the issuer clears a result that no longer describes it.
    await type(host.querySelector("input[type=url]")!, "https://other.example.com");
    expect(host.querySelector(".access-host-check-ok")).toBeNull();
  });

  test("warns before a change of host removes the agents' levels, and saves only a change", async () => {
    api.bindHostIdentity.mockResolvedValue({ binding: { issuer: "https://other.example.com" } });
    const { vnode, onDone } = dialog(BINDING);
    await mount(vnode);
    expect(button("Save")!.hasAttribute("disabled")).toBe(true);
    expect(host.querySelector(".access-host-warning")).toBeNull();
    await choose(host.querySelector("select")!, AUDIENCES[1]!);
    expect(host.querySelector(".access-host-warning")?.textContent).toContain(
      "removes every agent level and default",
    );
    await type(host.querySelector("input[type=url]")!, "https://other.example.com");
    await submit(host.querySelector("form")!);
    expect(api.bindHostIdentity).toHaveBeenCalledWith(
      CONNECTION,
      "https://other.example.com",
      AUDIENCES[1],
    );
    expect(onDone.mock.calls[0]?.[0]).toContain("earlier agent levels and defaults were removed");
  });

  test("keeps a saved audience the gateway no longer lists selectable", async () => {
    const { vnode } = dialog({ ...BINDING, audience: "https://old.example.com/mcp" });
    await mount(vnode);
    expect(
      [...host.querySelectorAll("option")].map((option) => option.getAttribute("value")),
    ).toEqual(["https://old.example.com/mcp", ...AUDIENCES]);
  });

  test("unbinds only after a second confirmation", async () => {
    api.unbindHostIdentity.mockResolvedValue({ removed: true });
    const { vnode, onDone } = dialog(BINDING);
    await mount(vnode);
    await click(button("Unbind…")!);
    expect(api.unbindHostIdentity).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Its agent levels and defaults are removed");
    await click(button("Keep it")!);
    expect(button("Unbind")).toBeUndefined();
    await click(button("Unbind…")!);
    await click(button("Unbind")!);
    expect(api.unbindHostIdentity).toHaveBeenCalledWith(CONNECTION);
    expect(onDone.mock.calls[0]?.[0]).toContain("no longer bound to an agent host");
  });

  test("shows a refusal inside the dialog and stays open", async () => {
    api.bindHostIdentity.mockRejectedValue(
      Object.assign(new Error("refused"), { serverMessage: "audience-not-served" }),
    );
    const { vnode, onDone } = dialog(null);
    await mount(vnode);
    await type(host.querySelector("input[type=url]")!, ISSUER);
    await submit(host.querySelector("form")!);
    expect(host.querySelector(".access-error")?.textContent).toBe(
      "That address is not one of this gateway's MCP addresses.",
    );
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe("naming agents and their reach in HostAgents", () => {
  const onChanged = vi.fn().mockResolvedValue(undefined);
  const onEditBinding = vi.fn();

  async function mountAgents(binding: unknown) {
    await mount(
      h(HostAgents, {
        hostIdentity: { bindings: [binding] },
        levels: LEVELS,
        entries: [ENTRY],
        onChanged,
        onEditBinding,
      }),
    );
  }

  test("normalizes an agent name the way the gateway saves it", () => {
    expect(hostAgentName("researcher-1")).toBe("instance:researcher-1");
    expect(hostAgentName(" Instance:Coder-2 ")).toBe("instance:coder-2");
    for (const value of ["", "instance:", "instance:1abc", "instance:a", "x y", "instance:*"]) {
      expect(hostAgentName(value)).toBeNull();
    }
  });

  test("names an agent with a level, or with No access to deny it", async () => {
    api.setHostAgentLevel.mockResolvedValue({ agent: {} });
    await mountAgents(BINDING);
    const form = host.querySelector(".access-host-new-agent")!;
    const save = form.querySelector("button[type=submit]")!;
    const [person, agent] = [...form.querySelectorAll("input")];
    await type(person!, "maya@example.com");
    await type(agent!, "bad name");
    expect(form.querySelector(".access-field-error")).not.toBeNull();
    await type(agent!, "researcher-1");
    expect(form.querySelector(".access-field-error")).toBeNull();
    expect(save.hasAttribute("disabled")).toBe(true);
    await choose(form.querySelector("select")!, READER);
    expect(save.hasAttribute("disabled")).toBe(false);
    await submit(form);
    expect(api.setHostAgentLevel).toHaveBeenCalledWith(
      CONNECTION,
      "maya@example.com",
      "instance:researcher-1",
      READER,
    );
    expect(host.querySelector(".access-notice")?.textContent).toBe(
      "instance:researcher-1 now gets “Mail reader” for maya@example.com.",
    );
    await type(agent!, "coder-2");
    await choose(form.querySelector("select")!, "deny");
    await submit(form);
    expect(api.setHostAgentLevel).toHaveBeenLastCalledWith(
      CONNECTION,
      "maya@example.com",
      "instance:coder-2",
      null,
    );
    expect(host.querySelector(".access-notice")?.textContent).toBe(
      "instance:coder-2 is denied any access for maya@example.com.",
    );
  });

  test("marks a level that allows more than the connection's, and says who a default reaches", async () => {
    await mountAgents({
      ...BINDING,
      agents: [
        {
          id: "grant-1",
          person: "maya@example.com",
          agent: "instance:wide",
          levelId: READER,
          levelName: "Mail reader",
          beyondConnection: true,
        },
        {
          id: "grant-2",
          person: "maya@example.com",
          agent: "instance:narrow",
          levelId: ANSWER,
          levelName: "Answer only",
          beyondConnection: false,
        },
      ],
      defaults: [
        { id: "default-1", person: "maya@example.com", levelId: READER, beyondConnection: true },
      ],
    });
    const reach = [...host.querySelectorAll(".access-host-reach")].map((note) =>
      note.textContent?.trim(),
    );
    expect(reach).toEqual([
      "Allows more than this connection's level “Answer only”. Calls get only what both allow.",
      "Allows more than this connection's level “Answer only”. Calls get only what both allow.",
    ]);
    expect(host.querySelector(".access-host-agent")?.textContent).toContain("instance:wide");
    expect(host.querySelector(".access-host-default-note")?.textContent).toContain(
      "Any agent the host says acts for maya@example.com gets this level unless it is named above.",
    );
    expect(host.querySelector(".access-host-ceiling")?.textContent).toBe(
      "Connection level: Answer only, the most any agent can read",
    );
  });

  test("reopens the binding from Edit host…", async () => {
    await mountAgents(BINDING);
    await click(button("Edit host…")!);
    expect(onEditBinding).toHaveBeenCalledWith(CONNECTION);
  });

  test("offers no naming form on an expired connection", async () => {
    await mountAgents({ ...BINDING, state: "expired" });
    expect(host.querySelector(".access-host-new-agent")).toBeNull();
  });
});
