// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { compare } from "../../../brain-life/stages/run.mts";
import { compareAnchors } from "../../../brain-life/stages/anchors.mts";
import { run } from "../../../brain-life/stages/compact.mts";
import { experiment } from "../../../brain-life/noticing/decide.mts";

// Change only the held-out question on read. The notebook and writer
// requests are byte-identical and no real source or fixture is modified.
const edit = vi.hoisted(() => ({ file: "" }));
vi.mock("node:fs", async (load) => {
  const fs = await load();
  return {
    ...fs,
    readFileSync(path, ...args) {
      const bytes = fs.readFileSync(path, ...args);
      if (!edit.file || !(path instanceof URL) || !path.pathname.endsWith(edit.file)) return bytes;
      const data = JSON.parse(bytes.toString());
      if (data[0].ask) data[0].ask += "?";
      else data[0].a.qualified += "?";
      const text = JSON.stringify(data, null, 2) + "\n";
      return Buffer.isBuffer(bytes) ? Buffer.from(text) : text;
    },
  };
});

it.each([
  ["subjects", "episodes-d.json", compare],
  ["changes", "cases-k.json", compareAnchors],
  ["fresh", "cases-n.json", run],
  ["chapters", "cases-v.json", run],
  ["p", "conditional-p.json", experiment],
])("seals even undisplayed questions in %s against regrading", async (bank, file, study) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "study-bank-")));
  onTestFinished(() => {
    edit.file = "";
    rmSync(root, { recursive: true, force: true });
  });
  const { report } = await study({ root, bank, mode: "dry" });
  expect(report.completed).toBe(0);
  if (bank === "p") {
    expect(report.counts.two.changed).toMatchObject({ matchedRows: 90, rows: 30 });
    expect(report.counts.full.changed).toMatchObject({ matchedRows: 0, rows: 90 });
    expect(report.counts.two.changed.matchedBytes).toBeGreaterThan(0);
  }
  edit.file = bank === "changes" ? "episodes-e.json" : "cases-j.json";
  const read = () => study({ root, bank, mode: "report" });
  expect((await read()).report.protocol).toBe(report.protocol);
  edit.file = file;
  await expect(read()).rejects.toThrow("Changed inputs");
});
