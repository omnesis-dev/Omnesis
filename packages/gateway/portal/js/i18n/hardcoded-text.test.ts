// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The portal's move to translated text only goes one way: no file may carry
 * more hardcoded interface text than its baseline entry records. Lower the
 * entry (`node packages/gateway/portal/js/i18n/hardcoded-text.mjs --write`)
 * when a file's strings move into the catalogs.
 */

import path from "node:path";
import { describe, expect, test } from "vitest";
// @ts-expect-error — portal JS module, untyped by design.
import { baselineKey, countHardcodedText, measurePortal, readBaseline } from "./hardcoded-text.mjs";

describe("countHardcodedText", () => {
  test("counts text nodes and literal labels in html templates", () => {
    const source = [
      "const a = html`<p>No sources yet.</p><button title=\"Remove source\">×</button>`;",
      "const b = html`<div>${count} items</div>`;",
    ].join("\n");
    expect(countHardcodedText(source)).toBe(3);
  });

  test("ignores translated text, expressions, code and plain strings", () => {
    const source = [
      "const a = html`<p>${t(\"sources.empty\")}</p><button title=${t(\"x\")}>×</button>`;",
      "if (a > b && c < d) log(\"Some message\");",
      "const s = `Plain ${template} string`;",
    ].join("\n");
    expect(countHardcodedText(source)).toBe(0);
  });

  test("reads templates nested inside expressions", () => {
    const source = "html`<ul>${items.map((i) => html`<li>Untitled</li>`)}</ul>`";
    expect(countHardcodedText(source)).toBe(1);
  });
});

describe("baselineKey", () => {
  test("uses forward slashes on Windows, matching the baseline's keys", () => {
    const root = "C:\\repo\\portal\\js";
    const file = "C:\\repo\\portal\\js\\components\\agent\\parts.js";
    expect(baselineKey(file, root, path.win32)).toBe("components/agent/parts.js");
  });

  test("keeps POSIX paths as they are", () => {
    expect(baselineKey("/repo/portal/js/components/agent/parts.js", "/repo/portal/js", path.posix)).toBe(
      "components/agent/parts.js",
    );
  });
});

describe("the portal's hardcoded interface text", () => {
  test("no file has more than its baseline allows", () => {
    const baseline: Record<string, number> = readBaseline();
    const current: Record<string, number> = measurePortal();
    const grown = Object.entries(current)
      .filter(([file, count]) => count > (baseline[file] ?? 0))
      .map(([file, count]) => `${file}: ${count} (baseline ${baseline[file] ?? 0})`);
    expect(grown, "Move new interface text into js/i18n/ catalogs and use t()").toEqual([]);
  });
});
