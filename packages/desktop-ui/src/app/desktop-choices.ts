// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { App } from "./app.js";
import type { HostParams } from "../protocol/host.js";

const theme = z.enum(["system", "light", "dark"]);
export type Theme = HostParams<"setTheme">["theme"];

export const chosenTheme = (app: App): Theme => app.preferences.get("theme", theme, "system");

/** Changes the window at once; the choice is kept only when the application could apply it. */
export async function chooseTheme(app: App, choice: Theme): Promise<void> {
  await app.call("setTheme", { theme: choice });
  app.preferences.set("theme", choice);
}

/** Applies the choice made before the application last closed. */
export async function restoreAppearance(app: App): Promise<void> {
  const choice = chosenTheme(app);
  if (choice !== "system") await app.call("setTheme", { theme: choice });
}

export const opensAtLogin = (app: App): boolean => app.readiness.opensAtLogin === true;

/** The setup for which opening at sign-in was last decided, by Omnesis or by its owner. */
const DECIDED = "openAtLoginDecided";

/**
 * Omnesis opens at sign-in unless its owner says otherwise, so a new setup turns it on once. After
 * that the choice is the owner's, whether they make it here or in the system's own settings.
 */
export async function openAtLoginByDefault(app: App, installation: string): Promise<void> {
  if (app.preferences.get(DECIDED, z.string(), "") === installation) return;
  await app.call("setOpenAtLogin", { enabled: true });
  app.preferences.set(DECIDED, installation);
  await app.readiness.refreshComputer();
}

/** A removed application opens nothing, and one installed again starts with the default. */
export async function forgetOpenAtLogin(app: App): Promise<void> {
  await app.call("setOpenAtLogin", { enabled: false });
  app.preferences.set(DECIDED, "");
}

export async function chooseOpenAtLogin(app: App, enabled: boolean): Promise<void> {
  await app.call("setOpenAtLogin", { enabled });
  // Chosen before the library first opened, it is not decided again then.
  const installation = app.session.state?.installationId;
  if (installation) app.preferences.set(DECIDED, installation);
  await app.readiness.refreshComputer();
  // Some systems let only the owner turn it back on, on their own page.
  if (enabled && app.readiness.opensAtLogin === false)
    await app.call("openSystemSettings", { page: "startup" });
}
