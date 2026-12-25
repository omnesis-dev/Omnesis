// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { memberParamNames } from "../../library/descriptors.js";
import { policyOf, type SourceActions } from "./actions.js";
import { nextSetup, nextSetupTitles } from "./choices.js";
import { HistoryImportScreen } from "./history.js";
import { deviceInSentence } from "./identity.js";
import { RecentItemsScreen } from "./recent.js";
import { SourceSetupScreen } from "./setup.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";
import type { MenuItem } from "../../protocol/shapes.js";

/** The commands of a source, for the menu of its row. */
export function sourceMenu(app: App, source: SourceRow): MenuItem[] {
  const policy = policyOf(app, source);
  const history = app.library.descriptors.get(source.type)?.historyImport;
  const next = policy.historical ? undefined : nextSetup(app, source.type, policy.joinable);
  const items: (MenuItem | false | undefined)[] = [
    { id: "recent", title: "Recent items", symbol: "clock" },
    policy.pulled &&
      source.enabled && {
        id: "sync",
        title: "Collect now",
        symbol: "refresh",
        disabled: !policy.canSync,
      },
    !policy.historical &&
      (source.enabled
        ? { id: "pause", title: "Pause", symbol: "pause" }
        : { id: "resume", title: "Resume", symbol: "play", disabled: !policy.canResume }),
    ...policy.joinable.map((id) => ({
      id: `join:${id}`,
      title: `Also collect on ${deviceInSentence(app, id)}`,
      symbol: "add" as const,
    })),
    next && { id: "set-up", title: nextSetupTitles[next], symbol: "add" },
    ...policy.detachable.map((id) => ({
      id: `detach:${id}`,
      title: `Stop collecting on ${deviceInSentence(app, id)}…`,
      symbol: "disconnect" as const,
    })),
    policy.canReadAgain && {
      id: "read-again",
      title: "Read everything again…",
      symbol: "history",
    },
    history != null &&
      !policy.historical && { id: "history", title: `${history.label}…`, symbol: "download" },
    { id: "remove", title: "Remove…", symbol: "delete", destructive: true, sectionStart: true },
  ];
  return items.filter((item): item is MenuItem => Boolean(item));
}

/** Does what the owner chose in the menu. */
export function chooseInMenu(
  app: App,
  actions: SourceActions,
  source: SourceRow,
  choice: string,
): void {
  const [command, ...rest] = choice.split(":");
  const deviceId = rest.join(":");
  switch (command) {
    case "recent":
      return app.nav.push(new RecentItemsScreen(app, source));
    case "sync":
      return actions.sync(source);
    case "pause":
    case "resume":
      return actions.setEnabled(source, command === "resume");
    case "join":
      return joinSource(app, actions, source, deviceId);
    case "set-up":
      return app.nav.push(new SourceSetupScreen(app, source.type));
    case "detach":
      return app.run(actions.detach(source, deviceId));
    case "read-again":
      return app.run(actions.readAgain(source));
    case "remove":
      return app.run(actions.remove(source));
    case "history": {
      const spec = app.library.descriptors.get(source.type)?.historyImport;
      if (spec) app.nav.push(new HistoryImportScreen(app, source, spec));
    }
  }
}

/** Collects a source on one more computer, on a page of its own when that computer has to ask. */
export function joinSource(
  app: App,
  actions: SourceActions,
  source: SourceRow,
  deviceId: string,
): void {
  const descriptor = app.library.descriptors.get(source.type);
  const asks =
    !descriptor ||
    descriptor.hasAuthFlow === true ||
    descriptor.credentials != null ||
    (descriptor.permissionRequirements?.length ?? 0) > 0 ||
    memberParamNames(descriptor).size > 0;
  if (asks) {
    app.nav.push(new SourceSetupScreen(app, source.type, { source, deviceId, purpose: "join" }));
  } else actions.join(source, deviceId);
}
