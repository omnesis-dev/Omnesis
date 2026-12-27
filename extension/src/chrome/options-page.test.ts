// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CAPTURE_PERMISSION_STATE_KEY,
  PAIRING_KEY,
  PROFILE_LABEL_KEY,
  TOKEN_KEY,
} from "./storage.js";
import { initOptions, type OptionsHooks } from "./options-page.js";
import { DEFAULT_ACCOUNT_RELAY_URL } from "./account-signin.js";
import {
  FakePageChrome,
  TEST_PAIRING,
  loadPage,
  pairedStorage,
  policyBody,
  type SentMessage,
} from "./page-test-fakes.js";

/**
 * The options / pairing page controller rendered into the shipped
 * `options.html` under linkedom. `chrome` is installed as the global (the
 * storage and permission helpers read it there) and handed to `initOptions`.
 * Every fixture is invented.
 */

interface Options {
  document: Document;
  window: { Event: typeof Event };
  chrome: FakePageChrome;
  $: (id: string) => HTMLElement;
  input: (id: string) => HTMLInputElement;
  status: () => { text: string; kind: string };
  exclusions: () => string[];
}

/** A worker that answers `read-policy` from a fixed exclusion list and acks everything else. */
function policyResponder(
  excludedDomains: string[] | null,
  onEdit: (message: SentMessage) => unknown = () => ({ ok: true, purged: 0 }),
): (message: SentMessage) => unknown {
  return (message) => {
    if (message.type === "read-policy") {
      return excludedDomains === null
        ? { policy: null, fetchedAt: null }
        : { policy: policyBody({ excludedDomains }), fetchedAt: 1 };
    }
    return onEdit(message);
  };
}

function openOptions(
  storage: Record<string, unknown>,
  configure: (chrome: FakePageChrome) => void = () => undefined,
  hooks: OptionsHooks = {},
): Options {
  const { document, window } = loadPage("options.html");
  const chrome = new FakePageChrome(storage);
  chrome.respond = policyResponder(null);
  configure(chrome);
  vi.stubGlobal("chrome", chrome.api);
  initOptions(document, chrome.api, hooks);
  const $ = (id: string): HTMLElement => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`missing #${id}`);
    return el;
  };
  return {
    document,
    window,
    chrome,
    $,
    input: (id) => $(id) as HTMLInputElement,
    status: () => ({
      text: $("status").textContent ?? "",
      kind: $("status").className.replace("status", "").trim(),
    }),
    exclusions: () =>
      [...$("exclusions").querySelectorAll("li span")].map((span) => span.textContent ?? ""),
  };
}

function click(options: Options, el: Element): void {
  el.dispatchEvent(new options.window.Event("click"));
}

function submit(options: Options, form: Element): void {
  form.dispatchEvent(new options.window.Event("submit", { cancelable: true }));
}

async function waitForStatus(options: Options, text: string): Promise<void> {
  await vi.waitFor(() => expect(options.status().text).toBe(text));
}

