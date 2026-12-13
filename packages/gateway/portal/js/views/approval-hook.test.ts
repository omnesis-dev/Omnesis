// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ getApprovalHook: vi.fn(), configureApprovalHook: vi.fn(), rotateApprovalHook: vi.fn(), revokeApprovalHook: vi.fn() }));
vi.mock("../api.js", () => api);
// @ts-expect-error — portal views are plain JavaScript.
import { ApprovalHookView } from "./approval-hook.js";

const OFF = { enabled: false, url: null, publicKey: null };
const KEY = "-----BEGIN PUBLIC KEY-----\nfictional-public-key\n-----END PUBLIC KEY-----";
const ON = { enabled: true, url: "https://approvals.example.org/events", publicKey: KEY };
const CREDENTIAL = "fictional-one-time-credential";
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("approval hook settings", () => {
  let host: HTMLElement;
  let clipboard: ReturnType<typeof vi.fn>;
  let focused: HTMLElement | null;
  let storage: { setItem: ReturnType<typeof vi.fn>; getItem: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    vi.resetAllMocks();
    api.getApprovalHook.mockResolvedValue(OFF);
    api.configureApprovalHook.mockImplementation(async (body: { url: string; publicKey?: string }) => ({ enabled: true, url: body.url, publicKey: body.publicKey ?? null, bearerToken: CREDENTIAL }));
    api.rotateApprovalHook.mockResolvedValue({ ...ON, bearerToken: CREDENTIAL });
    api.revokeApprovalHook.mockResolvedValue(undefined);
    const dom = parseHTML("<html><body><main id='root'></main></body></html>");
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("window", dom.window);
    clipboard = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText: clipboard } });
    storage = { setItem: vi.fn(), getItem: vi.fn() };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    host = dom.document.querySelector("#root") as unknown as HTMLElement;
    focused = null;
    vi.spyOn(dom.window.HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) { focused = this; });
  });
  afterEach(async () => {
    await act(() => render(null, host));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  async function mount() { await act(async () => { render(h(ApprovalHookView, {}), host); }); }
  function button(label: string, root: ParentNode = host) {
    const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent?.trim() === label);
    if (!found) throw new Error(`Missing button: ${label}`);
    return found;
  }
  async function click(label: string, root: ParentNode = host) { await act(async () => { button(label, root).click(); }); }
  async function input(selector: string, value: string) {
    await act(() => {
      const element = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
      element.value = value;
      element.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  }
  async function mode(value: string) {
    await act(() => {
      const element = host.querySelector("#hook-auth")!;
      Object.defineProperty(element, "value", { configurable: true, value });
      element.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
  }
  async function trust() {
    await act(() => {
      const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      checkbox.checked = true;
      checkbox.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
  }
  async function submit() {
    await act(async () => { host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
  }
  async function fill(auth = "signed") {
    await input("#hook-url", "  https://approvals.example.org/events  ");
    if (auth === "bearer") await mode("bearer");
    else await input("#hook-public-key", `  ${KEY}  `);
  }

  test.each(["signed", "bearer"])("requires explicit trust before enabling in %s mode", async (auth) => {
    await mount();
    await fill(auth);
    expect(button("Enable hook").disabled).toBe(true);
    await submit();
    expect(api.configureApprovalHook).not.toHaveBeenCalled();
    await trust();
    expect(button("Enable hook").disabled).toBe(false);
    await submit();
    expect(api.configureApprovalHook).toHaveBeenCalledExactlyOnceWith({ url: ON.url, ...(auth === "signed" ? { publicKey: KEY } : {}) });
    expect(host.querySelector<HTMLInputElement>("#hook-credential")?.value).toBe(CREDENTIAL);
    expect(host.textContent).toContain("before you approve them");
    expect(host.textContent).toContain("verify who is deciding");
  });

  test("changing any authority field resets the trust acknowledgement", async () => {
    await mount(); await fill(); await trust();
    await input("#hook-public-key", KEY + "\n");
    expect(button("Enable hook").disabled).toBe(true);
    await trust(); await mode("bearer");
    expect(button("Enable hook").disabled).toBe(true);
    await trust(); await input("#hook-url", "https://another.example.org/events");
    expect(button("Enable hook").disabled).toBe(true);
  });

  test("requires a public key in signed mode and shows a clear retry after load failure", async () => {
    api.getApprovalHook.mockRejectedValueOnce({ serverMessage: "Settings temporarily unavailable." });
    await mount();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Settings temporarily unavailable.");
    expect(host.querySelector("form")).toBeNull();
    await click("Retry");
    await input("#hook-url", ON.url); await trust(); await submit();
    expect(api.getApprovalHook).toHaveBeenCalledTimes(2);
    expect(api.configureApprovalHook).not.toHaveBeenCalled();
  });

  test("prefills saved settings without reading back a credential or silently replacing them", async () => {
    api.getApprovalHook.mockResolvedValue({ ...ON, publicKey: KEY + "\n", bearerToken: "must-not-read-back" });
    await mount();
    expect(host.querySelector("form")).toBeNull();
    expect(host.querySelector(".approval-hook-summary")?.textContent).toContain(ON.url);
    await click("Edit configuration");
    expect(host.querySelector<HTMLInputElement>("#hook-url")?.value).toBe(ON.url);
    expect(host.querySelector<HTMLTextAreaElement>("#hook-public-key")?.value).toBe(KEY + "\n");
    expect(host.querySelector("#hook-credential")).toBeNull();
    expect(host.textContent).not.toContain("must-not-read-back");
    expect(button("Save replacement").disabled).toBe(true);
    await trust();
    expect(button("Save replacement").disabled).toBe(false);
    expect(api.configureApprovalHook).not.toHaveBeenCalled();
  });

  test.each(["signed", "bearer"])("replaces unchanged %s settings to recover a lost credential", async (auth) => {
    api.getApprovalHook.mockResolvedValue({ ...ON, publicKey: auth === "signed" ? KEY : null });
    await mount(); await click("Edit configuration");
    expect(button("Save replacement").disabled).toBe(true);
    await trust();
    expect(button("Save replacement").disabled).toBe(false);
    await submit();
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("revokes the current credential");
    expect(api.configureApprovalHook).not.toHaveBeenCalled();
    await click("Replace hook", dialog);
    expect(api.configureApprovalHook).toHaveBeenCalledExactlyOnceWith({ url: ON.url, ...(auth === "signed" ? { publicKey: KEY } : {}) });
    expect(host.querySelector<HTMLInputElement>("#hook-credential")?.value).toBe(CREDENTIAL);
    expect(focused?.id).toBe("hook-credential");
  });

  test("editing focuses the URL and Cancel discards all draft authority without calling the API", async () => {
    api.getApprovalHook.mockResolvedValue(ON);
    await mount();
    expect(host.querySelector("form")).toBeNull();
    await click("Edit configuration");
    expect(focused?.id).toBe("hook-url");
    await input("#hook-url", "https://draft.example.org/events");
    await input("#hook-public-key", "draft-public-key");
    await mode("bearer"); await trust();
    await click("Cancel");
    expect(host.querySelector("form")).toBeNull();
    expect(host.querySelector(".approval-hook-summary")?.textContent).toContain(ON.url);
    expect(host.querySelector(".approval-hook-summary")?.textContent).toContain("Bearer + signing key");
    expect(focused).toBe(button("Edit configuration"));
    expect(api.configureApprovalHook).not.toHaveBeenCalled();
    expect(api.rotateApprovalHook).not.toHaveBeenCalled();
    expect(api.revokeApprovalHook).not.toHaveBeenCalled();
    await click("Edit configuration");
    expect(host.querySelector<HTMLInputElement>("#hook-url")?.value).toBe(ON.url);
    expect(host.querySelector<HTMLTextAreaElement>("#hook-public-key")?.value).toBe(KEY);
    expect(Boolean(host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked)).toBe(false);
  });

  test("the setup warning stays visible and each field exposes its own help text", async () => {
    await mount();
    expect(host.querySelector(".approval-hook-warning")?.textContent).toContain("before you approve them");
    expect(host.querySelector("aside")?.textContent).toContain("all agents and workflows");
    expect(host.querySelector(".approval-hook-preparation a")?.textContent).toContain("Prepare your service");
    for (const selector of ["#hook-url", "#hook-auth", "#hook-public-key"]) {
      const control = host.querySelector(selector)!;
      const help = host.querySelector(`#${control.getAttribute("aria-describedby")}`);
      expect(help?.textContent?.length).toBeGreaterThan(20);
    }
  });

  test("requires confirmation that a replacement revokes the old credential and outstanding receipts", async () => {
    api.getApprovalHook.mockResolvedValue(ON);
    await mount(); await click("Edit configuration"); await input("#hook-url", "https://another.example.org/events"); await trust(); await submit();
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("revokes the current credential and outstanding event receipts");
    expect(api.configureApprovalHook).not.toHaveBeenCalled();
    await click("Cancel", dialog);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await submit(); await click("Replace hook", host.querySelector('[role="dialog"]')!);
    expect(api.configureApprovalHook).toHaveBeenCalledExactlyOnceWith({ url: "https://another.example.org/events", publicKey: KEY });
  });

  test("rotating is cancellable and shows the returned credential only once", async () => {
    api.getApprovalHook.mockResolvedValue(ON);
    await mount(); await click("Rotate credential");
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("outstanding event receipts stop working");
    await click("Cancel", host.querySelector('[role="dialog"]')!);
    expect(api.rotateApprovalHook).not.toHaveBeenCalled();
    await click("Rotate credential"); await click("Rotate credential", host.querySelector('[role="dialog"]')!);
    expect(api.rotateApprovalHook).toHaveBeenCalledTimes(1);
    await click("Copy credential");
    expect(clipboard).toHaveBeenCalledWith(CREDENTIAL);
    expect(host.querySelector("form")).toBeNull();
    expect(host.querySelector("fieldset")).toBeNull();
    expect(focused?.id).toBe("hook-credential");
    await click("I’ve saved the credential");
    expect(host.querySelector(".approval-hook-summary")?.textContent).toContain("Saved configuration");
    expect(focused).toBe(button("Edit configuration"));
    expect(host.querySelector("#hook-credential")).toBeNull();
    expect(storage.setItem).not.toHaveBeenCalled();
    await act(() => render(null, host)); await mount();
    expect(host.querySelector("#hook-credential")).toBeNull();
  });

  test("disabling confirms the limits of revocation and clears any one-time credential", async () => {
    api.getApprovalHook.mockResolvedValue(ON);
    await mount(); await click("Rotate credential"); await click("Rotate credential", host.querySelector('[role="dialog"]')!);
    await click("Disable hook");
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Details already sent cannot be recalled");
    expect(api.revokeApprovalHook).not.toHaveBeenCalled();
    await click("Disable hook", dialog);
    expect(api.revokeApprovalHook).toHaveBeenCalledTimes(1);
    expect(host.querySelector("#hook-credential")).toBeNull();
    expect(host.querySelector<HTMLInputElement>("#hook-url")?.value).toBe("");
    expect(host.textContent).toContain("Hook disabled");
  });

  test("prevents duplicate submissions while busy and retains editable values after an API refusal", async () => {
    const saving = deferred<typeof ON & { bearerToken: string }>();
    api.configureApprovalHook.mockReturnValueOnce(saving.promise);
    await mount(); await fill(); await trust();
    await submit(); await submit();
    expect(api.configureApprovalHook).toHaveBeenCalledTimes(1);
    expect(host.querySelector("fieldset")?.hasAttribute("disabled")).toBe(true);
    await act(async () => { saving.resolve({ ...ON, bearerToken: CREDENTIAL }); });
    await click("I’ve saved the credential");
    api.rotateApprovalHook.mockRejectedValueOnce({ serverMessage: "The service configuration could not be updated." });
    await click("Rotate credential"); await click("Rotate credential", host.querySelector('[role="dialog"]')!);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("The service configuration could not be updated.");
    expect(host.querySelector(".approval-hook-summary")?.textContent).toContain(ON.url);
    expect(host.querySelector(".approval-hook-management #hook-error")?.textContent).toContain("could not be updated");
    expect(focused?.id).toBe("hook-error");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(button("Rotate credential").disabled).toBe(false);
  });

  test("keeps a failed save editable and shows passkey cancellation without leaking raw errors", async () => {
    api.configureApprovalHook.mockRejectedValueOnce({ stepUp: true, message: "Nothing changed." });
    await mount(); await fill(); await trust(); await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Nothing changed.");
    expect(host.querySelector("form #hook-error")?.getAttribute("tabindex")).toBe("-1");
    expect(host.querySelector("form")?.getAttribute("aria-describedby")).toBe("hook-error");
    expect(focused?.id).toBe("hook-error");
    expect(host.querySelector<HTMLInputElement>("#hook-url")?.value).toBe("  " + ON.url + "  ");
    expect(host.querySelector("#hook-credential")).toBeNull();
    api.configureApprovalHook.mockRejectedValueOnce(new Error("Fictional internal failure details"));
    await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("The approval hook could not be updated. Try again.");
    expect(host.textContent).not.toContain("internal failure details");
  });

  test("ignores duplicate confirmation taps while rotating and leaves a failed revocation enabled", async () => {
    api.getApprovalHook.mockResolvedValue(ON);
    const rotating = deferred<typeof ON & { bearerToken: string }>();
    api.rotateApprovalHook.mockReturnValueOnce(rotating.promise);
    await mount(); await click("Rotate credential");
    const confirm = button("Rotate credential", host.querySelector('[role="dialog"]')!);
    await act(() => { confirm.click(); confirm.click(); });
    expect(api.rotateApprovalHook).toHaveBeenCalledTimes(1);
    expect(button("Cancel", host.querySelector('[role="dialog"]')!).disabled).toBe(true);
    await act(async () => { rotating.resolve({ ...ON, bearerToken: CREDENTIAL }); });
    api.revokeApprovalHook.mockRejectedValueOnce({ serverMessage: "Revocation temporarily unavailable." });
    await click("Disable hook"); await click("Disable hook", host.querySelector('[role="dialog"]')!);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Revocation temporarily unavailable.");
    expect(host.querySelector<HTMLInputElement>("#hook-credential")?.value).toBe(CREDENTIAL);
    expect(button("Disable hook").disabled).toBe(false);
  });

  test("supports manual copying when the clipboard API fails", async () => {
    await mount(); await fill(); await trust(); await submit();
    const select = vi.fn();
    Object.defineProperty(host.querySelector("#hook-credential")!, "select", { value: select });
    clipboard.mockRejectedValueOnce(new Error("Clipboard unavailable"));
    await click("Copy credential");
    expect(select).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("copy the credential manually");
  });

  test("ignores a late save result after leaving the page", async () => {
    const saving = deferred<typeof ON & { bearerToken: string }>();
    api.configureApprovalHook.mockReturnValueOnce(saving.promise);
    await mount(); await fill(); await trust(); await submit();
    await act(() => render(null, host));
    await act(async () => { saving.resolve({ ...ON, bearerToken: CREDENTIAL }); });
    expect(host.childNodes).toHaveLength(0);
    expect(storage.setItem).not.toHaveBeenCalled();
    await mount();
    expect(host.querySelector("#hook-credential")).toBeNull();
  });

  test("renders server fields and errors as inert text", async () => {
    const attack = '<img src=x onerror="alert(1)">';
    api.getApprovalHook.mockResolvedValue({ ...ON, url: `https://example.org/${attack}`, publicKey: attack });
    api.rotateApprovalHook.mockRejectedValueOnce({ serverMessage: attack });
    await mount();
    expect(host.querySelector(".approval-hook-summary code")?.textContent).toContain(attack);
    expect(host.querySelector(".approval-hook-key pre")?.textContent).toBe(attack);
    await click("Rotate credential"); await click("Rotate credential", host.querySelector('[role="dialog"]')!);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(attack);
    expect(host.querySelector("img,script,svg")).toBeNull();
  });
});
