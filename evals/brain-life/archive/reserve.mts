// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { digest, type Group } from "./schema.mjs";

const exclusive = { flag: "wx", mode: 0o600 } as const;

// A local, cooperative one-use rule. The custodian retains the directory.
// Check the packed bytes and both code identities before any trial data
// is decompressed. The lock survives a crash or an incomplete experiment.
export function reserve(directory: string) {
  const packet = readFileSync(join(directory, "groups.json.gz"));
  const sha256 = digest(packet);
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  if (
    manifest.sha256 !== sha256 ||
    !Number.isInteger(manifest.groups) ||
    !Number.isInteger(manifest.views) ||
    manifest.groups < 48 ||
    manifest.views < manifest.groups * 2
  )
    throw Error("Invalid reserve");
  const frozen = join(directory, "frozen.json");
  const used = join(directory, "consumed");
  const output = join(directory, "aggregate.json");
  function check(snapshot: string) {
    if (existsSync(used) || existsSync(output) || readFileSync(frozen, "utf8") !== snapshot)
      throw Error("Frozen inputs differ or trial used");
  }
  return {
    sha256,
    freeze(snapshot: string) {
      if (existsSync(used) || existsSync(output)) throw Error("Already used");
      writeFileSync(frozen, snapshot, exclusive);
    },
    check,
    open(snapshot: string) {
      check(snapshot);
      writeFileSync(used, digest(snapshot), exclusive);
      const groups: Group[] = JSON.parse(gunzipSync(packet).toString());
      if (
        groups.length !== manifest.groups ||
        groups.reduce((n, g) => n + g.views.length, 0) !== manifest.views
      )
        throw Error("Incomplete reserved trial");
      return groups;
    },
    publish(value: unknown) {
      if (!existsSync(used)) throw Error("Unstarted trial");
      writeFileSync(output, JSON.stringify(value, null, 2), exclusive);
    },
  };
}
