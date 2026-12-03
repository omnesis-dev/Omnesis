// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./chrome-api.js";
import { normalizeCaptureDomain } from "@omnesis/provider-web/capture-policy";
import { normalizeGatewayUrl } from "../push/index.js";
import { isLikelyTailscaleAddress } from "./tailscale-guidance.js";
import { loadConfig, loadProfileLabel, normalizeProfileLabel } from "./storage.js";
import {
  BrowserAccountSignIn,
  DEFAULT_ACCOUNT_RELAY_URL,
  type GatewayChoice,
} from "./account-signin.js";
import {
  hasCapturePermission,
  needsCapturePermissionRepair,
  requestAccountPermission,
  requestCapturePermission,
} from "./host-permission.js";
import { hasCaptureAccess } from "./content-registration.js";
import {
  commitBrowserPairing,
  grantCaptureAccess,
  loadInitialOptionsState,
  revokeUnpairedCaptureAccess,
  saveBrowserProfileLabel,
  unpairBrowser,
  withBestEffortRefresh,
} from "./options-actions.js";
import { installScreenshotSettings } from "./screenshot-settings.js";
import type {
  CapturePolicySnapshot,
  ExclusionAck,
  OptionsToSwMessage,
  PauseAck,
} from "./messages.js";

/**
 * Options / pairing page controller.
 *
 * Connects through account sign-in or a pasted pairing code. Account sign-in
 * requires approval on an existing device and an explicit code comparison
 * before asking the worker to redeem and commit its restricted capture grant.
 *
 * IP literals are rejected before the network call (see `normalizeGatewayUrl`):
 * the gateway's certificate covers its trusted hostname, not a bare IP.
 *
 * The page and the `chrome` API are parameters of {@link initOptions} so the
 * controller runs against `options.html` parsed under Node as well as in the
 * real options tab.
 */

/** The slice of the `chrome.*` API the options page touches directly. */
export interface OptionsChrome {
  runtime: {
    sendMessage<T = unknown>(message: unknown): Promise<T>;
  };
}

export interface OptionsHooks {
  beforeUnpair?: () => Promise<boolean>;
  accountSignIn?: Pick<BrowserAccountSignIn, "signIn" | "connect">;
}

