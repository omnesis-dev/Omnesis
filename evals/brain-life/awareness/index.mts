// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { replay } from "./replay.mjs";
import { command, readers } from "./reader.mjs";
import { report } from "./score.mjs";

async function main(args: string[]) {
  if (!args.length) return report(replay());
  const config = command(args, process.env);
  const { attempts, fingerprint } = await readers(
    config,
    config.stage === "freeze" ? replay() : undefined,
    config.stage === "live" ? (await import("../dialogue-bridge.mjs")).withModel : undefined,
  );
  if (config.stage === "report") {
    const { readerReport } = await import("./reader-score.mjs");
    return { fingerprint, ...readerReport(attempts) };
  }
  return {
    fingerprint,
    assigned: attempts.length,
    reserved: attempts.filter((t) => t.reserved).length,
  };
}

if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(await main(process.argv.slice(2)), null, 2) + "\n");
  } catch {
    process.stderr.write(
      "Awareness evaluation stopped. Check fixture, guard and sealed receipts. Reserved turns cannot be repeated.\n",
    );
    process.exitCode = 1;
  }
}
