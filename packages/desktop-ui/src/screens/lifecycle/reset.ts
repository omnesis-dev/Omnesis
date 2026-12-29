// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { removeReviewed, reviewRemoval } from "./removing.js";
import type { App } from "../../app/app.js";
import type { LifecycleState } from "../../app/lifecycle.js";

/** What a reset erases depends on whether this computer keeps the library or only uses one. */
type Role = "home" | "joined";

const roleOf = (state: LifecycleState | undefined): Role | undefined =>
  state?.retired !== true && (state?.mode === "home" || state?.mode === "joined")
    ? state.mode
    : undefined;

/** Why its owner resets this computer: to begin again, or to use a library kept elsewhere. */
type Purpose = "reset" | "switch";

/** What the owner agrees to: what is erased, and what stays. */
function question({ words }: App, home: boolean, purpose: Purpose) {
  const erased = home
    ? `This permanently deletes the library on ${words.thisComputer}, its built-in backups, saved connections and encryption key. Other devices will lose access. Save a backup and your recovery file and code elsewhere first. Your original files stay intact.`
    : `This permanently erases local Omnesis data, saved connections and the encryption key from ${words.thisComputer}. Your library on the other computer and your original files stay intact. ${words.ThisComputer} stays in your library’s Devices list until you remove it there.`;
  if (purpose === "reset") {
    return {
      title: `Reset Omnesis on ${words.thisComputer}?`,
      message: erased,
      action: home ? "Erase Library and Reset" : `Reset ${words.thisComputerTitle}`,
    };
  }
  return {
    title: home ? "Use a library on another computer?" : "Use a different library?",
    message: `Omnesis starts setup again, where you sign in to the other library. ${erased}`,
    action: home ? "Erase Library and Continue" : "Disconnect and Continue",
  };
}

/**
 * Erases Omnesis from this computer after its owner agreed; setup then offers to start again.
 * Resolves to what the owner should know when it did not go ahead.
 */
export async function resetOmnesis(
  app: App,
  purpose: Purpose = "reset",
): Promise<string | undefined> {
  const { session, nav } = app;
  const role = roleOf(session.state);
  if (!role) return "Reopen Omnesis to check which library is connected.";
  // The confirmation names the installation it was given for, so only what was said can go stale.
  const same = () => roleOf(session.state) === role;
  const confirmation = await reviewRemoval(app, true);
  if (confirmation === undefined || !same()) {
    return "Omnesis couldn’t prepare the reset. Reopen the app and try again.";
  }
  const agreed = await nav.confirm({
    name: "settings-reset-confirm",
    ...question(app, role === "home", purpose),
    destructive: true,
  });
  if (!agreed) return undefined;
  if (!same()) return "Your setup changed. Review the reset again.";
  try {
    await removeReviewed(app, true, confirmation);
  } finally {
    // However far it came, setup then offers the step that is left.
    await session.retry("status");
  }
  return undefined;
}
