// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "vitest";
import { readIMessageAttachment } from "./imessage-attachment-file.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "imessage-bounded-file-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("returns every byte at the limit and rejects a file one byte larger", async () => {
  const path = join(dir, "attachment.bin");
  const bytes = Buffer.alloc(130_000, 7);
  writeFileSync(path, bytes);
  expect(await readIMessageAttachment(path, bytes.length)).toEqual(new Uint8Array(bytes));
  expect(await readIMessageAttachment(path, bytes.length - 1)).toBeNull();
});

test("an empty file is distinguishable from an oversized or missing file", async () => {
  const path = join(dir, "empty.bin");
  writeFileSync(path, "");
  expect(await readIMessageAttachment(path, 10)).toEqual(new Uint8Array(0));
  await expect(readIMessageAttachment(join(dir, "missing.bin"), 10)).rejects.toThrow();
});
