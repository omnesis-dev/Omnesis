// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * A source declares `readsAttachments` exactly when it reads attachments.
 *
 * Omnesis offers the attachment settings only for a source that declares it,
 * so a source that reads attachments without declaring it loses the settings
 * that control them, and one that declares it without reading any offers
 * settings that change nothing. A provider reads attachments through
 * `host.extractAttachment`; this checks that every provider package using it
 * declares the flag, and that every one declaring it uses it.
 *
 * It works per package, not per source: a provider with one source that reads
 * attachments and one that does not (a mail source beside a calendar) passes when
 * either declares it. Which source of a package declares it is a reviewer's
 * check.
 */

const providersRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "providers");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}

const packages = readdirSync(providersRoot)
  .map((name) => ({ name, src: join(providersRoot, name, "src") }))
  .filter(({ src }) => {
    try {
      return statSync(src).isDirectory();
    } catch {
      return false;
    }
  })
  .map(({ name, src }) => {
    const text = sourceFiles(src).map((file) => readFileSync(file, "utf8"));
    return {
      name,
      reads: text.some((t) => /\bextractAttachment\b/.test(t)),
      declares: text.some((t) => /\breadsAttachments:\s*true\b/.test(t)),
      savesPreviews: text.some((t) => /\battachmentPreviews:\s*true\b/.test(t)),
      makesPreviews: text.some((t) => /\bdocumentPreviews:\s*true\b/.test(t)),
      handsOver: text.some((t) =>
        /\breadAttachmentWithPicture\b|\bChatFileReader\b|pictures\?\.consider\b/.test(t),
      ),
      readsContentAlone: text.some((t) => /\bsyncContent\b/.test(t)),
      declaresPasses: text.some((t) => /\bcontentPasses:/.test(t)),
    };
  });

describe("readsAttachments", () => {
  test("the scan finds the providers that read attachments", () => {
    expect(packages.filter((p) => p.reads).length).toBeGreaterThan(0);
  });

  test.each(packages.map((p) => [p.name, p] as const))(
    "%s declares it exactly when it reads attachments",
    (_name, p) => {
      expect(p.declares).toBe(p.reads);
    },
  );
});

/**
 * A source that reads attachments can save previews of them: it declares
 * `attachmentPreviews` and hands each file to the host, or makes its own
 * (`documentPreviews`). Per package, as above.
 */
describe("attachmentPreviews", () => {
  test.each(packages.filter((p) => p.reads).map((p) => [p.name, p] as const))(
    "%s can save previews of the attachments it reads",
    (_name, p) => {
      expect(p.savesPreviews || p.makesPreviews).toBe(true);
      if (p.savesPreviews) expect(p.handsOver).toBe(true);
    },
  );
});

/**
 * A source declares `contentPasses` exactly when it implements `syncContent`,
 * per package as above: a pass declared and not implemented would be offered
 * as a narrow resync and never run.
 */
describe("contentPasses", () => {
  test("the scan finds the providers that read a content alone", () => {
    expect(packages.filter((p) => p.readsContentAlone).length).toBeGreaterThan(0);
  });

  test.each(packages.map((p) => [p.name, p] as const))(
    "%s declares them exactly when it can read a content alone",
    (_name, p) => {
      expect(p.declaresPasses).toBe(p.readsContentAlone);
    },
  );
});