/** Storage as the worker leaves it once a pairing is committed. */
function commitPairing(chrome: FakePageChrome, gatewayUrl: string, profileLabel?: string): void {
  chrome.storage[PAIRING_KEY] = JSON.stringify({ ...TEST_PAIRING, gatewayUrl });
  chrome.storage[TOKEN_KEY] = "invented-token";
  if (profileLabel) chrome.storage[PROFILE_LABEL_KEY] = profileLabel;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("options — paired state", () => {
  it("shows the pairing form to an unpaired browser and hides the shared exclusions", async () => {
    const options = openOptions({}, (chrome) => {
      chrome.hostPermission = false;
    });
    await vi.waitFor(() => expect(options.$("pair-form").style.display).toBe("block"));
    expect(options.$("paired").style.display).toBe("none");
    expect(options.$("save-profile-label").hidden).toBe(true);
    expect(options.$("profile-label-missing").hidden).toBe(true);
    expect(options.$("capture-permission-missing").hidden).toBe(true);
    expect(options.$("unpaired-capture-access").hidden).toBe(true);
    expect(options.input("capture-consent").disabled).toBe(true);
    await vi.waitFor(() => expect(options.$("exclusion-form").hidden).toBe(true));
    expect(options.$("exclusions-empty").textContent).toBe(
      "Pair this browser to manage the exclusions shared by your paired browsers.",
    );
    expect(options.$("exclusions-empty").style.display).toBe("block");
    expect(options.status().text).toBe("");
  });

  it("offers to remove page access an unpaired browser still holds", async () => {
    const options = openOptions({});
    await vi.waitFor(() => expect(options.$("unpaired-capture-access").hidden).toBe(false));
    click(options, options.$("revoke-capture-access"));
    await vi.waitFor(() =>
      expect(options.chrome.sent("revoke-capture-access")).toEqual([
        { type: "revoke-capture-access" },
      ]),
    );
    await waitForStatus(options, "HTTPS page access removed.");
    expect(options.status().kind).toBe("status-info");
  });

  it("shows the pairing with its gateway, scopes and profile name", async () => {
    const options = openOptions(pairedStorage());
    await vi.waitFor(() => expect(options.$("paired").style.display).toBe("block"));
    expect(options.$("pair-form").style.display).toBe("none");
    expect(options.$("paired-gateway").textContent).toBe("https://gateway.example.com");
    expect(options.$("paired-scopes").textContent).toBe("write:web");
    expect(options.input("profile-label").value).toBe("Personal");
    expect(options.$("save-profile-label").hidden).toBe(false);
    expect(options.$("profile-label-missing").hidden).toBe(true);
    expect(options.$("capture-permission-missing").hidden).toBe(true);
    expect(options.$("unpaired-capture-access").hidden).toBe(true);
  });

  it("asks a paired browser without a profile name to add one", async () => {
    const options = openOptions(pairedStorage({ [PROFILE_LABEL_KEY]: undefined }));
    delete options.chrome.storage[PROFILE_LABEL_KEY];
    await vi.waitFor(() => expect(options.$("paired").style.display).toBe("block"));
    await vi.waitFor(() => expect(options.$("profile-label-missing").hidden).toBe(false));
  });

  it("saves the profile name through the worker", async () => {
    const options = openOptions(pairedStorage());
    await vi.waitFor(() => expect(options.$("paired").style.display).toBe("block"));
    options.input("profile-label").value = "  Work  ";
    click(options, options.$("save-profile-label"));
    await vi.waitFor(() =>
      expect(options.chrome.sent("set-profile-label")).toEqual([
        { type: "set-profile-label", profileLabel: "Work" },
      ]),
    );
    await waitForStatus(options, "Chrome profile name saved.");
    expect(options.status().kind).toBe("status-ok");
  });

  it("refuses an empty profile name before asking the worker", async () => {
    const options = openOptions(pairedStorage());
    await vi.waitFor(() => expect(options.$("paired").style.display).toBe("block"));
    options.input("profile-label").value = "   ";
    click(options, options.$("save-profile-label"));
    await waitForStatus(options, "Could not save profile name: Enter this Chrome profile's name.");
    expect(options.chrome.sent("set-profile-label")).toEqual([]);
  });

  it("offers to repair missing HTTPS access and asks the worker to re-check after the grant", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.contentScriptRegistered = false;
    });
    await vi.waitFor(() => expect(options.$("capture-permission-missing").hidden).toBe(false));
    click(options, options.$("grant-capture-permission"));
    await vi.waitFor(() => expect(options.chrome.sent("check-now")).toHaveLength(1));
    expect(options.chrome.permissionRequests).toEqual([{ origins: ["https://*/*"] }]);
    await waitForStatus(
      options,
      "HTTPS page access granted. Reload any already-open page to start watching it.",
    );
  });

  it("reports a startup failure instead of a silently blank page", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = () => {
        throw new Error("worker unavailable");
      };
    });
    await waitForStatus(
      options,
      "Could not load extension settings: worker unavailable. Reload the extension and this page, then try again.",
    );
    expect(options.status().kind).toBe("status-error");
  });
});

describe("options — paired actions", () => {
  it("keeps pairing and local notes when the before-unpair check is cancelled", async () => {
    const beforeUnpair = vi.fn(async () => false);
    const options = openOptions(pairedStorage(), undefined, { beforeUnpair });
    await vi.waitFor(() => expect(options.$("paired").style.display).toBe("block"));
    click(options, options.$("unpair"));
    await vi.waitFor(() => expect(beforeUnpair).toHaveBeenCalledOnce());
    expect(options.chrome.sent("unpair")).toEqual([]);
    expect(options.chrome.storage[TOKEN_KEY]).toBe("invented-token");
    expect(options.$("paired").style.display).toBe("block");
  });

  it("keeps pairing when the before-unpair notes read fails", async () => {
    const options = openOptions(pairedStorage(), undefined, {
      beforeUnpair: async () => {
        throw new Error("Could not check unsent notes. Try unpairing again.");
      },
    });
    await vi.waitFor(() => expect(options.$("paired").style.display).toBe("block"));
    click(options, options.$("unpair"));
    await waitForStatus(
      options,
      "Unpair failed: Could not check unsent notes. Try unpairing again.",
    );
    expect(options.chrome.sent("unpair")).toEqual([]);
    expect(options.chrome.storage[TOKEN_KEY]).toBe("invented-token");
  });

  it("unpairs through the worker and returns to the form", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = (message) => {
        if (message.type === "unpair") {
          delete chrome.storage[PAIRING_KEY];
          delete chrome.storage[TOKEN_KEY];
          delete chrome.storage[CAPTURE_PERMISSION_STATE_KEY];
          chrome.hostPermission = false;
          return { ok: true };
        }
        return policyResponder(chrome.storage[PAIRING_KEY] ? ["bank.example"] : null)(message);
      };
    });
    await vi.waitFor(() => expect(options.exclusions()).toEqual(["bank.example"]));
    click(options, options.$("unpair"));
    await waitForStatus(options, "Unpaired. The extension will stop pushing until you pair again.");
    expect(options.chrome.sent("unpair")).toEqual([{ type: "unpair" }]);
    expect(options.$("pair-form").style.display).toBe("block");
    expect(options.$("paired").style.display).toBe("none");
    expect(options.exclusions()).toEqual([]);
    expect(options.$("exclusion-form").hidden).toBe(true);
  });

  it("names the page access Chrome kept after an unpair", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = (message) =>
        message.type === "unpair"
          ? { ok: true, warning: "Chrome kept HTTPS page access after the extension was unpaired" }
          : policyResponder(null)(message);
    });
    await vi.waitFor(() => expect(options.$("paired").style.display).toBe("block"));
    click(options, options.$("unpair"));
    await waitForStatus(
      options,
      "Unpaired, but Chrome could not remove page access: Chrome kept HTTPS page access after the extension was unpaired. Remove it in the extension's site-access settings.",
    );
    expect(options.status().kind).toBe("status-error");
  });
});

