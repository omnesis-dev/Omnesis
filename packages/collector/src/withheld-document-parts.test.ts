// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WITHHELD_PARTS_FILE, WithheldDocumentPartsLedger } from "./withheld-document-parts.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-withheld-"));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("the record of withheld later parts", () => {
  it("names each source's withheld parts, and keeps them across a restart", () => {
    const ledger = new WithheldDocumentPartsLedger(dir);
    expect(ledger.pendingSources()).toEqual([]);
    expect(ledger.beginReread("synth-chat:team")).toBeUndefined();
    ledger.record("synth-chat:team", ["day#part-2", "day#part-3"]);
    ledger.record("synth-chat:team", ["day#part-2"]);
    ledger.record("synth-mail:inbox", ["mail#part-2"]);

    const reopened = new WithheldDocumentPartsLedger(dir);
    expect(reopened.pendingSources().sort()).toEqual(["synth-chat:team", "synth-mail:inbox"]);
    expect([...reopened.ids("synth-chat:team")]).toEqual(["day#part-2", "day#part-3"]);
    expect(JSON.parse(readFileSync(join(dir, WITHHELD_PARTS_FILE), "utf8"))).toEqual({
      version: 1,
      sources: {
        "synth-chat:team": ["day#part-2", "day#part-3"],
        "synth-mail:inbox": ["mail#part-2"],
      },
    });
  });

  it("settles on the first committed page and keeps later withholding", () => {
    const ledger = new WithheldDocumentPartsLedger(dir);
    ledger.record("synth-chat:team", ["day#part-2"]);
    const first = ledger.beginReread("synth-chat:team")!;
    // Withheld again while the re-read runs: the gateway went back.
    ledger.record("synth-chat:team", ["night#part-2"]);
    ledger.settle("synth-chat:team", first);
    expect(ledger.pendingSources()).toEqual(["synth-chat:team"]);

    // A part already named, withheld again during a re-read, keeps it named.
    const second = ledger.beginReread("synth-chat:team")!;
    ledger.record("synth-chat:team", ["day#part-2"]);
    ledger.settle("synth-chat:team", second);
    expect(ledger.pendingSources()).toEqual(["synth-chat:team"]);

    ledger.settle("synth-chat:team", ledger.beginReread("synth-chat:team")!);
    expect(ledger.pendingSources()).toEqual([]);
    expect(new WithheldDocumentPartsLedger(dir).pendingSources()).toEqual([]);

    // A later page reached an older gateway after the first page committed.
    ledger.record("synth-chat:team", ["next#part-2"]);
    expect(new WithheldDocumentPartsLedger(dir).pendingSources()).toEqual(["synth-chat:team"]);
  });

  it("starts empty from a record it cannot read", () => {
    writeFileSync(join(dir, WITHHELD_PARTS_FILE), "{ not json");
    expect(new WithheldDocumentPartsLedger(dir).pendingSources()).toEqual([]);
    writeFileSync(join(dir, WITHHELD_PARTS_FILE), JSON.stringify({ version: 2, sources: {} }));
    expect(new WithheldDocumentPartsLedger(dir).pendingSources()).toEqual([]);
  });
});
