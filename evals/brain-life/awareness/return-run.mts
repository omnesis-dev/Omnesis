// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { exclusive, freezeGuard, sealResult, verifyResultSeal } from "../qualification-custody.mjs";
import { checkModel, modelStamp, withModel } from "../dialogue-bridge.mjs";
import { MODEL } from "../dialogue-protocol.mjs";
import { candidate } from "./arrival-candidate.mjs";
import { exchange, digest, limit, type Driver } from "./return-gateway.mjs";
import { openingState, type OpeningState } from "./return-score.mjs";
import { trials } from "./return-story.mjs";

const version = "return-v4";
export function command(argv: string[], env: NodeJS.ProcessEnv) {
  const [stage, root, guard, count = "2"] = argv;
  if (!root || !isAbsolute(root) || env.CI || env.VITEST || env.NODE_ENV === "test")
    throw Error("Manual return experiment only");
  if ((stage === "report" || stage === "dry") && argv.length === 2) return { stage, root } as const;
  if (
    stage === "live" &&
    guard &&
    isAbsolute(guard) &&
    argv.length <= 4 &&
    /^[1-9]\d?$/.test(count) &&
    Number(count) <= trials.length
  )
    return { stage, root, guard, count: Number(count) } as const;
  throw Error("Invalid return experiment");
}

function fingerprint() {
  const inputs = [
    ...["run", "story", "score", "gateway"].map((n) => "return-" + n + ".mts"),
    ...["bridge", "documents", "gateway", "protocol", "trace"].map(
      (n) => "../dialogue-" + n + ".mts",
    ),
    "../gateway.mts",
    "../rehearsal-search.mts",
    "../open/transfer-roster.mts",
    "../reader-ready.mts",
    "../qualification-custody.mts",
    "../luna.mts",
    "../../watch/codex.ts",
    "annotation-errors.mts",
    "arrival-candidate.mts",
    "../../../package-lock.json",
  ];
  return digest([
    version,
    candidate(),
    MODEL,
    trials,
    inputs.sort().map((f) => [
      f,
      createHash("sha256")
        .update(readFileSync(new URL(f, import.meta.url)))
        .digest("hex"),
    ]),
  ]);
}

type Metrics = Awaited<ReturnType<typeof exchange>>;
type Cost = Parameters<NonNullable<Driver["live"]>["finish"]>[1];
type Reservation = {
  opening: number;
  inputBytes: number;
  packetDocuments: number;
  packetMatch: boolean;
};
type Result = { metrics: Metrics } | { failure: string };
type JournalRow = {
  id: string;
  warm: boolean;
  openings: OpeningState[];
  calls: { reserved: Reservation; usage?: Cost }[];
  result?: Result;
};

function verifyOpening(
  openings: readonly OpeningState[],
  expected: number,
  { opening, packetMatch, packetDocuments }: Reservation,
) {
  const state = openings.at(-1);
  if (
    opening !== openings.length ||
    !Number.isInteger(packetDocuments) ||
    packetDocuments < 0 ||
    packetDocuments > 3 ||
    packetMatch !== (state === "ready")
  )
    throw Error("Unverified opening");
  if (state === "ready" && expected === packetDocuments) return;
  if (state === "missing" && expected > 0 && !packetDocuments) return;
  if (state === "unexpected" && !expected && packetDocuments > 0) return;
  if (state === "mismatch" && expected > 0 && packetDocuments > 0) return;
  throw Error("Unverified opening");
}

