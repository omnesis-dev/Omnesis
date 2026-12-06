// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

interface UpdateRecoveryDeps {
  ready: Promise<void>;
  allowed: () => Promise<boolean>;
  tabs: () => Promise<
    Array<{ id?: number; url?: string; incognito?: boolean; discarded?: boolean }>
  >;
  inject: (tabId: number) => Promise<unknown>;
}

/** Dynamic registration covers future documents; an update must repair existing ones. */
export async function recoverUpdatedTabs(reason: string, deps: UpdateRecoveryDeps): Promise<void> {
  if (reason !== "update") return;
  await deps.ready;
  if (!(await deps.allowed())) return;
  for (const tab of await deps.tabs()) {
    if (tab.id === undefined || tab.incognito || tab.discarded || !tab.url?.startsWith("https://"))
      continue;
    if (!(await deps.allowed())) return;
    try {
      // Main frame only. Chrome enforces the current host grant again at injection;
      // closed, discarded, restricted, and concurrently navigated tabs may refuse.
      await deps.inject(tab.id);
    } catch {
      // One tab cannot prevent another open document recovering after an update.
    }
  }
}
