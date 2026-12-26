// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";

it.skipIf(process.platform !== "linux")(
  "waits for the library to finish and gives each journey a fresh home",
  async () => {
    const state = mkdtempSync(join(tmpdir(), "omnesis-journeys-"));
    const script = join(state, "packages/desktop-ui/journeys/local.sh");
    const app = join(
      state,
      "desktop/src/Omnesis.Desktop.Gtk/bin/automation/Debug/net10.0/omnesis-desktop",
    );
    const ready = join(state, "ready");
    const library = join(state, "library-pid");
    const pictures = join(state, "pictures");
    function run(...args: string[]) {
      execFileSync(script, args, {
        env: { ...process.env, OMNESIS_JOURNEYS_STATE: state },
        timeout: 10000,
      });
    }
    try {
      mkdirSync(dirname(script), { recursive: true });
      mkdirSync(dirname(app), { recursive: true });
      mkdirSync(pictures);
      copyFileSync(new URL("./local.sh", import.meta.url), script);
      // The window closes promptly but its child writes under .local during shutdown.
      writeFileSync(
        app,
        `#!/usr/bin/env bash
(
  trap 'sleep 0.15; mkdir -p "$XDG_DATA_HOME"; echo "closed $XDG_DATA_HOME"; exit' TERM
  sleep 10 &
  echo "$HOME" > "$OMNESIS_JOURNEYS_STATE/home-path"
  mv "$OMNESIS_JOURNEYS_STATE/home-path" "$OMNESIS_JOURNEYS_STATE/ready"
  wait
) &
# The library leads a group of its own, as one started without systemd does.
setsid bash -c '
  trap "sleep 0.15; echo library closed; exit" TERM
  echo $$ > "$OMNESIS_JOURNEYS_STATE/library-pid"
  while :; do sleep 0.05; done' &
wait
`,
        { mode: 0o755 },
      );

      const homes = new Set<string>();
      for (let i = 0; i < 2; i++) {
        run("start", "gallery");
        try {
          await expect.poll(() => existsSync(ready) && existsSync(library)).toBe(true);
        } finally {
          run("stop", pictures);
        }
        const home = readFileSync(ready, "utf8").trim();
        const pid = readFileSync(library, "utf8").trim();
        rmSync(ready);
        rmSync(library);
        const log = readFileSync(join(pictures, "application.log"), "utf8");
        expect(log).toContain(`closed ${home}/.local/share`);
        expect(log).toContain("library closed");
        expect(existsSync(`/proc/${pid}`)).toBe(false);
        homes.add(home);
      }
      expect(homes.size).toBe(2);
    } finally {
      rmSync(state, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform !== "linux").each([
  { journeys: 0, removals: 1 },
  { journeys: 0, removals: 99 },
  { journeys: 3, removals: 99 },
])(
  "exits as the journeys did ($journeys) when its folder resists $removals removals",
  ({ journeys, removals }) => {
    const bin = mkdtempSync(join(tmpdir(), "omnesis-journeys-bin-"));
    try {
      const count = join(bin, "count");
      writeFileSync(count, "");
      // The first call to node writes the target; the second plays the journeys.
      writeFileSync(
        join(bin, "node"),
        `#!/usr/bin/env bash\n[[ $1 != --import ]] || exit ${journeys}\n`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(bin, "rm"),
        `#!/usr/bin/env bash
echo >> "${count}"
(($(wc -l < "${count}") > ${removals})) || exit 1
exec /bin/rm "$@"
`,
        { mode: 0o755 },
      );
      const { status } = spawnSync(
        new URL("./local.sh", import.meta.url).pathname,
        [join(bin, "out")],
        {
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: bin },
          timeout: 10000,
        },
      );
      expect(status).toBe(journeys);
      expect(readdirSync(bin).some((name) => name.startsWith("tmp."))).toBe(removals > 20);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  },
);
