// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { screenshotsEnabled } from "@omnesis/provider-web/capture-policy";
import { hasScreenshotPermission, requestScreenshotPermission } from "./host-permission.js";
import type { CapturePolicySnapshot, OptionsToSwMessage, PauseAck } from "./messages.js";

interface ScreenshotSettingsDependencies {
  element(id: string): HTMLElement;
  setStatus(message: string, kind: "ok" | "error" | "info"): void;
  send(
    message: Extract<OptionsToSwMessage, { type: "set-screenshots" }>,
  ): Promise<PauseAck | undefined>;
  refresh(): Promise<void>;
}

/** The paired browser’s shared screenshot setting and separate Chrome permission. */
export function installScreenshotSettings({
  element,
  setStatus,
  send,
  refresh,
}: ScreenshotSettingsDependencies): {
  render(paired: boolean, snapshot: CapturePolicySnapshot): Promise<void>;
} {
  /** Whether this browser holds Chrome's screenshot grant, read at each render. */
  let screenshotGrant = false;

  /** The shared screenshot switch, as the worker's copy of the policy has it. */
  async function renderScreenshots(
    paired: boolean,
    snapshot: CapturePolicySnapshot,
  ): Promise<void> {
    const toggle = element("screenshots-toggle") as HTMLInputElement;
    const hint = element("screenshots-hint");
    const allow = element("allow-screenshots") as HTMLButtonElement;
    screenshotGrant = await hasScreenshotPermission().catch(() => false);
    const enabled = snapshot.policy !== null && screenshotsEnabled(snapshot.policy);
    const unavailable = snapshot.policy?.screenshots?.available === false;
    // A gateway older than page screenshots sends no `screenshots` block and
    // has no route to turn them on.
    const unsupported = snapshot.policy !== null && snapshot.policy.screenshots === undefined;
    toggle.disabled = !paired || snapshot.policy === null || unavailable || unsupported;
    toggle.checked = enabled;
    allow.hidden = !paired || !enabled || screenshotGrant;
    hint.textContent = !paired
      ? "Pair this browser to change this setting for your paired browsers."
      : snapshot.policy === null
        ? "Capture settings have not been loaded from the gateway yet."
        : unsupported
          ? "Your gateway needs an update before page screenshots can be turned on."
          : unavailable
            ? "Your gateway cannot store screenshots right now, so none are taken."
            : enabled && !screenshotGrant
              ? "Screenshots are on for your paired browsers, but Chrome has not allowed this browser to take them."
              : "This setting is shared by every browser paired to this gateway. Chrome asks each browser for permission to take screenshots.";
  }

  /** Ask Chrome for the screenshot grant; must be called inside the click. */
  function askForScreenshotGrant(): Promise<boolean> {
    return requestScreenshotPermission().catch(() => false);
  }

  async function onAllowScreenshots(): Promise<void> {
    const granted = await askForScreenshotGrant();
    setStatus(
      granted
        ? "This browser now takes page screenshots."
        : "Chrome did not allow screenshots in this browser.",
      granted ? "ok" : "error",
    );
    await refresh();
  }

  async function onToggleScreenshots(): Promise<void> {
    const toggle = element("screenshots-toggle") as HTMLInputElement;
    const enabled = toggle.checked;
    // Chrome only shows its permission prompt from inside the user's click,
    // so the grant is asked for before anything is awaited.
    const grant = enabled && !screenshotGrant ? askForScreenshotGrant() : Promise.resolve(true);
    toggle.disabled = true;
    try {
      if (!(await grant)) {
        setStatus(
          "Chrome did not allow screenshots in this browser, so they were not turned on.",
          "error",
        );
        await refresh();
        return;
      }
      const result = await send({
        type: "set-screenshots",
        enabled,
      } satisfies OptionsToSwMessage);
      if (!result?.ok) {
        setStatus(
          `Could not change screenshots: ${result?.reason ?? "worker unavailable"}`,
          "error",
        );
      } else {
        setStatus(
          enabled
            ? "Every paired browser now saves a screenshot of each page it captures."
            : "Paired browsers no longer save page screenshots. Saved ones stay with their pages.",
          "ok",
        );
      }
    } catch (error) {
      setStatus(
        `Could not change screenshots: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
    await refresh();
  }

  (element("screenshots-toggle") as HTMLInputElement).addEventListener(
    "change",
    () => void onToggleScreenshots(),
  );
  (element("allow-screenshots") as HTMLButtonElement).addEventListener(
    "click",
    () => void onAllowScreenshots(),
  );
  return { render: renderScreenshots };
}
