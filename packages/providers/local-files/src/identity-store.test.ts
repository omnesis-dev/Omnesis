// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { FileIdentityStore } from "./identity-store.js";

test("unreadable identity state refuses a reread rather than forgetting identities", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omnesis-identity-store-"));
  try {
    const store = new FileIdentityStore(directory);
    expect(await store.read()).toEqual({});
    for (const invalid of [
      '{"version":2,"fileMap":{}}',
      '{"version":1,"fileMap":{"file":{}}}',
      "{",
    ]) {
      await writeFile(join(directory, "file-identities.json"), invalid);
      await expect(store.read()).rejects.toThrow();
    }
    await store.write({});
    expect(await new FileIdentityStore(directory).read()).toEqual({});
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
