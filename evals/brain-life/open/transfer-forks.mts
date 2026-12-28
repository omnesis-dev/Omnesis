// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { constants, cpSync, lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import Database from "better-sqlite3";
import { isolate } from "../gateway.mjs";
import { MODEL, type RunModel, type Guard } from "../dialogue-protocol.mjs";
import { withModel, checkModel } from "../dialogue-bridge.mjs";
import { ingestEpisode, openSettings } from "./intake.mjs";
import { runOpen, type Episode, type Options } from "./index.mjs";
import { transferPhase } from "./transfer-phase.mjs";
import { readerRoster, readyIndex, type Arm } from "./transfer-roster.mjs";
import type { Original } from "./snapshot.mjs";
import type { openBridge } from "../dialogue-bridge.mjs";
import type { BrainBench } from "../../../packages/collector/src/e2e/brain-bench/bench.js";
import type { SyntheticE2EHarness } from "../../../packages/collector/src/e2e/synth-harness.js";

type Backend = Awaited<ReturnType<typeof openBridge>>["backend"];

function home(h: SyntheticE2EHarness) {
  const dir = dirname(h.getDbPath());
  if (
    !basename(dir).startsWith("omnesis-synth-e2e-") ||
    h.getConfigDir() !== join(dir, "config") ||
    realpathSync(dirname(dir)) !== realpathSync(tmpdir()) ||
    !lstatSync(dir).isDirectory()
  )
    throw Error("Expected a disposable synthetic harness");
  return dir;
}

// Copy only a stopped, locally created fixture. WAL files, index caches and
// synthetic installation identity must agree. Never overlay a previous turn,
// retain its credentials, or accept a database or fixture path from the CLI.
function copyStopped(source: string, target: string) {
  const omit = new Set([
    "gateway.log",
    join("config", "omnesis.json"),
    join("config", "config-secrets"),
    join("config", "conversations"),
    join("config", "collectors"),
    join("config", "synthetic-inputs"),
  ]);
  cpSync(source, target, {
    recursive: true,
    errorOnExist: true,
    force: false,
    mode: constants.COPYFILE_FICLONE,
    filter(path) {
      if (omit.has(relative(source, path))) return false;
      const entry = lstatSync(path);
      if (entry.isSocket()) return false;
      if (!entry.isDirectory() && !entry.isFile()) throw Error("Unexpected checkpoint entry");
      return true;
    },
  });
}

function launch(at: string, backend?: Backend) {
  return {
    extraGatewayEnv: {
      TZ: "UTC",
      OMNESIS_CHAT_DEBOUNCE_MS: "0",
      OMNESIS_BRIEFS_VIRTUAL_CLOCK: "1",
      OMNESIS_BRIEFS_VIRTUAL_CLOCK_INITIAL_MS: String(Date.parse(at)),
    },
    extraInference: {
      allowRemoteInference: false,
      ...(backend ? { backends: { reader: backend } } : {}),
      // Omitting the background role makes it inherit the interactive model.
      assignments: {
        "background-agent": "missing/parked",
        ...(backend ? { agent: "reader/" + MODEL } : {}),
      },
    },
  };
}

async function parked(h: SyntheticE2EHarness) {
  const state = await h.gatewayJson<{
    lab: { brain: boolean; tasks: boolean };
    brain: { active: boolean };
  }>("/status");
  if (!state.lab.brain || !state.lab.tasks || state.brain.active !== false)
    throw Error("Expected parked maintenance and interactive Brain reads");
}

async function freeze(bench: BrainBench, path: string, at: string, stop: AbortSignal) {
  const h = bench.harness;
  const drained = await h.stopSyncLoopsAndDrain();
  if (drained.inflight || drained.timedOut) throw Error("Checkpoint collectors still active");
  await readyIndex(h, bench.sql, stop);
  // No SQLite handle may survive a switch of the backing files.
  bench.sql.close();
  await h.restartGateway({ ...launch(at), whileStopped: () => copyStopped(home(h), path) });
  await parked(h);
}

