// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { et } from "../i18n/index.js";

/** Tooltips reflect Chrome's configured commands, including user-customized shortcuts. */
export function initEntryShortcuts(
  document: Document,
  commands: { getAll(): Promise<Array<{ name?: string; shortcut?: string }>> },
): void {
  void commands
    .getAll()
    .then((configured) => {
      for (const [id, name] of [["tell-omnesis", "tell-omnesis"]] as const) {
        const button = document.getElementById(id);
        if (!button) continue;
        const shortcut = configured.find((command) => command.name === name)?.shortcut;
        button.title = shortcut
          ? et("chrome.tellOmnesisShortcut", { shortcut })
          : et("chrome.tellOmnesisShortcutMissing");
      }
    })
    .catch(() => undefined);
}
