// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sealResult, verifyResultSeal } from "./qualification-custody.mjs";

// Every reservation, result and plan has an independent write-once seal.
// Call under exclusive() with the exact run location and source fingerprint.
export function sealedTrials(root: string, location: string, version: string, source: string) {
  function put(name: string, value: unknown) {
    const file = join(root, name);
    writeFileSync(file, JSON.stringify({ name, location, source, value }), {
      flag: "wx",
      mode: 0o600,
    });
    sealResult(root, version, file);
  }
  function open() {
    const unused = new Set(readdirSync(root)),
      seals = new Set(readdirSync(join(root, "reservations")));
    unused.delete("run.lock");
    unused.delete("reservations");
    function get<T>(name: string): T | undefined {
      const file = join(root, name);
      verifyResultSeal(root, version, file, seals);
      if (!unused.delete(name)) return;
      const entry = JSON.parse(readFileSync(file, "utf8"));
      if (
        entry.name !== name ||
        entry.location !== location ||
        entry.source !== source ||
        entry.value === undefined
      )
        throw Error("Changed experiment");
      return entry.value;
    }
    return {
      get,
      finish: () => {
        if (unused.size || seals.size) throw Error("Unexpected receipts");
      },
    };
  }
  return { put, open };
}
