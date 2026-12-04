// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render, Fragment } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
// @ts-expect-error — Portal modules are plain JavaScript.
import { ConfirmModal, PromptModal } from "./confirm-modal.js";
// @ts-expect-error — Portal modules are plain JavaScript.
import { Modal } from "./modal.js";
// @ts-expect-error — Portal modules are plain JavaScript.
import { ImportHistoryModal } from "./import-history-modal.js";
// @ts-expect-error — Portal modules are plain JavaScript.
import { ResyncModal } from "./resync-modal.js";
// @ts-expect-error — Portal modules are plain JavaScript.
import { RowActionMenu } from "./row-action-menu.js";
// @ts-expect-error — Portal modules are plain JavaScript.
import { MemberPickerModal } from "./member-picker-modal.js";
// @ts-expect-error — Portal modules are plain JavaScript.
import { DevAnnotationComposer } from "./dev-annotation-composer.js";

vi.mock("../api.js", () => ({
  startSourceHistoryImport: vi.fn(() => new Promise(() => {})),
  cancelSourceHistoryImport: vi.fn(),
  createDevAnnotation: vi.fn(),
}));

let host: HTMLElement;
let opener: HTMLElement;
let active: Element | null;

beforeEach(() => {
  const parsed = parseHTML(
    '<html><body><button id="opener">Open</button><main></main></body></html>',
  );
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  const proto = parsed.window.HTMLElement.prototype;
  vi.spyOn(proto, "focus").mockImplementation(function (this: Element) {
    active = this;
  });
  Object.defineProperty(parsed.document, "activeElement", {
    configurable: true,
    get: () => active,
  });
  host = document.querySelector("main")!;
  opener = document.querySelector("#opener")!;
  active = opener;
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function key(target: EventTarget, name: string, shiftKey = false) {
  const event = new window.Event("keydown", { bubbles: false, cancelable: true });
  Object.assign(event, { key: name, shiftKey });
  await act(async () => {
    // linkedom replays the target's Preact event proxy while bubbling. Deliver
    // the key to its owning widget with the focused descendant unchanged.
    const widget =
      target instanceof window.HTMLElement
        ? (target.closest('[role="radiogroup"], [role="menu"]') ?? target)
        : target;
    widget.dispatchEvent(event);
  });
  return event;
}
async function click(target: Element) {
  await act(async () => {
    target.dispatchEvent(new window.Event("click", { bubbles: false }));
  });
}

for (const [name, Component, props, initial] of [
  [
    "confirmation",
    ConfirmModal,
    { open: true, title: "Delete item", onConfirm: vi.fn() },
    ".btn-ghost",
  ],
  ["prompt", PromptModal, { open: true, title: "Rename item", defaultValue: "Draft" }, "input"],
  [
    "member picker",
    MemberPickerModal,
    {
      title: "Choose device",
      devices: [{ id: "device", name: "Studio device", kind: "collector" }],
    },
    ".btn-ghost",
  ],
  [
    "resync",
    ResyncModal,
    {
      title: "Resync source",
      scopes: [{ id: "whole", name: "Whole source" }],
      optionsFor: () => ({ modes: [{ id: "in-place", title: "In place", body: "Read again" }] }),
    },
    ".btn-ghost",
  ],
] as const) {
  test(`${name} traps Tab, restores its opener, and keeps focus on rerender`, async () => {
    const onCancel = vi.fn();
    const show = () => render(h(Component, { ...props, onCancel: () => onCancel() }), host);
    await act(async () => {
      show();
    });
    expect(active).toBe(host.querySelector(initial));
    const last = host.querySelector(".btn-primary") as HTMLElement;
    last.focus();
    await act(async () => {
      show();
    });
    expect(active).toBe(last);
    await key(window, "Tab");
    const first = host.querySelector("button, input");
    expect(active).toBe(first);
    await key(window, "Tab", true);
    expect(active).toBe(last);
    await key(window, "Escape");
    expect(onCancel).toHaveBeenCalledOnce();
    await act(async () => {
      render(null, host);
    });
    expect(active).toBe(opener);
  });
}

test("only the nested dialog owns Escape and closing it restores parent control", async () => {
  const outerCancel = vi.fn();
  const innerCancel = vi.fn();
  const show = (nested: boolean) =>
    render(
      h(
        Fragment,
        null,
        h(
          Modal,
          { open: true, title: "Edit", onClose: outerCancel },
          h("button", { id: "nested-opener" }, "Delete"),
        ),
        nested ? h(ConfirmModal, { open: true, title: "Delete", onCancel: innerCancel }) : null,
      ),
      host,
    );
  await act(async () => {
    show(false);
  });
  const parentControl = host.querySelector("#nested-opener");
  await act(async () => {
    show(true);
  });
  await key(window, "Escape");
  expect(innerCancel).toHaveBeenCalledOnce();
  expect(outerCancel).not.toHaveBeenCalled();
  await act(async () => {
    show(false);
  });
  expect(active).toBe(parentControl);
});

test("a busy confirmation blocks keyboard and backdrop dismissal without moving focus", async () => {
  const onCancel = vi.fn();
  await act(async () => {
    render(h(ConfirmModal, { open: true, title: "Saving", cancelDisabled: true, onCancel }), host);
  });
  expect(active).toBe(host.querySelector(".btn-primary"));
  await key(window, "Escape");
  await click(host.querySelector(".confirm-modal-backdrop")!);
  expect(onCancel).not.toHaveBeenCalled();
});

test("history fields have connected labels, help and required metadata; running import stays protected", async () => {
  const onClose = vi.fn();
  const spec = {
    label: "Import history",
    description: "Read a local archive",
    fields: [
      {
        key: "path",
        type: "file",
        label: "Archive path",
        help: "Path on the collector",
        required: true,
      },
      { key: "format", type: "select", label: "Format", options: [{ value: "a", label: "A" }] },
    ],
  };
  await act(async () => {
    render(h(ImportHistoryModal, { sourceId: "invented", spec, onClose }), host);
  });
  const input = host.querySelector("input")!;
  expect(active).toBe(input);
  for (const control of host.querySelectorAll("input, select")) {
    expect(host.querySelector(`label[for="${control.id}"]`)?.textContent).toContain(
      control === input ? "Archive path" : "Format",
    );
  }
  expect(input.hasAttribute("required")).toBe(true);
  expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe(
    "Path on the collector",
  );
  await act(async () => {
    input.value = "/invented/archive";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await click(host.querySelector(".btn-primary")!);
  expect(host.textContent).toContain("Cancel import");
  await key(window, "Escape");
  await click(host.querySelector(".confirm-modal-backdrop")!);
  expect(onClose).not.toHaveBeenCalled();
  expect(active).toBe(host.querySelector(".btn-ghost"));
});

test("resync radio cards rove with arrow/Home/End and keep confirmation safe", async () => {
  const onConfirm = vi.fn();
  await act(async () => {
    render(
      h(ResyncModal, {
        title: "Resync",
        scopes: [{ id: "whole", name: "Whole source" }],
        onConfirm,
        optionsFor: () => ({
          modes: [
            { id: "in-place", title: "In place", body: "Read again" },
            { id: "from-scratch", title: "From scratch", body: "Delete and read" },
          ],
        }),
      }),
      host,
    );
  });
  const radios = [...host.querySelectorAll('[role="radio"]')] as HTMLElement[];
  expect(radios.map((radio) => radio.getAttribute("tabindex"))).toEqual(["0", "-1"]);
  radios[0]!.focus();
  await key(radios[0]!, "ArrowRight");
  expect(active).toBe(radios[1]);
  expect(radios[1]!.getAttribute("aria-checked")).toBe("true");
  expect(onConfirm).not.toHaveBeenCalled();
  await key(radios[1]!, "Home");
  expect(radios[0]!.getAttribute("aria-checked")).toBe("true");
  await key(radios[0]!, "End");
  expect(radios[1]!.getAttribute("aria-checked")).toBe("true");
});

test("row menus enter with keyboard, reach disabled explanations, and restore trigger", async () => {
  const action = vi.fn();
  await act(async () => {
    render(
      h(RowActionMenu, {
        items: [
          { label: "Open", onSelect: action },
          { label: "Repair", disabled: true, hint: "Stop first", onSelect: action },
          { label: "Delete", onSelect: action },
        ],
      }),
      host,
    );
  });
  const trigger = host.querySelector("button")!;
  await key(trigger, "ArrowDown");
  const items = [...host.querySelectorAll('[role="menuitem"]')];
  expect(active).toBe(items[0]);
  await key(items[0]!, "ArrowDown");
  expect(active).toBe(items[1]);
  await click(items[1]!);
  expect(action).not.toHaveBeenCalled();
  expect(host.querySelector('[role="menu"]')).not.toBeNull();
  await key(items[1]!, "End");
  expect(active).toBe(items[2]);
  await key(items[2]!, "Escape");
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(active).toBe(trigger);
  await key(trigger, "ArrowUp");
  expect(active?.textContent?.trim()).toBe("Delete");
  await key(active!, "Tab");
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(active).toBe(trigger);
});

test("developer annotation enters its labelled note field and restores its opener", async () => {
  await act(async () => {
    render(h(DevAnnotationComposer, {}), host);
  });
  const request = new window.Event("omnesis:dev-annotate");
  Object.assign(request, { detail: { target: { targetType: "route", label: "Example screen" } } });
  await act(async () => {
    window.dispatchEvent(request);
  });
  const input = host.querySelector("textarea")!;
  expect(active).toBe(input);
  expect(host.querySelector(`label[for="${input.id}"]`)?.textContent).toBe("What needs attention?");
  await key(window, "Escape");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(active).toBe(opener);
});

test("a nested confirmation backdrop cancels only its own dialog", async () => {
  const outerCancel = vi.fn();
  const innerCancel = vi.fn();
  await act(async () => {
    render(
      h(
        "div",
        { onClick: outerCancel },
        h(ConfirmModal, { open: true, title: "Confirm change", onCancel: innerCancel }),
      ),
      host,
    );
  });
  await act(async () => {
    host
      .querySelector(".confirm-modal-backdrop")!
      .dispatchEvent(new window.Event("click", { bubbles: true }));
  });
  expect(innerCancel).toHaveBeenCalledOnce();
  expect(outerCancel).not.toHaveBeenCalled();
});

test("a hidden later dialog does not take keyboard ownership", async () => {
  const onCancel = vi.fn();
  await act(async () => {
    render(h(ConfirmModal, { open: true, title: "Visible", onCancel }), host);
  });
  const hidden = document.createElement("div");
  hidden.hidden = true;
  hidden.innerHTML = '<div role="dialog" aria-modal="true">Hidden</div>';
  document.body.appendChild(hidden);
  try {
    await key(window, "Escape");
    expect(onCancel).toHaveBeenCalledOnce();
  } finally {
    hidden.remove();
  }
});

test("menu stays inside the viewport beside a left-edge trigger", async () => {
  vi.stubGlobal("innerWidth", 320);
  vi.stubGlobal("innerHeight", 640);
  const bounds = vi
    .spyOn(window.HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      const menu = this.getAttribute("role") === "menu";
      return {
        x: menu ? -180 : 0,
        y: 20,
        left: menu ? -180 : 0,
        right: 20,
        top: 20,
        bottom: 100,
        width: menu ? 200 : 20,
        height: 80,
        toJSON() {
          return {};
        },
      };
    });
  try {
    await act(async () => {
      render(h(RowActionMenu, { items: [{ label: "Open", onSelect: vi.fn() }] }), host);
    });
    await key(host.querySelector("button")!, "ArrowDown");
    expect(host.querySelector<HTMLElement>('[role="menu"]')!.style.left).toBe("8px");
    expect(host.querySelector<HTMLElement>('[role="menu"]')!.style.right).toBe("");
  } finally {
    bounds.mockRestore();
  }
});

test("a menu with no available items still lets Tab return to its trigger", async () => {
  await act(async () => {
    render(h(RowActionMenu, { items: [{ label: "Unavailable", disabled: true }] }), host);
  });
  const trigger = host.querySelector("button")!;
  await key(trigger, "ArrowDown");
  const menu = host.querySelector('[role="menu"]')!;
  expect(active).toBe(menu);
  await key(menu, "Tab");
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(active).toBe(trigger);
});

test("menu reports outside dismissal to its owning row", async () => {
  const onOpenChange = vi.fn();
  await act(async () => {
    render(h(RowActionMenu, { onOpenChange, items: [{ label: "Open", onSelect: vi.fn() }] }), host);
  });
  await key(host.querySelector("button")!, "ArrowDown");
  expect(onOpenChange).toHaveBeenLastCalledWith(true);
  await act(async () => {
    document.body.dispatchEvent(new window.Event("mousedown", { bubbles: true }));
  });
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  expect(host.querySelector('[role="menu"]')).toBeNull();
});
