// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { ui, type UiNode } from "../runtime/element.js";
import { showSettings, showSource } from "./links.js";
import { accessIssues } from "./sources/index.js";
import type { App } from "../app/app.js";
import type { Place } from "../app/navigator.js";
import type { RequirementId } from "./checklist/readiness.js";

const REMINDER_OFF = "powerReminderOff";
/** The place whose page already shows a matter, and where it is put right. */
const shownOn: { readonly [R in RequirementId]?: Place } = {
  storage: "settings",
  route: "settings",
  access: "sources",
  sources: "sources",
};

/**
 * What needs the owner, above whichever page is in front: at most one matter of this computer, then
 * the last failure. Requests that wait have their own row in the sidebar.
 */
export function strips(app: App): UiNode[] {
  return [matter(app), failureStrip(app)].filter((strip) => strip !== undefined);
}

function matter(app: App): UiNode | undefined {
  // Setup shows all of it already.
  if (app.nav.place === "setup") return undefined;
  return requiredSetup(app) ?? accessIssue(app);
}

function requiredSetup(app: App): UiNode | undefined {
  const { readiness, preferences, updates, nav } = app;
  // What an update pauses comes back by itself, and the update checks the free space it needs.
  if (updates.installing) return undefined;
  if (readiness.state !== "attention") return undefined;
  const matter = readiness.requirements.find(
    ({ id, state }) => state === "attention" && shownOn[id] !== nav.place,
  );
  if (!matter) return undefined;
  // The owner may live with a computer that sleeps, so that reminder can be turned off.
  const optional = matter.id === "power";
  if (optional && preferences.get(REMINDER_OFF, z.boolean(), false)) return undefined;
  return ui.statusCard({
    key: "required-setup",
    name: "required-setup",
    kind: "attention",
    title: matter.title,
    actions: [
      optional &&
        ui.button({
          name: "required-setup-dismiss",
          title: "Don’t Remind Me",
          style: "flat",
          onActivate: () => {
            preferences.set(REMINDER_OFF, true);
            app.runtime.invalidate();
          },
        }),
      ui.button({
        name: "required-setup-action",
        title: "Open Setup",
        onActivate: () => app.show("setup"),
      }),
    ],
  });
}

function accessIssue(app: App): UiNode | undefined {
  // Its page says so already, for every source.
  if (app.nav.place === "sources") return undefined;
  const [issue] = accessIssues(app);
  return (
    issue &&
    ui.statusCard({
      key: "access-issue",
      name: "access-issue",
      kind: "attention",
      title: issue.message,
      actions: ui.button({
        name: "access-issue-action",
        title: "Give Access",
        onActivate: () => showSource(app, issue.source.id),
      }),
    })
  );
}

/** A new version, told once: opening it or closing the card is an answer for that version. */
export function cornerCard(app: App): UiNode | undefined {
  const { session, updates } = app;
  const version = updates.notice;
  if (version === undefined || session.busy) return undefined;
  return ui.statusCard({
    key: "update",
    name: "available-update",
    kind: "info",
    symbol: "download",
    title: "Update available",
    message: `Omnesis ${version}`,
    onClose: () => updates.acknowledge(),
    actions: ui.button({
      name: "available-update-action",
      title: "Review Update",
      style: "suggested",
      onActivate: () => {
        updates.acknowledge();
        showSettings(app, "updates");
      },
    }),
  });
}

/** The last failure, above a page that doesn’t show it itself. */
export function failureStrip(app: App, name = "runtime-error"): UiNode | undefined {
  const { session } = app;
  if (session.failure === undefined) return undefined;
  return ui.statusCard({
    key: "failure",
    name,
    kind: "failed",
    title: session.failure,
    onClose: () => session.dismissFailure(),
  });
}
