// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  atomicWriteFile,
  backupScopeEntries,
  isEncryptedSecretFile,
  readInstallRootKey,
  rewrapSecretFileValueAsync,
  secretFileScope,
  type SecretStoreBackend,
} from "@omnesis/core";

/** An older backup leaves chats in place; a replacement root must still open those chats. */
export async function stagePreservedConversationHistory(options: {
  target: string;
  stage: string;
  backend: SecretStoreBackend;
  replacementRootKey: string;
}): Promise<string[]> {
  const history = backupScopeEntries(options.target).filter((entry) =>
    entry.name.startsWith("conversations/"),
  );
  if (history.length === 0) return [];
  const sourceRootKey = await readInstallRootKey({
    backend: options.backend,
    configDir: options.target,
  });
  if (sourceRootKey === options.replacementRootKey) return [];
  const staged: string[] = [];
  for (const entry of history) {
    const raw = await readFile(join(options.target, entry.name), "utf8");
    if (!isEncryptedSecretFile(raw)) continue;
    if (!sourceRootKey)
      throw new Error("Unlock the current library key before preserving its encrypted chats.");
    const scope = secretFileScope(entry.name, ".");
    const sealed = await rewrapSecretFileValueAsync(raw, {
      sourceRootKey,
      targetRootKey: options.replacementRootKey,
      sourceScope: scope,
      targetScope: scope,
    });
    await atomicWriteFile(join(options.stage, entry.name), sealed, {
      mode: 0o600,
      ensureDir: true,
    });
    staged.push(entry.name);
  }
  return staged;
}
