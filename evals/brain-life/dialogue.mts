// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Explicit, manual owner-chat evaluation. No test or CI entry point. */
import { checkModel, withModel } from "./dialogue-bridge.mjs";
import { runConversation } from "./dialogue-gateway.mjs";
import { dialogue } from "./dialogue-protocol.mjs";
import {
  deliveredCitedAnswer,
  failureDetails,
  journal,
  settings,
  snapshot,
  type Result,
} from "./dialogue-run.mjs";
import { score } from "./dialogue-trace.mjs";

export async function captureDialogues(
  { mode, selector, guard, cap }: ReturnType<typeof settings>,
  log: ReturnType<typeof journal>,
  probes: ReturnType<typeof snapshot>["probes"],
  rowsFor: (id: string) => ReturnType<typeof snapshot>["rows"],
  expectedModel?: string,
) {
  if (mode !== log.mode || (mode === "live") !== !!guard) throw Error("Incompatible capture mode");
  const ids = log.select(selector, cap);
  if (ids.length)
    await withModel(guard, async (run, check, signal, stamp) => {
      if (expectedModel !== undefined) checkModel(expectedModel, stamp);
      if (mode === "live" && !check) throw Error("Missing quota guard");
      for (const id of ids) {
        signal.throwIfAborted();
        const { question, kind, gold } = probes.find((p) => p.id === id)!;
        const start = performance.now();
        const session = dialogue(question, run, check, {
          reserve: (round) => log.reserve(id, round),
        });
        const record: Result = { id, mode, kind, question, rounds: session.rounds, elapsedMs: 0 };
        process.stderr.write("Starting " + mode + " dialogue " + id + "\n");
        let phase = "initialization";
        try {
          const { trace, chatMs } = await runConversation(
            rowsFor(id),
            question,
            session,
            signal,
            (name) => {
              phase = name;
            },
          );
          phase = "scoring";
          if (!session.done && !deliveredCitedAnswer(session.rounds, trace))
            throw Error("Unfinished exchange");
          record.trace = trace;
          record.chatMs = chatMs;
          record.score = score(trace, gold);
        } catch {
          Object.assign(record, failureDetails(phase, session.failure));
          process.exitCode = 1;
        }
        record.elapsedMs = Math.round(performance.now() - start);
        // A preflight failure or first guard denial did not start a CLI turn.
        // Leave this id available. Once reserved it is never replayed here.
        if (record.rounds.some((r) => r.started)) log.finish(record);
        process.stderr.write(
          JSON.stringify({
            id,
            elapsedMs: record.elapsedMs,
            chatMs: record.chatMs,
            failure: record.failure,
            gatewayPhase: record.gatewayPhase,
            bridgeFailure: record.bridgeFailure,
            guardExit: record.rounds.at(-1)?.guardExit,
            rounds: session.rounds.length,
          }) + "\n",
        );
        if (record.failure) break;
      }
    });
}

if (import.meta.main) {
  const options = settings(process.argv.slice(2), process.env);
  const { rows, probes } = snapshot();
  const log = journal(options.root, options.mode, rows, probes);
  await captureDialogues(options, log, probes, () => rows);
  process.stdout.write(JSON.stringify(log.report(), null, 2) + "\n");
}
