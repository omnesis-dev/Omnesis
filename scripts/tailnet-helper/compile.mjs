// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

// Go can report a download error once per import. A single other diagnostic
// (including a checksum mismatch) makes the whole attempt ineligible for retry.
function transientDownload(line) {
  return (
    /(?:Get|read|reading) "?https?:\/\/[^"\s]+\/@v\/[^"\s]+\.(?:zip|mod|info)"?: /u.test(line) &&
    /(?:i\/o timeout|operation timed out|TLS handshake timeout|connection reset by peer|no route to host|network is unreachable|unexpected EOF|: EOF|: (?:429|500|502|503|504) [\w ]+)$/u.test(
      line,
    )
  );
}

/** Run the same read-only build again with its verified module cache intact. */
export async function compileHelper(
  go,
  args,
  { cwd, env, partial, sleep = delay, stderr = process.stderr },
) {
  const backoff = [1000, 4000];
  for (let attempt = 0; ; attempt++) {
    const child = spawn(go, args, { cwd, env, stdio: ["inherit", "inherit", "pipe"] });
    let transient = false;
    let other = false;
    const lines = createInterface({ input: child.stderr, crlfDelay: Infinity });
    lines.on("line", (line) => {
      stderr.write(line + "\n");
      if (!line || line.startsWith("go: downloading ")) return;
      if (transientDownload(line)) transient = true;
      else other = true;
    });
    const [status, signal] = await once(child, "close");
    if (status === 0) return;
    rmSync(partial, { force: true });
    if (status !== 1 || !transient || other || attempt >= backoff.length) {
      throw new Error(`go build exited ${status ?? signal}`);
    }
    stderr.write("Temporary Go module download failure. Retrying the Tailscale helper build.\n");
    await sleep(backoff[attempt]);
  }
}