/** Wire the options document and load both of its views. */
export function initOptions(
  document: Document,
  chrome: OptionsChrome,
  hooks: OptionsHooks = {},
): void {
  let pairingInFlight = false;
  let accountController: AbortController | null = null;
  let accountClient: Pick<BrowserAccountSignIn, "signIn" | "connect"> | undefined;
  let captureInFlight = false;
  let pendingConnection: { gatewayUrl: string; pairingCode: string } | null = null;
  let accountConnecting = false;
  let approvedAccount: Awaited<ReturnType<BrowserAccountSignIn["connect"]>> | null = null;

  const pairingActions = {
    requestPermission: requestCapturePermission,
    send: (message: OptionsToSwMessage) => chrome.runtime.sendMessage(message),
  };

  function $(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) throw new Error(`missing element #${id}`);
    return el;
  }

  function setStatus(message: string, kind: "ok" | "error" | "info"): void {
    const el = $("status");
    el.textContent = message;
    el.className = `status status-${kind}`;
    el.hidden = false;
    $("account-status").hidden = true;
  }

  /** Show account progress beside its controls and success beside the paired state. */
  function setAccountStatus(message: string, kind: "ok" | "error" | "info"): void {
    setStatus(message, kind);
    const el = $("account-status");
    el.textContent = message;
    el.className = `status status-${kind}`;
    el.hidden = false;
    $("status").hidden = !$("account-pairing").hidden;
  }

  const screenshotSettings = installScreenshotSettings({
    element: $,
    setStatus,
    send: (message) => chrome.runtime.sendMessage<PauseAck>(message),
    refresh: refreshExclusions,
  });

  /** A pairing change decides whether there are shared exclusions to show. */
  async function refreshPairedAndExclusions(): Promise<void> {
    await refreshPairedState();
    await refreshExclusions();
  }

  async function refreshPairedState(): Promise<void> {
    const [config, profileLabel] = await Promise.all([loadConfig(), loadProfileLabel()]);
    if (config && (pendingConnection || accountController)) resetAccountSetup();
    const setup = !config && pendingConnection !== null;
    const pairedBlock = $("paired") as HTMLDivElement;
    const form = $("pair-form") as HTMLFormElement;
    const missingPermission = $("capture-permission-missing") as HTMLDivElement;
    const unpairedAccess = $("unpaired-capture-access") as HTMLDivElement;
    const profileInput = $("profile-label") as HTMLInputElement;
    const saveProfileLabel = $("save-profile-label") as HTMLButtonElement;
    if (profileLabel && (!setup || !profileInput.value)) profileInput.value = profileLabel;
    saveProfileLabel.hidden = !config;
    $("profile-label-missing").hidden = !config || profileLabel !== null;
    $("onboarding-connect").hidden = Boolean(config) || setup;
    $("capture-setup-form").hidden = !config && !setup;
    $("capture-setup-actions").hidden = Boolean(config);
    $("account-pairing").hidden = Boolean(config) || setup;
    $("capture-disclosure").hidden = Boolean(config) || !setup;
    // A hidden required checkbox must not trap Enter in the editable profile
    // field once this same form is serving ordinary paired Settings.
    ($("capture-consent") as HTMLInputElement).disabled = !setup;
    $("settings-exclusions").hidden = !config;
    $("options-title").textContent = config
      ? "Browser settings"
      : setup
        ? "Set up browser capture"
        : "Connect to Omnesis";
    $("options-description").textContent = config
      ? "Manage this browser’s connection and capture settings."
      : setup
        ? "Choose a profile name and confirm what this browser may capture."
        : "Create a Browser extension pairing code in Settings → Devices on your gateway.";
    $("setup-gateway").hidden = !setup;
    $("setup-gateway").textContent =
      setup && pendingConnection ? `Gateway: ${pendingConnection.gatewayUrl}` : "";
    $("tailscale-guidance").hidden =
      !setup || !pendingConnection || !isLikelyTailscaleAddress(pendingConnection.gatewayUrl);
    form.style.display = config || setup ? "none" : "block";
    pairedBlock.style.display = config ? "block" : "none";
    if (config) {
      $("paired-gateway").textContent = config.gatewayUrl;
      $("paired-scopes").textContent = config.scopes.join(", ");
      missingPermission.hidden = !needsCapturePermissionRepair(true, await hasCaptureAccess());
      unpairedAccess.hidden = true;
    } else {
      missingPermission.hidden = true;
      unpairedAccess.hidden = !(await hasCapturePermission());
    }
  }

  function resetAccountSetup(): void {
    accountController?.abort();
    accountController = null;
    accountClient = undefined;
    accountConnecting = false;
    approvedAccount = null;
    pendingConnection = null;
    pairingInFlight = false;
    ($("capture-consent") as HTMLInputElement).checked = false;
    ($("account-sign-in") as HTMLButtonElement).disabled = false;
    ($("pair-submit") as HTMLButtonElement).disabled = false;
    $("account-cancel").hidden = true;
    $("account-gateways").hidden = true;
    $("account-verification").hidden = true;
    $("account-confirm").hidden = true;
    $("account-gateway-list").replaceChildren();
  }

  function accountCaptureConsent(): void {
    if (!($("capture-consent") as HTMLInputElement).checked)
      throw new Error("Read the capture disclosure and confirm you want to start browser capture.");
  }

  function accountFailure(error: unknown, controller: AbortController): void {
    if (accountController !== controller || controller.signal.aborted) return;
    resetAccountSetup();
    // Reflect any previously granted capture access when returning to Connect.
    void refreshPairedState().catch(() => {});
    setAccountStatus(
      `Sign-in failed: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
  }

  async function connectAccountGateway(
    gateway: GatewayChoice,
    controller: AbortController,
  ): Promise<void> {
    if (
      accountController !== controller ||
      controller.signal.aborted ||
      !accountClient ||
      accountConnecting
    )
      return;
    accountConnecting = true;
    $("account-gateways").hidden = true;
    setAccountStatus(`Connecting to ${gateway.displayName ?? gateway.publicOrigin}…`, "info");
    try {
      // Gateway access is requested from this gateway button’s click gesture.
      await requestAccountPermission(gateway.publicOrigin);
      if (accountController !== controller || controller.signal.aborted) return;
      const result = await accountClient.connect(gateway, controller.signal, (code) => {
        if (accountController !== controller || controller.signal.aborted) return;
        $("account-verification").hidden = false;
        $("account-verification-code").textContent = code;
        $("account-verification-state").textContent = "Waiting for your approval…";
        setAccountStatus("Approve this browser on a device you already use.", "info");
      });
      if (accountController !== controller || controller.signal.aborted) return;
      approvedAccount = result;
      $("account-verification").hidden = false;
      $("account-verification-code").textContent = result.verificationCode;
      $("account-verification-state").textContent =
        "Approved. Confirm that this is the code you compared on your other device.";
      $("account-confirm").hidden = false;
      setAccountStatus("Confirm the codes matched to finish connecting.", "info");
    } catch (error) {
      accountFailure(error, controller);
    }
  }

  async function onAccountSignIn(): Promise<void> {
    if (pairingInFlight) return;
    const controller = new AbortController();
    try {
      accountController = controller;
      pairingInFlight = true;
      ($("account-sign-in") as HTMLButtonElement).disabled = true;
      ($("pair-submit") as HTMLButtonElement).disabled = true;
      $("account-cancel").hidden = false;
      setAccountStatus("Sign in with Google or a passkey in the Omnesis window.", "info");
      // Authentication needs only the relay’s origin. Broad page access is a
      // separate choice after connection approval, in the capture setup step.
      await requestAccountPermission(DEFAULT_ACCOUNT_RELAY_URL);
      if (accountController !== controller || controller.signal.aborted) return;
      accountClient = hooks.accountSignIn ?? new BrowserAccountSignIn();
      const gateways = await accountClient.signIn("Browser", controller.signal);
      if (accountController !== controller || controller.signal.aborted) return;
      if (gateways.length === 0)
        throw new Error(
          "This account has no gateways. Connect your gateway to this Omnesis account, then try again.",
        );
      const list = $("account-gateway-list");
      list.replaceChildren();
      for (const gateway of gateways) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "secondary account-gateway";
        button.textContent = `${gateway.displayName ?? gateway.publicOrigin} — ${gateway.online ? "Online" : "Offline"}`;
        button.addEventListener("click", () => void connectAccountGateway(gateway, controller));
        list.appendChild(button);
      }
      $("account-gateways").hidden = false;
      setAccountStatus("Choose the gateway to connect this browser to.", "info");
    } catch (error) {
      if (controller.signal.aborted) return;
      if (accountController === null && !pairingInFlight)
        setAccountStatus(
          `Sign-in failed: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
      else accountFailure(error, controller);
    }
  }

  async function onConfirmAccount(): Promise<void> {
    const result = approvedAccount;
    const controller = accountController;
    if (!result || !controller || controller.signal.aborted) return;
    try {
      pendingConnection = { gatewayUrl: result.gatewayUrl, pairingCode: result.pairingCode };
      await refreshPairedState();
      setStatus("Choose your capture settings to finish connecting.", "info");
    } catch (error) {
      pendingConnection = null;
      setAccountStatus(
        `Could not continue: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  /** Manual connection collects credentials before asking about page capture. */
  async function onSubmit(event: Event): Promise<void> {
    event.preventDefault();
    if (pairingInFlight) return;
    try {
      const gatewayUrl = normalizeGatewayUrl(($("gateway-url") as HTMLInputElement).value);
      const pairingCode = ($("pairing-code") as HTMLInputElement).value.trim();
      if (!pairingCode || pairingCode.length > 256)
        throw new Error("Enter the pairing code from your gateway.");
      pendingConnection = { gatewayUrl, pairingCode };
      pairingInFlight = true;
      await refreshPairedState();
      setStatus("Choose your capture settings to finish connecting.", "info");
    } catch (error) {
      pendingConnection = null;
      pairingInFlight = false;
      setStatus(
        `Could not continue: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  /** Only this explicit capture action may request all HTTPS access and redeem. */
  async function onCaptureSetup(event: Event): Promise<void> {
    event.preventDefault();
    const pending = pendingConnection;
    if (!pending || captureInFlight) return;
    const submit = $("capture-start") as HTMLButtonElement;
    const back = $("setup-back") as HTMLButtonElement;
    try {
      accountCaptureConsent();
      const profileLabel = normalizeProfileLabel(($("profile-label") as HTMLInputElement).value);
      if (!profileLabel) throw new Error("Enter this Chrome profile's name.");
      captureInFlight = true;
      submit.disabled = true;
      back.disabled = true;
      setStatus("Starting browser capture…", "info");
      // commitBrowserPairing begins the Chrome permission request synchronously
      // within this submit gesture, before any asynchronous work.
      const warning = await withBestEffortRefresh(
        () =>
          commitBrowserPairing(
            pending.gatewayUrl,
            pending.pairingCode,
            profileLabel,
            pairingActions,
          ),
        refreshPairedAndExclusions,
      );
      resetAccountSetup();
      setStatus(
        warning ? `${warning}. Grant HTTPS page access below.` : "Paired. You can close this page.",
        warning ? "error" : "ok",
      );
      await pairingActions.send({ type: "check-now" }).catch(() => {});
    } catch (error) {
      // Keep the approved code so an unknown redemption outcome retries with
      // the worker’s existing idempotency key rather than losing credentials.
      setStatus(
        `Could not start capture: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
      await refreshPairedState().catch(() => {});
    } finally {
      captureInFlight = false;
      submit.disabled = false;
      back.disabled = false;
    }
  }

  async function onSetupBack(): Promise<void> {
    if (captureInFlight) return;
    resetAccountSetup();
    try {
      await refreshPairedState();
      setStatus("Connection setup cancelled. Choose how to connect again.", "info");
    } catch (error) {
      setStatus(
        `Could not load connection settings: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  async function onSaveProfileLabel(): Promise<void> {
    try {
      await withBestEffortRefresh(
        () =>
          saveBrowserProfileLabel(($("profile-label") as HTMLInputElement).value, pairingActions),
        refreshPairedState,
      );
      setStatus("Chrome profile name saved.", "ok");
    } catch (error) {
      setStatus(
        `Could not save profile name: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  async function onUnpair(): Promise<void> {
    try {
      if (hooks.beforeUnpair && !(await hooks.beforeUnpair())) return;
      const permissionWarning = await withBestEffortRefresh(
        () => unpairBrowser(pairingActions),
        refreshPairedAndExclusions,
      );
      setStatus(
        permissionWarning
          ? `Unpaired, but Chrome could not remove page access: ${permissionWarning}. Remove it in the extension's site-access settings.`
          : "Unpaired. The extension will stop pushing until you pair again.",
        permissionWarning ? "error" : "info",
      );
    } catch (error) {
      setStatus(
        `Unpair failed: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  async function onRevokeCaptureAccess(): Promise<void> {
    try {
      const warning = await withBestEffortRefresh(
        () => revokeUnpairedCaptureAccess(pairingActions),
        refreshPairedState,
      );
      setStatus(
        warning
          ? `Chrome could not remove page access: ${warning}. Remove it in the extension's site-access settings.`
          : "HTTPS page access removed.",
        warning ? "error" : "info",
      );
    } catch (error) {
      setStatus(
        `Could not remove page access: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  async function onGrantCapturePermission(): Promise<void> {
    try {
      await withBestEffortRefresh(() => grantCaptureAccess(pairingActions), refreshPairedState);
      setStatus(
        "HTTPS page access granted. Reload any already-open page to start watching it.",
        "ok",
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setStatus(`Could not grant page access: ${detail}`, "error");
      return;
    }
  }

  /**
   * Render the shared exclusions with a remove button per entry. The list is the
   * gateway's, read through the worker's copy of the policy; an unpaired browser
   * has none to show.
   */
  async function refreshExclusions(): Promise<void> {
    const snapshot = (await chrome.runtime.sendMessage<CapturePolicySnapshot>({
      type: "read-policy",
    } satisfies OptionsToSwMessage)) ?? { policy: null, fetchedAt: null };
    const list = snapshot.policy?.excludedDomains ?? [];
    const ul = $("exclusions");
    ul.replaceChildren();
    const empty = $("exclusions-empty") as HTMLParagraphElement;
    const paired = (await loadConfig()) !== null;
    empty.textContent = !paired
      ? "Pair this browser to manage the exclusions shared by your paired browsers."
      : snapshot.policy === null
        ? "Capture settings have not been loaded from the gateway yet."
        : "No domains excluded yet.";
    empty.style.display = list.length ? "none" : "block";
    ($("exclusion-form") as HTMLFormElement).hidden = !paired;
    await screenshotSettings.render(paired, snapshot);
    for (const domain of list) {
      const li = document.createElement("li");
      li.className = "exclusion-item";

      const name = document.createElement("span");
      name.textContent = domain; // textContent — never interpolate a stored value as markup
      li.appendChild(name);

      const remove = document.createElement("button");
      remove.className = "secondary chip";
      remove.type = "button";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        void (async () => {
          try {
            const result = await chrome.runtime.sendMessage<ExclusionAck>({
              type: "remove-excluded-domain",
              domain,
            } satisfies OptionsToSwMessage);
            if (!result?.ok) {
              setStatus(
                `Could not update exclusions: ${result?.reason ?? "worker unavailable"}`,
                "error",
              );
              return;
            }
            setStatus(`${domain} is no longer excluded in any paired browser.`, "info");
            await refreshExclusions();
          } catch (error) {
            setStatus(
              `Could not update exclusions: ${error instanceof Error ? error.message : String(error)}`,
              "error",
            );
          }
        })();
      });
      li.appendChild(remove);
      ul.appendChild(li);
    }
  }

  async function onAddExclusion(event: Event): Promise<void> {
    event.preventDefault();
    const input = $("exclusion-input") as HTMLInputElement;
    const purge = ($("exclusion-purge") as HTMLInputElement).checked;
    const domain = normalizeCaptureDomain(input.value);
    if (domain === "") {
      setStatus(`"${input.value}" isn't a valid domain.`, "error");
      return;
    }
    try {
      const result = await chrome.runtime.sendMessage<ExclusionAck>({
        type: "add-excluded-domain",
        input: input.value,
        purge,
      } satisfies OptionsToSwMessage);
      if (!result?.ok) {
        setStatus(
          `Could not update exclusions: ${result?.reason ?? "worker unavailable"}`,
          "error",
        );
        return;
      }
      input.value = "";
      setStatus(
        purge
          ? `${domain} is excluded in every paired browser; ${result.purged} captured page${result.purged === 1 ? "" : "s"} deleted.`
          : `${domain} is excluded in every paired browser.`,
        "ok",
      );
      await refreshExclusions();
    } catch (error) {
      setStatus(
        `Could not update exclusions: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  ($("pair-form") as HTMLFormElement).addEventListener("submit", (e) => void onSubmit(e));
  $("capture-setup-form").addEventListener("submit", (e) => void onCaptureSetup(e));
  $("setup-back").addEventListener("click", () => void onSetupBack());
  $("account-sign-in").addEventListener("click", () => void onAccountSignIn());
  $("account-confirm").addEventListener("click", () => void onConfirmAccount());
  $("account-cancel").addEventListener("click", () => {
    if (($("account-cancel") as HTMLButtonElement).disabled) return;
    resetAccountSetup();
    setAccountStatus("Sign-in cancelled. Close the sign-in window if it is still open.", "info");
    void refreshPairedState().catch(() => {});
  });
  document.defaultView?.addEventListener("pagehide", () => accountController?.abort());
  ($("unpair") as HTMLButtonElement).addEventListener("click", () => void onUnpair());
  ($("save-profile-label") as HTMLButtonElement).addEventListener(
    "click",
    () => void onSaveProfileLabel(),
  );
  ($("revoke-capture-access") as HTMLButtonElement).addEventListener(
    "click",
    () => void onRevokeCaptureAccess(),
  );
  ($("grant-capture-permission") as HTMLButtonElement).addEventListener(
    "click",
    () => void onGrantCapturePermission(),
  );
  ($("exclusion-form") as HTMLFormElement).addEventListener(
    "submit",
    (e) => void onAddExclusion(e),
  );
  void loadInitialOptionsState(refreshPairedState, refreshExclusions).then((error) => {
    if (error) {
      setStatus(
        `Could not load extension settings: ${error}. Reload the extension and this page, then try again.`,
        "error",
      );
    }
  });
}