async function startReader(
  h: SyntheticE2EHarness,
  from: string,
  at: string,
  backend: Backend,
  stop: AbortSignal,
) {
  const env = process.env;
  const privateHome = mkdtempSync(join(dirname(from), "transfer-reader-"));
  try {
    process.env = { ...env, HOME: privateHome };
    delete process.env.CODEX_HOME;
    await transferPhase("fork-restart", () =>
      h.restartGateway({
        ...launch(at, backend),
        whileStopped: () => {
          const dir = home(h);
          rmSync(dir, { recursive: true });
          copyStopped(from, dir);
        },
      }),
    );
    await transferPhase("fork-parked", () => parked(h));
    await transferPhase("fork-history", async () => {
      const history = await h.gatewayJson<{ conversations: unknown[] }>(
        "/agent/conversations?limit=1",
        { signal: stop },
      );
      if (history.conversations.length) throw Error("Nonempty checkpoint conversation history");
    });
    const db = new Database(h.getDbPath(), { readonly: true, fileMustExist: true });
    try {
      await transferPhase("fork-index", () => readyIndex(h, db, stop));
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  } finally {
    process.env = env;
  }
}

type Capture = Awaited<ReturnType<typeof runOpen>>;

// A stopped writer may already have a stale searchable projection. Catch it
// before spending a reader call in either arm, without repairing the artifact.
// Each running reader must still pass the same checks after its own restart.
function checkStopped(file: string, episodes: Episode[], step: Capture["steps"][number], arm: Arm) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    db.transaction(() => readerRoster(db, episodes, step, arm))();
  } finally {
    db.close();
  }
}

export type Fork = (
  arm: Arm,
  backend: Backend,
  stop: AbortSignal,
) => Promise<{
  h: SyntheticE2EHarness;
  roster: ReturnType<typeof readerRoster>;
}>;

/** Only the fixed episode prefix enters maintenance. Seal it and close its
 * model before constructing any question, chat ledger or reader backend. */
export async function withForks(
  options: Options,
  episodes: Episode[],
  work: (
    writer: Capture,
    fork: Fork,
    run: RunModel,
    check: Guard | undefined,
    stop: AbortSignal,
  ) => Promise<void>,
) {
  const directory = mkdtempSync(join(tmpdir(), "open-transfer-"));
  const at = episodes.at(-1)!.at;
  try {
    const writer = await transferPhase("writer", () =>
      runOpen(options, episodes, async (bench) => {
        await freeze(bench, join(directory, "maintained"), at, AbortSignal.timeout(120_000));
      }),
    );
    await withModel(options.guard, async (run, check, stop, stamp) => {
      if (options.mode === "live") checkModel(writer.catalog ?? "", stamp);
      const env = process.env;
      process.env = { PATH: env.PATH, LANG: env.LANG, HOME: directory, TZ: "UTC" };
      const restore = isolate();
      try {
        const { BrainBench } =
          await import("../../../packages/collector/src/e2e/brain-bench/bench.js");
        const settings = openSettings(episodes[0]!);
        const raw = await transferPhase("raw-start", () =>
          BrainBench.start({
            ...settings,
            extraGatewayConfig: {
              ...settings.extraGatewayConfig,
              agent: { useBrainKnowledgeMode: "check_all_sources" },
            },
            brainAgent: false,
          }),
        );
        try {
          const h = raw.harness;
          await transferPhase("raw-intake", async () => {
            await parked(h);
            const originals = new Map<string, Original>();
            // The clock write route requires an active Brain. Keep this arm
            // parked throughout and seed each new arrival at process startup.
            // It has no scheduled reviews to run between arrival and cutoff.
            for (const [index, episode] of episodes.entries()) {
              const receipt = episode.receivedAt ?? episode.at;
              if (index) {
                await h.restartGateway(launch(receipt));
                await parked(h);
              }
              const now = await raw.clock.now();
              if (!now.virtual || now.now !== Date.parse(receipt))
                throw Error("Control arrival clock mismatch");
              await ingestEpisode(raw, episode, originals);
            }
          });
          await transferPhase("raw-freeze", () =>
            freeze(raw, join(directory, "raw"), at, AbortSignal.timeout(120_000)),
          );
          if (env.HOME) process.env.HOME = env.HOME;
          if (env.CODEX_HOME) process.env.CODEX_HOME = env.CODEX_HOME;
          const step = writer.steps.at(-1)!;
          for (const arm of ["maintained", "raw"] as const) {
            await transferPhase(arm === "maintained" ? "writer-checkpoint" : "raw-checkpoint", () =>
              checkStopped(join(directory, arm, basename(h.getDbPath())), episodes, step, arm),
            );
          }
          const fork: Fork = async (arm, backend, signal) => {
            if (arm !== "raw" && arm !== "maintained") throw Error("Unknown transfer arm");
            const db = await transferPhase("fork-open", () =>
              startReader(h, join(directory, arm), at, backend, signal),
            );
            try {
              const roster = await transferPhase("fork-roster", () =>
                db.transaction(() => readerRoster(db, episodes, step, arm))(),
              );
              return { h, roster };
            } finally {
              db.close();
            }
          };
          await transferPhase("readers", () => work(writer, fork, run, check, stop));
        } finally {
          await transferPhase("raw-stop", () => raw.destroy());
        }
      } finally {
        restore();
        process.env = env;
      }
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