describe("options — staged connection and capture setup", () => {
  const gateway = {
    gatewayId: "00000000-0000-4000-8000-000000000001",
    publicOrigin: "https://gateway.example.com",
    displayName: "Example gateway",
    online: true,
  };
  const approved = {
    gatewayUrl: gateway.publicOrigin,
    pairingCode: "ABCDE12345",
    verificationCode: "123 456",
  };

  function readyForCapture(options: Options): void {
    options.input("profile-label").value = "Personal";
    options.input("capture-consent").checked = true;
    submit(options, options.$("capture-setup-form"));
  }

  function manualConnection(
    options: Options,
    gatewayUrl = gateway.publicOrigin,
    pairingCode = approved.pairingCode,
  ): void {
    options.input("gateway-url").value = gatewayUrl;
    options.input("pairing-code").value = pairingCode;
    submit(options, options.$("pair-form"));
  }

  function commitResponder(chrome: FakePageChrome): void {
    chrome.hostPermission = false;
    chrome.respond = (message) => {
      if (message.type === "pair-browser")
        commitPairing(chrome, message.gatewayUrl as string, message.profileLabel as string);
      return policyResponder([])(message);
    };
  }

  it("shows pairing codes first without hiding them before capture setup", async () => {
    const options = openOptions({}, (chrome) => {
      chrome.hostPermission = false;
    });
    await vi.waitFor(() => expect(options.$("pair-form").style.display).toBe("block"));
    expect(options.$("pair-form").closest("details")).toBeNull();
    expect(
      options.$("onboarding-connect").firstElementChild?.contains(options.$("pair-form")),
    ).toBe(true);
    expect(options.$("pair-submit").classList.contains("secondary")).toBe(false);
    expect(options.$("account-sign-in").classList.contains("secondary")).toBe(true);
    expect(options.$("capture-setup-form").hidden).toBe(true);
    expect(options.$("capture-disclosure").hidden).toBe(true);
    expect(options.$("settings-exclusions").hidden).toBe(true);
    expect(options.$("options-title").textContent).toBe("Connect to Omnesis");
    expect(options.chrome.permissionRequests).toEqual([]);
  });

  it("collects manual credentials before requesting page access or committing a pairing", async () => {
    const options = openOptions({}, commitResponder);
    manualConnection(options, "  https://Gateway.Example.com:7600/  ");
    await waitForStatus(options, "Choose your capture settings to finish connecting.");
    expect(options.$("onboarding-connect").hidden).toBe(true);
    expect(options.$("capture-setup-form").hidden).toBe(false);
    expect(options.$("capture-disclosure").hidden).toBe(false);
    expect(options.$("options-title").textContent).toBe("Set up browser capture");
    expect(options.$("setup-gateway").textContent).toBe(
      "Gateway: https://gateway.example.com:7600",
    );
    expect(options.$("setup-gateway").hidden).toBe(false);
    expect(options.input("capture-consent").disabled).toBe(false);
    expect(options.chrome.permissionRequests).toEqual([]);
    expect(options.chrome.sent("pair-browser")).toEqual([]);
    readyForCapture(options);
    await waitForStatus(options, "Paired. You can close this page.");
    expect(options.chrome.permissionRequests).toEqual([{ origins: ["https://*/*"] }]);
    expect(options.chrome.sent("pair-browser")).toEqual([
      {
        type: "pair-browser",
        gatewayUrl: "https://gateway.example.com:7600",
        pairingCode: approved.pairingCode,
        profileLabel: "Personal",
      },
    ]);
    expect(options.$("onboarding-connect").hidden).toBe(true);
    expect(options.$("capture-setup-actions").hidden).toBe(true);
    expect(options.$("capture-disclosure").hidden).toBe(true);
    expect(options.$("settings-exclusions").hidden).toBe(false);
    expect(options.$("save-profile-label").hidden).toBe(false);
    expect(options.$("options-title").textContent).toBe("Browser settings");
    expect(options.input("capture-consent").disabled).toBe(true);
    expect(options.$("setup-gateway").hidden).toBe(true);
    submit(options, options.$("capture-setup-form"));
    expect(options.chrome.sent("pair-browser")).toHaveLength(1);
  });

  it("requires consent and a profile only at the capture step", async () => {
    const options = openOptions({}, commitResponder);
    manualConnection(options);
    await waitForStatus(options, "Choose your capture settings to finish connecting.");
    submit(options, options.$("capture-setup-form"));
    await waitForStatus(
      options,
      "Could not start capture: Read the capture disclosure and confirm you want to start browser capture.",
    );
    options.input("capture-consent").checked = true;
    submit(options, options.$("capture-setup-form"));
    await waitForStatus(options, "Could not start capture: Enter this Chrome profile's name.");
    expect(options.chrome.permissionRequests).toEqual([]);
    expect(options.chrome.sent("pair-browser")).toEqual([]);
  });

  it("rejects invalid manual credentials before entering capture setup", async () => {
    const options = openOptions({}, (chrome) => {
      chrome.hostPermission = false;
    });
    manualConnection(options, "https://203.0.113.10:7600");
    await vi.waitFor(() => expect(options.status().text).toContain("trusted hostname"));
    expect(options.$("capture-setup-form").hidden).toBe(true);
    manualConnection(options, gateway.publicOrigin, "");
    await waitForStatus(options, "Could not continue: Enter the pairing code from your gateway.");
    expect(options.chrome.permissionRequests).toEqual([]);
    expect(options.chrome.sent("pair-browser")).toEqual([]);
  });

  it("requests only relay and selected gateway access before approval and capture consent", async () => {
    let approve!: (value: typeof approved) => void;
    const accountSignIn = {
      signIn: vi.fn<NonNullable<OptionsHooks["accountSignIn"]>["signIn"]>(async () => [gateway]),
      connect: vi.fn<NonNullable<OptionsHooks["accountSignIn"]>["connect"]>(
        async (_gateway, _signal, pending) => {
          pending("123 456");
          return new Promise<typeof approved>((resolve) => {
            approve = resolve;
          });
        },
      ),
    };
    const options = openOptions({}, commitResponder, { accountSignIn });
    click(options, options.$("account-sign-in"));
    await waitForStatus(options, "Choose the gateway to connect this browser to.");
    expect(accountSignIn.signIn).toHaveBeenCalledWith("Browser", expect.any(AbortSignal));
    expect(accountSignIn.connect).not.toHaveBeenCalled();
    expect(options.chrome.permissionRequests).toEqual([
      { origins: [`https://${new URL(DEFAULT_ACCOUNT_RELAY_URL).hostname}/*`] },
    ]);
    expect(options.chrome.hostPermission).toBe(false);
    expect(options.chrome.screenshotPermission).toBe(false);
    expect(options.$("capture-setup-form").hidden).toBe(true);
    const buttons = options.$("account-gateway-list").querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    click(options, buttons[0]);
    await waitForStatus(options, "Approve this browser on a device you already use.");
    expect(options.chrome.permissionRequests).toHaveLength(2);
    expect(options.chrome.permissionRequests[1]).toEqual({
      origins: ["https://gateway.example.com/*"],
    });
    expect(options.chrome.hostPermission).toBe(false);
    expect(options.$("account-verification-code").textContent).toBe("123 456");
    expect(options.$("account-confirm").hidden).toBe(true);
    approve(approved);
    await waitForStatus(options, "Confirm the codes matched to finish connecting.");
    expect(options.$("capture-setup-form").hidden).toBe(true);
    click(options, options.$("account-confirm"));
    await waitForStatus(options, "Choose your capture settings to finish connecting.");
    expect(options.$("capture-setup-form").hidden).toBe(false);
    expect(options.chrome.sent("pair-browser")).toEqual([]);
    expect(options.chrome.hostPermission).toBe(false);
    readyForCapture(options);
    await waitForStatus(options, "Paired. You can close this page.");
    expect(options.chrome.permissionRequests.at(-1)).toEqual({ origins: ["https://*/*"] });
    expect(options.chrome.sent("pair-browser")).toHaveLength(1);
    expect(options.chrome.hostPermission).toBe(true);
    expect(options.chrome.screenshotPermission).toBe(false);
    expect(options.chrome.permissionRequests).not.toContainEqual({ origins: ["<all_urls>"] });
    expect(options.$("settings-exclusions").hidden).toBe(false);
  });

  it("renders gateway names as plain text and connects only the selected one", async () => {
    const second = {
      ...gateway,
      gatewayId: "00000000-0000-4000-8000-000000000002",
      displayName: "<img src=x>",
      online: false,
    };
    const accountSignIn = {
      signIn: vi.fn(async () => [gateway, second]),
      connect: vi.fn<NonNullable<OptionsHooks["accountSignIn"]>["connect"]>(async () => approved),
    };
    const options = openOptions({}, commitResponder, { accountSignIn });
    click(options, options.$("account-sign-in"));
    await waitForStatus(options, "Choose the gateway to connect this browser to.");
    const buttons = options.$("account-gateway-list").querySelectorAll("button");
    expect(buttons[1].textContent).toBe("<img src=x> — Offline");
    expect(buttons[1].childElementCount).toBe(0);
    click(options, buttons[1]);
    await waitForStatus(options, "Confirm the codes matched to finish connecting.");
    expect(accountSignIn.connect).toHaveBeenCalledOnce();
    expect(accountSignIn.connect.mock.calls[0][0]).toEqual(second);
  });

  it("cancels sign-in and ignores its late completion without acquiring page access", async () => {
    let finish!: (value: (typeof gateway)[]) => void;
    let signal!: AbortSignal;
    const accountSignIn = {
      signIn: vi.fn(async (_label: string, current: AbortSignal) => {
        signal = current;
        return new Promise<(typeof gateway)[]>((resolve) => {
          finish = resolve;
        });
      }),
      connect: vi.fn(),
    };
    const options = openOptions({}, commitResponder, { accountSignIn });
    click(options, options.$("account-sign-in"));
    await vi.waitFor(() => expect(accountSignIn.signIn).toHaveBeenCalledOnce());
    click(options, options.$("account-cancel"));
    expect(signal.aborted).toBe(true);
    finish([gateway]);
    await waitForStatus(
      options,
      "Sign-in cancelled. Close the sign-in window if it is still open.",
    );
    expect(options.chrome.hostPermission).toBe(false);
    expect(accountSignIn.connect).not.toHaveBeenCalled();
    expect(options.chrome.sent("pair-browser")).toEqual([]);
    expect(options.$("capture-setup-form").hidden).toBe(true);
  });

  it("backs out of capture setup and discards pending credentials", async () => {
    const options = openOptions({}, commitResponder);
    manualConnection(options);
    await waitForStatus(options, "Choose your capture settings to finish connecting.");
    options.input("capture-consent").checked = true;
    click(options, options.$("setup-back"));
    await waitForStatus(options, "Connection setup cancelled. Choose how to connect again.");
    expect(options.$("onboarding-connect").hidden).toBe(false);
    expect(options.$("capture-setup-form").hidden).toBe(true);
    expect(options.input("capture-consent").checked).toBe(false);
    readyForCapture(options);
    expect(options.chrome.permissionRequests).toEqual([]);
    expect(options.chrome.sent("pair-browser")).toEqual([]);
  });

  it("keeps approved credentials on a failed commit so capture can retry", async () => {
    let attempt = 0;
    const options = openOptions({}, (chrome) => {
      chrome.hostPermission = false;
      chrome.respond = (message) => {
        if (message.type === "pair-browser") {
          if (++attempt === 1) return { ok: false, reason: "Pairing failed: request timed out" };
          commitPairing(chrome, message.gatewayUrl as string, message.profileLabel as string);
        }
        return policyResponder([])(message);
      };
    });
    manualConnection(options);
    await waitForStatus(options, "Choose your capture settings to finish connecting.");
    readyForCapture(options);
    await waitForStatus(options, "Could not start capture: Pairing failed: request timed out");
    expect(options.$("capture-setup-form").hidden).toBe(false);
    submit(options, options.$("capture-setup-form"));
    await waitForStatus(options, "Paired. You can close this page.");
    expect(options.chrome.sent("pair-browser")).toHaveLength(2);
    expect(options.chrome.sent("pair-browser")[0]).toEqual(options.chrome.sent("pair-browser")[1]);
  });

  it("offers Tailscale guidance once its hostname did not answer, and keeps the code available", async () => {
    let ack: Record<string, unknown> = { ok: false, reason: "Pairing failed: invalid code" };
    const options = openOptions({}, (chrome) => {
      chrome.hostPermission = false;
      chrome.respond = policyResponder([], () => ack);
    });
    await vi.waitFor(() => expect(options.$("pair-form").style.display).toBe("block"));
    expect(options.$("tailscale-guidance").hidden).toBe(true);
    manualConnection(options, "https://gateway.tail-example.ts.net:7600");
    await waitForStatus(options, "Choose your capture settings to finish connecting.");
    expect(options.$("tailscale-guidance").hidden).toBe(true);
    readyForCapture(options);
    await waitForStatus(options, "Could not start capture: Pairing failed: invalid code");
    expect(options.$("tailscale-guidance").hidden).toBe(true);
    ack = { ok: false, reason: "Connection failed", unanswered: true };
    await vi.waitFor(() =>
      expect((options.$("capture-start") as HTMLButtonElement).disabled).toBe(false),
    );
    submit(options, options.$("capture-setup-form"));
    await waitForStatus(options, "Could not start capture: Connection failed");
    expect(options.$("tailscale-guidance").hidden).toBe(false);
    expect(options.$("tailscale-guidance").textContent).toContain("For a private gateway");
    expect(options.input("pairing-code").value).toBe(approved.pairingCode);
    await vi.waitFor(() =>
      expect((options.$("setup-back") as HTMLButtonElement).disabled).toBe(false),
    );
    click(options, options.$("setup-back"));
    await waitForStatus(options, "Connection setup cancelled. Choose how to connect again.");
    manualConnection(options);
    await waitForStatus(options, "Choose your capture settings to finish connecting.");
    expect(options.$("tailscale-guidance").hidden).toBe(true);
  });

  it("prevents duplicate capture submissions while the worker commits", async () => {
    let release!: (ack: unknown) => void;
    const options = openOptions({}, (chrome) => {
      chrome.hostPermission = false;
      chrome.respond = (message) =>
        message.type === "pair-browser"
          ? new Promise((resolve) => {
              release = resolve;
            })
          : policyResponder(null)(message);
    });
    manualConnection(options);
    await waitForStatus(options, "Choose your capture settings to finish connecting.");
    readyForCapture(options);
    submit(options, options.$("capture-setup-form"));
    await vi.waitFor(() => expect(options.chrome.sent("pair-browser")).toHaveLength(1));
    expect((options.$("capture-start") as HTMLButtonElement).disabled).toBe(true);
    expect((options.$("setup-back") as HTMLButtonElement).disabled).toBe(true);
    click(options, options.$("setup-back"));
    release({ ok: false, reason: "Pairing failed: invalid or expired code" });
    await waitForStatus(
      options,
      "Could not start capture: Pairing failed: invalid or expired code",
    );
    expect((options.$("capture-start") as HTMLButtonElement).disabled).toBe(false);
  });

  it("surfaces a committed pairing's permission warning in ordinary Settings", async () => {
    const options = openOptions({}, (chrome) => {
      chrome.hostPermission = false;
      chrome.respond = (message) => {
        if (message.type === "pair-browser") {
          commitPairing(chrome, message.gatewayUrl as string, message.profileLabel as string);
          return { ok: true, warning: "Paired, but Chrome HTTPS page access needs repair" };
        }
        return policyResponder([])(message);
      };
    });
    manualConnection(options);
    await waitForStatus(options, "Choose your capture settings to finish connecting.");
    readyForCapture(options);
    await waitForStatus(
      options,
      "Paired, but Chrome HTTPS page access needs repair. Grant HTTPS page access below.",
    );
    expect(options.$("onboarding-connect").hidden).toBe(true);
    expect(options.$("capture-setup-actions").hidden).toBe(true);
    expect(options.status().kind).toBe("status-error");
  });

  it("reports an account without gateways and permits another attempt", async () => {
    const accountSignIn = { signIn: vi.fn(async () => []), connect: vi.fn() };
    const options = openOptions({}, commitResponder, { accountSignIn });
    click(options, options.$("account-sign-in"));
    await waitForStatus(
      options,
      "Sign-in failed: This account has no gateways. Connect your gateway to this Omnesis account, then try again.",
    );
    expect((options.$("account-sign-in") as HTMLButtonElement).disabled).toBe(false);
    expect(options.chrome.hostPermission).toBe(false);
  });
});