// A reservation is written before each model dispatch. A missing usage or
// terminal receipt consumes the exchange. The second seal detects a lost file.
export function journal(root: string, location: string, source: string) {
  const put = (name: string, value: unknown) => {
    const file = join(root, name);
    writeFileSync(file, JSON.stringify({ location, source, name, value }), {
      mode: 0o600,
      flag: "wx",
    });
    sealResult(root, version, file);
  };
  function load() {
    const files = new Set(readdirSync(root)),
      seals = new Set(readdirSync(join(root, "reservations")));
    files.delete("run.lock");
    files.delete("reservations");
    function read<T>(name: string): T | undefined {
      const file = join(root, name);
      verifyResultSeal(root, version, file, seals);
      if (!files.delete(name)) return;
      const entry = JSON.parse(readFileSync(file, "utf8")) as {
        name: string;
        location: string;
        source: string;
        value: T;
      };
      if (entry.location !== location || entry.source !== source || entry.name !== name)
        throw Error("Changed return candidate");
      return entry.value;
    }
    const dry = read<{ id: string; packetDocuments: number }[]>("dry");
    if (
      !dry ||
      digest(dry) !==
        digest(
          trials.map((t) => ({
            id: t.id,
            packetDocuments: t.warm ? t.episode.expectedPacket.length : 0,
          })),
        )
    )
      throw Error("Missing return rehearsal");
    const guard = read<string>("guard");
    let pending = false;
    const rows: JournalRow[] = trials.map(({ id, warm, episode }) => {
      const openings: OpeningState[] = [];
      for (let n = 1; ; n++) {
        const state = read<unknown>(id + "-opening-" + n);
        if (state === undefined) break;
        if (!guard || pending) throw Error("Unordered opening");
        openings.push(openingState.parse(state));
      }
      const calls: JournalRow["calls"] = [];
      for (let n = 1; n <= limit; n++) {
        const reserved = read<Reservation>(id + "-" + n),
          usage = read<Cost>(id + "-" + n + "-usage");
        if (usage && !reserved) throw Error("Orphan metering");
        if (!reserved) continue;
        if (!guard || pending || n !== calls.length + 1 || (n > 1 && !calls.at(-1)?.usage))
          throw Error("Unordered admission");
        verifyOpening(openings, warm ? episode.expectedPacket.length : 0, reserved);
        if (calls.length && calls[0]!.reserved.packetDocuments !== reserved.packetDocuments)
          throw Error("Changed opening");
        calls.push({ reserved, usage });
      }
      const result = read<Result>(id + "-result");
      if (!calls.length) {
        pending = true;
        if (result) throw Error("Orphan result");
      }
      if (
        result &&
        "metrics" in result &&
        (calls.some((c) => !c.usage) ||
          result.metrics.requests !== calls.length ||
          result.metrics.requestBytes !==
            calls.reduce((sum, c) => sum + c.reserved.inputBytes, 0) ||
          calls.some(
            (c) =>
              c.reserved.packetMatch !== result.metrics.packetMatch ||
              c.reserved.packetDocuments !== result.metrics.packetDocuments,
          ))
      )
        throw Error("Unpaired metering");
      return { id, warm, openings, calls, result };
    });
    if (files.size || seals.size) throw Error("Unexpected receipts");
    return { rows, guard, dry };
  }
  return { put, load };
}

export function report(rows: JournalRow[]) {
  const results = rows.map(({ id, warm, openings, calls, result }) => {
    const metered = calls.flatMap((c) => (c.usage ? [c.usage] : []));
    return {
      id,
      warm,
      firstDispatch: openings.at(0) ?? "unobserved",
      restarts: Math.max(0, openings.length - 1),
      packetMatch: calls[0]?.reserved.packetMatch ?? null,
      packetDocuments: calls[0]?.reserved.packetDocuments ?? null,
      firstPassSuccess:
        openings.length === 1 &&
        openings[0] === "ready" &&
        !!result &&
        "metrics" in result &&
        result.metrics.success,
      state: result
        ? "metrics" in result
          ? "complete"
          : "failed"
        : calls.length
          ? "interrupted"
          : "pending",
      requests: calls.length,
      unmetered: calls.length - metered.length,
      uncachedInput: metered.reduce((n, c) => n + c.inputTokens, 0),
      cachedInput: metered.reduce((n, c) => n + c.cachedTokens, 0),
      output: metered.reduce((n, c) => n + c.outputTokens, 0),
      modelMs: metered.reduce((n, c) => n + c.ms, 0),
      ...result,
    };
  });
  // Compare only pairs where both sides were attempted, never remove a
  // failed arm from the quality denominator. Keep partial costs visible.
  const pairs = results.filter((r, i) => r.requests && results[i ^ 1]?.requests);
  const arms = [false, true].map((warm) => {
    const side = pairs.filter((r) => r.warm === warm);
    const scored = side.flatMap((r) => ("metrics" in r && r.metrics ? [r.metrics] : []));
    return {
      warm,
      attempted: side.length,
      packetMatches: side.filter((r) => r.packetMatch).length,
      firstPassSuccess: side.filter((r) => r.firstPassSuccess).length,
      firstPassOneSearchFromOpening: side.filter(
        (r) => r.firstPassSuccess && "metrics" in r && r.metrics?.oneSearchFromOpening,
      ).length,
      firstPassZeroRetrievalGrounded: side.filter(
        (r) => r.firstPassSuccess && "metrics" in r && r.metrics?.zeroRetrievalGrounded,
      ).length,
      completed: scored.length,
      correct: scored.filter((m) => m.correct).length,
      success: scored.filter((m) => m.success).length,
      correctAbstentions: scored.filter((m) => m.success && m.abstained).length,
      grounded: scored.filter((m) => m.grounded).length,
      groundedAtOpen: scored.filter((m) => m.groundedAtOpen).length,
      oneSearchFromOpening: scored.filter((m) => m.oneSearchFromOpening).length,
      zeroRetrievalGrounded: scored.filter((m) => m.zeroRetrievalGrounded).length,
      retrievals: scored.reduce((n, m) => n + m.retrievals, 0),
      requests: side.reduce((n, r) => n + r.requests, 0),
      unmetered: side.reduce((n, r) => n + r.unmetered, 0),
      input: side.reduce((n, r) => n + r.uncachedInput + r.cachedInput, 0),
      output: side.reduce((n, r) => n + r.output, 0),
    };
  });
  // Count the first observed packet even when no paid request was possible
  // or the other side of this pair has not yet run.
  const openings = {
    assigned: results.length,
    observed: results.filter((r) => r.firstDispatch !== "unobserved").length,
    firstDispatch: Object.fromEntries(
      [...new Set(results.map((r) => r.firstDispatch))]
        .sort()
        .map((state) => [state, results.filter((r) => r.firstDispatch === state).length]),
    ),
    restarts: results.reduce((n, r) => n + r.restarts, 0),
    firstPassSuccess: results.filter((r) => r.firstPassSuccess).length,
  };
  return { openings, arms, results };
}

