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

export async function chooseOpenAtLogin(app: App, enabled: boolean): Promise<void> {
  await app.call("setOpenAtLogin", { enabled });
  await app.readiness.refreshComputer();
  // Some systems let only the owner turn it back on, on their own page.
  if (enabled && app.readiness.opensAtLogin === false)
    await app.call("openSystemSettings", { page: "startup" });
}