describe("options — shared exclusions", () => {
  it("says when the capture settings have not been loaded yet", async () => {
    const options = openOptions(pairedStorage());
    await vi.waitFor(() => expect(options.$("exclusion-form").hidden).toBe(false));
    expect(options.$("exclusions-empty").textContent).toBe(
      "Capture settings have not been loaded from the gateway yet.",
    );
    expect(options.$("exclusions-empty").style.display).toBe("block");
  });

  it("renders the gateway's list as plain text with a remove control per entry", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = policyResponder([]);
    });
    await vi.waitFor(() => expect(options.$("exclusion-form").hidden).toBe(false));
    expect(options.$("exclusions-empty").textContent).toBe("No domains excluded yet.");

    let excluded = ["bank.example", "<img src=x>.example.com"];
    const withList = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = policyResponder(excluded, (message) => {
        if (message.type === "remove-excluded-domain") {
          excluded = excluded.filter((domain) => domain !== message.domain);
          chrome.respond = policyResponder(excluded);
        }
        return { ok: true, purged: 0 };
      });
    });
    await vi.waitFor(() =>
      expect(withList.exclusions()).toEqual(["bank.example", "<img src=x>.example.com"]),
    );
    expect(withList.$("exclusions-empty").style.display).toBe("none");
    const items = [...withList.$("exclusions").querySelectorAll("li")];
    expect(items[1].querySelector("span")?.childElementCount).toBe(0);
    const remove = items[0].querySelector("button") as HTMLButtonElement;
    expect(remove.textContent).toBe("Remove");
    expect(remove.getAttribute("type")).toBe("button");

    click(withList, remove);
    await vi.waitFor(() =>
      expect(withList.chrome.sent("remove-excluded-domain")).toEqual([
        { type: "remove-excluded-domain", domain: "bank.example" },
      ]),
    );
    await waitForStatus(withList, "bank.example is no longer excluded in any paired browser.");
    await vi.waitFor(() => expect(withList.exclusions()).toEqual(["<img src=x>.example.com"]));
  });

  it("adds a domain with the purge choice and reports the deleted pages", async () => {
    let excluded: string[] = [];
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = policyResponder(excluded, (message) => {
        if (message.type === "add-excluded-domain") {
          excluded = [...excluded, "news.example.com"];
          chrome.respond = policyResponder(excluded);
          return { ok: true, purged: message.purge ? 3 : 0 };
        }
        return { ok: true, purged: 0 };
      });
    });
    await vi.waitFor(() => expect(options.$("exclusion-form").hidden).toBe(false));
    options.input("exclusion-input").value = "  News.Example.com  ";
    options.input("exclusion-purge").checked = true;
    submit(options, options.$("exclusion-form"));
    await vi.waitFor(() =>
      expect(options.chrome.sent("add-excluded-domain")).toEqual([
        { type: "add-excluded-domain", input: "  News.Example.com  ", purge: true },
      ]),
    );
    await waitForStatus(
      options,
      "news.example.com is excluded in every paired browser; 3 captured pages deleted.",
    );
    expect(options.status().kind).toBe("status-ok");
    expect(options.input("exclusion-input").value).toBe("");
    await vi.waitFor(() => expect(options.exclusions()).toEqual(["news.example.com"]));
  });

  it("adds a domain without purging and says so", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = policyResponder([]);
    });
    await vi.waitFor(() => expect(options.$("exclusion-form").hidden).toBe(false));
    options.input("exclusion-input").value = "docs.example.org";
    // linkedom reports an untouched checkbox as `undefined`; a browser says false.
    options.input("exclusion-purge").checked = false;
    submit(options, options.$("exclusion-form"));
    await waitForStatus(options, "docs.example.org is excluded in every paired browser.");
    expect(options.chrome.sent("add-excluded-domain")).toEqual([
      { type: "add-excluded-domain", input: "docs.example.org", purge: false },
    ]);
  });

  it("refuses an invalid domain locally and reports a worker refusal", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = policyResponder([], () => ({ ok: false, reason: "Not a valid domain" }));
    });
    await vi.waitFor(() => expect(options.$("exclusion-form").hidden).toBe(false));
    options.input("exclusion-input").value = "not a domain!!";
    submit(options, options.$("exclusion-form"));
    await waitForStatus(options, '"not a domain!!" isn\'t a valid domain.');
    expect(options.chrome.sent("add-excluded-domain")).toEqual([]);

    options.input("exclusion-input").value = "shop.example.net";
    submit(options, options.$("exclusion-form"));
    await waitForStatus(options, "Could not update exclusions: Not a valid domain");
    expect(options.status().kind).toBe("status-error");
    expect(options.input("exclusion-input").value).toBe("shop.example.net");
  });
});