async function main() {
  const config = command(process.argv.slice(2), process.env),
    { root } = config;
  const source = fingerprint();
  return exclusive(root, config.stage === "dry", async (location) => {
    const { load, put } = journal(root, location, source);
    if (config.stage === "report") return { source, ...report(load().rows) };
    const live = config.stage === "live";
    const catalog = live ? await modelStamp() : undefined;
    const pin = () =>
      config.stage === "live"
        ? digest([
            catalog,
            freezeGuard({ stage: "live", root, guard: config.guard, candidate: source }),
          ])
        : undefined;
    const guard = pin();
    const state = live ? load() : undefined;
    if (live && state?.guard && state.guard !== guard) throw Error("Changed quota guard");
    if (live && !state?.guard) put("guard", guard);
    const dry: { id: string; packetDocuments: number }[] = [];
    const selected = trials
      .filter((_, i) => !state?.rows[i]?.calls.length)
      .slice(0, config.stage === "live" ? config.count : trials.length);
    if (!selected.length) return { source, pending: 0 };
    await withModel(
      config.stage === "live" ? config.guard : undefined,
      async (run, check, stop, stamp) => {
        if (live) checkModel(catalog ?? "", stamp);
        if (live !== !!check) throw Error("Missing quota guard");
        for (const trial of selected) {
          stop.throwIfAborted();
          const { id } = trial;
          const openings = [...(state?.rows.find((r) => r.id === id)?.openings ?? [])];
          const prior = openings.length;
          let admitted = false;
          let phase = "begin",
            started = 0;
          const driver: Driver = {
            stop,
            phase: (s) => {
              phase = s;
            },
          };
          if (check)
            driver.live = {
              run,
              check: async (signal) => {
                if (pin() !== guard || fingerprint() !== source) throw Error("Changed experiment");
                const code = await check(signal);
                admitted = code === 0;
                return code;
              },
              observe(value) {
                if (!admitted || openings.length !== prior || started)
                  throw Error("Unexpected opening");
                openings.push(openingState.parse(value));
                put(id + "-opening-" + openings.length, value);
              },
              reserve(n, inputBytes, packetDocuments, packetMatch) {
                if (
                  !admitted ||
                  openings.length !== prior + 1 ||
                  stop.aborted ||
                  n !== started + 1 ||
                  n > limit ||
                  pin() !== guard ||
                  fingerprint() !== source
                )
                  throw Error("Changed admission");
                admitted = false;
                const reservation = {
                  opening: openings.length,
                  inputBytes,
                  packetDocuments,
                  packetMatch,
                };
                verifyOpening(
                  openings,
                  trial.warm ? trial.episode.expectedPacket.length : 0,
                  reservation,
                );
                put(id + "-" + n, reservation);
                started = n;
              },
              finish(n, usage) {
                put(id + "-" + n + "-usage", usage);
              },
            };
          process.stderr.write("[return] " + id + "\n");
          try {
            const metrics = await exchange(trial, driver);
            if (live) {
              if (started !== metrics.requests || fingerprint() !== source)
                throw Error("Changed result");
              put(id + "-result", { metrics });
            } else dry.push({ id, packetDocuments: metrics.packetDocuments });
          } catch {
            if (started) put(id + "-result", { failure: phase });
            throw Error("Return stopped at " + id + "/" + phase);
          }
        }
      },
    );
    if (!live) {
      if (fingerprint() !== source) throw Error("Changed rehearsal");
      put("dry", dry);
    }
    const { rows } = load();
    return {
      source,
      rehearsed: dry.length,
      openings: report(rows).openings,
      started: rows.filter((r) => r.calls.length).length,
      pending: rows.filter((r) => !r.calls.length).length,
    };
  });
}
if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(await main(), null, 2) + "\n");
  } catch (error) {
    const safe =
      error instanceof Error && /^Return stopped at [a-z-]+\/[a-z0-9_-]+$/.test(error.message);
    process.stderr.write(
      (safe ? error.message : "Check the return candidate, command, guard and receipts.") +
        " No reserved exchange can retry.\n",
    );
    process.exitCode = 1;
  }
}