describe("options — page screenshots", () => {
  function screenshotResponder(
    chrome: FakePageChrome,
    initial: boolean,
  ): { current: () => boolean } {
    let enabled = initial;
    chrome.respond = (message) => {
      if (message.type === "read-policy") {
        return { policy: policyBody({ screenshots: { enabled } }), fetchedAt: 1 };
      }
      if (message.type === "set-screenshots") {
        enabled = message.enabled === true;
        return { ok: true };
      }
      return { ok: true, purged: 0 };
    };
    return { current: () => enabled };
  }

  it("is off and unavailable before pairing, and says why", async () => {
    const options = openOptions({});
    await vi.waitFor(() =>
      expect(options.$("screenshots-hint").textContent).toBe(
        "Pair this browser to change this setting for your paired browsers.",
      ),
    );
    expect(options.input("screenshots-toggle").disabled).toBe(true);
    expect(options.input("screenshots-toggle").checked).toBe(false);
  });

  it("stays off on a gateway too old to have the setting, and says it needs an update", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = (message) =>
        message.type === "read-policy"
          ? { policy: { ...policyBody(), screenshots: undefined }, fetchedAt: 1 }
          : { ok: true, purged: 0 };
    });
    await vi.waitFor(() =>
      expect(options.$("screenshots-hint").textContent).toBe(
        "Your gateway needs an update before page screenshots can be turned on.",
      ),
    );
    expect(options.input("screenshots-toggle").disabled).toBe(true);
  });

  it("explains that screenshots are not redacted and are deleted with their page", () => {
    const { document } = loadPage("options.html");
    const text = document.body.textContent?.replace(/\s+/g, " ") ?? "";
    expect(text).toContain("Save a screenshot of each page");
    expect(text).toContain("Screenshots are not redacted the way captured text is");
    expect(text).toContain("A screenshot is deleted with its page.");
  });

  it("shows the shared setting and switches it on through the worker", async () => {
    let state: { current: () => boolean } | undefined;
    const options = openOptions(pairedStorage(), (chrome) => {
      state = screenshotResponder(chrome, false);
    });
    await vi.waitFor(() => expect(options.input("screenshots-toggle").disabled).toBe(false));
    expect(options.input("screenshots-toggle").checked).toBe(false);

    options.input("screenshots-toggle").checked = true;
    options.input("screenshots-toggle").dispatchEvent(new options.window.Event("change"));
    await vi.waitFor(() =>
      expect(options.chrome.sent("set-screenshots")).toEqual([
        { type: "set-screenshots", enabled: true },
      ]),
    );
    await waitForStatus(
      options,
      "Every paired browser now saves a screenshot of each page it captures.",
    );
    expect(state?.current()).toBe(true);
    await vi.waitFor(() => expect(options.input("screenshots-toggle").checked).toBe(true));
  });

  it("asks Chrome for the screenshot grant first and turns nothing on when it is refused", async () => {
    let state: { current: () => boolean } | undefined;
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.grantScreenshots = false;
      state = screenshotResponder(chrome, false);
    });
    await vi.waitFor(() => expect(options.input("screenshots-toggle").disabled).toBe(false));
    options.input("screenshots-toggle").checked = true;
    options.input("screenshots-toggle").dispatchEvent(new options.window.Event("change"));
    await waitForStatus(
      options,
      "Chrome did not allow screenshots in this browser, so they were not turned on.",
    );
    expect(options.chrome.permissionRequests).toContainEqual({ origins: ["<all_urls>"] });
    expect(options.chrome.sent("set-screenshots")).toEqual([]);
    expect(state?.current()).toBe(false);
  });

  it("says when the gateway cannot store screenshots, and offers no switch", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = (message) =>
        message.type === "read-policy"
          ? {
              policy: policyBody({ screenshots: { enabled: false, available: false } }),
              fetchedAt: 1,
            }
          : { ok: true, purged: 0 };
    });
    await vi.waitFor(() =>
      expect(options.$("screenshots-hint").textContent).toBe(
        "Your gateway cannot store screenshots right now, so none are taken.",
      ),
    );
    expect(options.input("screenshots-toggle").disabled).toBe(true);
    expect(options.$("allow-screenshots").hidden).toBe(true);
  });

  it("offers this browser the grant when screenshots are already on for the others", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      screenshotResponder(chrome, true);
    });
    await vi.waitFor(() => expect(options.$("allow-screenshots").hidden).toBe(false));
    expect(options.$("screenshots-hint").textContent).toBe(
      "Screenshots are on for your paired browsers, but Chrome has not allowed this browser to take them.",
    );
    click(options, options.$("allow-screenshots"));
    await waitForStatus(options, "This browser now takes page screenshots.");
    await vi.waitFor(() => expect(options.$("allow-screenshots").hidden).toBe(true));
  });

  it("reports a refusal and shows the setting the gateway still holds", async () => {
    const options = openOptions(pairedStorage(), (chrome) => {
      chrome.respond = (message) =>
        message.type === "read-policy"
          ? { policy: policyBody(), fetchedAt: 1 }
          : { ok: false, reason: "gateway unreachable" };
    });
    await vi.waitFor(() => expect(options.input("screenshots-toggle").disabled).toBe(false));
    options.input("screenshots-toggle").checked = true;
    options.input("screenshots-toggle").dispatchEvent(new options.window.Event("change"));
    await waitForStatus(options, "Could not change screenshots: gateway unreachable");
    await vi.waitFor(() => expect(options.input("screenshots-toggle").checked).toBe(false));
  });
});
