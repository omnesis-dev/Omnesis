// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { z } from "zod";
import { exclusive, freezeGuard, sealResult, verifyResultSeal } from "../qualification-custody.mjs";
import { checkModel, modelStamp, withModel } from "../dialogue-bridge.mjs";
import { MODEL } from "../dialogue-protocol.mjs";
import { candidate } from "./arrival-candidate.mjs";
import { snapshots } from "./arrival-story.mjs";
import { freshSnapshots } from "./arrival-fresh.mjs";
import { fixture } from "./arrival-fixture.mjs";
import {
  exchange,
  exposure,
  hash,
  issuedAction,
  LIMIT,
  receipt,
  round,
  script,
  usage,
} from "./arrival-gateway.mjs";

const version = "arrival-v10";
// Each arm comes first three times. Every ordered pair of consecutive
// presentations also occurs three times across these twelve histories.
export const orders = [
  ["blank", "direct", "originals", "focused"],
  ["direct", "focused", "blank", "originals"],
  ["focused", "originals", "direct", "blank"],
  ["originals", "blank", "focused", "direct"],
] as const;
const rawHash = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
const sources = (files: string[]) =>
  hash(files.map((f) => rawHash(readFileSync(new URL(f, import.meta.url)))));
const contract = () =>
  sources([
    ...[
      "story",
      "fresh",
      "fresh-keys",
      "fixture",
      "gateway",
      "ledger",
      "proof",
      "questions",
      "score",
      "run",
      "candidate",
      "opening",
    ].map((n) => "arrival-" + n + ".mts"),
    "matched-overview.mts",
    "annotation-errors.mts",
    "replay.mts",
    "story.mts",
    "../../../package-lock.json",
    "../dialogue-bridge.mts",
    "../rehearsal-search.mts",
    "../dialogue-protocol.mts",
    "../dialogue-documents.mts",
    "../dialogue-trace.mts",
    "../dialogue-gateway.mts",
    "../qualification-custody.mts",
    "../luna.mts",
    "../open/transfer-roster.mts",
    "../reader-ready.mts",
    "../gateway.mts",
    "../../watch/codex.ts",
  ]);
export function command(argv: string[], env: NodeJS.ProcessEnv) {
  const fresh = argv.at(-1) === "--fresh";
  const directOnly = fresh || argv.at(-1) === "--direct";
  const args = directOnly ? argv.slice(0, -1) : argv;
  const [stage, root, third, fourth] = args;
  if (!root || !isAbsolute(root) || env.CI || env.VITEST || env.NODE_ENV === "test")
    throw Error("Manual arrivals only");
  const roster = { root, directOnly, fresh };
  if (stage === "report" && args.length === 2) return { stage, ...roster } as const;
  const size = (n = "2") => {
    if (!/^(?:[1-9]|[1-3]\d|4[0-8])$/.test(n)) throw Error("Expected 1 to 48 exchanges");
    if (directOnly && Number(n) > 12) throw Error("Expected 1 to 12 owner exchanges");
    return Number(n);
  };
  if (stage === "dry" && args.length <= 3) return { stage, ...roster, max: size(third) } as const;
  if (!third || !isAbsolute(third)) throw Error("Missing absolute quota guard");
  if (stage === "freeze" && args.length === 3) return { stage, ...roster, guard: third } as const;
  if (stage === "live" && args.length <= 4)
    return { stage, ...roster, guard: third, max: size(fourth) } as const;
  throw Error("Invalid arrival command");
}

const cut = z.strictObject({ image: z.string(), inventoryHash: z.string(), blank: z.string() });
const snapshot = z.strictObject({
  id: z.string(),
  maintained: cut,
  originals: cut,
  question: z.string(),
});
const assignment = z.strictObject({
  version: z.literal(version),
  mode: z.enum(["dry", "live"]),
  model: z.literal(MODEL),
  directOnly: z.boolean(),
  fresh: z.boolean(),
  catalog: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  guard: z.string().nullable(),
  location: z.string(),
  contract: z.string(),
  candidate: z.string(),
  worlds: z.array(snapshot).length(12),
});
const outcome = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("complete"), receipt }),
  z.strictObject({
    state: z.literal("failed"),
    issued: z.array(issuedAction).max(LIMIT),
    phase: z.string().regex(/^[a-z0-9_-]+$/),
  }),
]);
const setupReceipt = z.strictObject({
  state: z.union([exposure, z.literal("failed"), z.literal("quota")]),
  ms: z.number().int().nonnegative().safe(),
  phase: z.string().regex(/^[a-z0-9_-]+$/),
});
type Setup = z.infer<typeof setupReceipt> | { state: "interrupted" };
export type Case = {
  setups: Setup[];
  id: string;
  arm: (typeof orders)[number][number];
  exposures: z.infer<typeof exposure>[];
  calls: { info: z.infer<typeof round>; usage?: z.infer<typeof usage> }[];
  result?: z.infer<typeof outcome>;
};

type Config = ReturnType<typeof command>;
function pin(config: Config) {
  return "guard" in config && config.guard
    ? freezeGuard({ stage: "freeze", root: config.root, guard: config.guard, candidate: version })
    : null;
}

// A completely missing opening would otherwise be indistinguishable
// from a legitimate link-only turn in the scripted rehearsal. Verify a
// known short, eligible source after delivery. No key enters the chat.
export function verifyRehearsal(id: string, arm: string, result: z.infer<typeof receipt>) {
  if (
    id === "s1a" &&
    arm === "direct" &&
    (result.actions[0] !== "search_many" ||
      !result.accepted.some((a) => a.key === "q18" && a.step === 0 && a.acceptedAt === 2))
  )
    throw Error("Missing scripted opening citation after search");
}

/** One writer. Seal every private image, admission, model meter and terminal
 * receipt independently. An unfinished exchange consumes its own place,
 * including a launch without an observed usage result. */
export async function manual(config: Config, drive = withModel, perform = exchange) {
  const { root, stage } = config;
  if (config.fresh && !config.directOnly) throw Error("Second life requires the direct arm");
  const roster = config.fresh ? freshSnapshots : snapshots;
  if (
    stage === "live" &&
    drive === withModel &&
    (process.env.CI || process.env.VITEST || process.env.NODE_ENV === "test")
  )
    throw Error("Manual arrivals only");
  return exclusive(root, stage === "freeze" || stage === "dry", async (location) => {
    const put = (name: string, value: unknown) => {
      const path = join(root, name);
      writeFileSync(path, Buffer.isBuffer(value) ? value : JSON.stringify(value), {
        flag: "wx",
        mode: 0o600,
      });
      sealResult(root, version, path);
    };
    if (stage === "freeze" || stage === "dry") {
      const revision = candidate();
      const worlds = roster.map((id) => {
        const snap = fixture(id);
        const pack = (name: string, { image, rows, blank }: typeof snap.originals) => {
          const packed = gzipSync(image, { level: 1 });
          put(id + name + ".db.gz", packed);
          return { image: rawHash(packed), inventoryHash: hash(rows), blank: hash(blank) };
        };
        return { id, maintained: pack("", snap), originals: pack("-originals", snap.originals) };
      });
      // No question file or solution is opened before the last passive capture.
      const { question } = await import("./arrival-questions.mjs");
      if (revision !== candidate()) throw Error("Changed arrival candidate");
      put("assignment", {
        version,
        model: MODEL,
        directOnly: config.directOnly,
        fresh: config.fresh,
        mode: stage === "dry" ? "dry" : "live",
        guard: pin(config),
        catalog: stage === "freeze" && drive === withModel ? await modelStamp() : null,
        location,
        contract: contract(),
        candidate: revision,
        worlds: worlds.map((w) => ({ ...w, question: question(w.id) })),
      });
    }
    const { question } = await import("./arrival-questions.mjs");
    const load = () => {
      const files = new Set(readdirSync(root));
      const unused = new Set(readdirSync(join(root, "reservations")));
      files.delete("run.lock");
      files.delete("reservations");
      const take = (file: string, binary = false): unknown => {
        const path = join(root, file);
        verifyResultSeal(root, version, path, unused);
        if (!files.delete(file)) return undefined;
        return binary ? rawHash(readFileSync(path)) : JSON.parse(readFileSync(path, "utf8"));
      };
      const plan = assignment.parse(take("assignment"));
      if (
        plan.directOnly !== config.directOnly ||
        plan.fresh !== config.fresh ||
        plan.contract !== contract() ||
        plan.location !== location ||
        (stage !== "report" &&
          (plan.candidate !== candidate() ||
            plan.guard !== pin(config) ||
            (stage === "dry") !== (plan.mode === "dry")))
      )
        throw Error("Changed arrival inputs");
      const fingerprint = hash(plan);
      let pending = false;
      const rows: Case[] = plan.worlds.flatMap((w, i) => {
        if (
          w.id !== roster[i] ||
          w.question !== question(w.id) ||
          take(w.id + ".db.gz", true) !== w.maintained.image ||
          take(w.id + "-originals.db.gz", true) !== w.originals.image
        )
          throw Error("Unbound snapshot");
        const order: readonly Case["arm"][] = plan.directOnly
          ? ["direct"]
          : orders[i % orders.length]!;
        return order.map((arm) => {
          const id = w.id + "-" + arm;
          const exposures: Case["exposures"] = [];
          const setups: Setup[] = [];
          for (let n = 1; ; n++) {
            const beginning = take(id + "." + n + ".setup");
            if (beginning === undefined) break;
            if (pending) throw Error("Noncontiguous openings");
            const ticket = hash([fingerprint, id, setups]);
            z.strictObject({ ticket: z.literal(ticket) }).parse(beginning);
            const opening = take(id + "." + n + ".opening");
            if (opening === undefined) {
              setups.push({ state: "interrupted" });
              continue;
            }
            const { record } = z
              .strictObject({ ticket: z.literal(ticket), record: setupReceipt })
              .parse(opening);
            setups.push(record);
            if (record.state !== "failed" && record.state !== "quota") exposures.push(record.state);
          }
          const calls: Case["calls"] = [];
          for (let n = 1; n <= LIMIT; n++) {
            const ticket = hash([fingerprint, id, setups, n, calls]);
            const begin = take(id + "." + n + ".start"),
              meter = take(id + "." + n + ".usage");
            if (begin === undefined && meter === undefined) continue;
            if (
              pending ||
              setups.at(-1)?.state !== "ready" ||
              calls.length + 1 !== n ||
              (n > 1 && !calls.at(-1)?.usage)
            )
              throw Error("Noncontiguous calls");
            const { info } = z
              .strictObject({ ticket: z.literal(ticket), info: round })
              .parse(begin);
            const data =
              meter === undefined
                ? undefined
                : z.strictObject({ stamp: z.literal(hash([ticket, info])), usage }).parse(meter)
                    .usage;
            calls.push({ info, usage: data });
          }
          const answer = take(id + ".end");
          if (!calls.length) pending = true;
          const result =
            answer === undefined
              ? undefined
              : z
                  .strictObject({
                    ticket: z.literal(hash([fingerprint, id, setups, calls])),
                    outcome,
                  })
                  .parse(answer).outcome;
          if (
            result &&
            (pending ||
              (result.state === "failed" &&
                result.issued.length > calls.filter((c) => c.usage).length) ||
              (result.state === "complete" &&
                (calls.length !== result.receipt.actions.length || calls.some((c) => !c.usage))))
          )
            throw Error("Unexpected terminal receipt");
          return { id: w.id, arm, exposures, setups, calls, result };
        });
      });
      if (files.size || unused.size) throw Error("Unrecognized arrival files");
      return { fingerprint, rows, plan };
    };
    const current = load();
    const verify = () => {
      if (hash(load()) !== hash(current)) throw Error("Changed arrival journal");
    };
    if ((stage === "live" || stage === "dry") && current.rows.some((c) => !c.calls.length)) {
      const guard = stage === "live" ? config.guard : undefined;
      await drive(guard, async (run, check, stop, stamp) => {
        if (stage === "live" && drive === withModel) checkModel(current.plan.catalog ?? "", stamp);
        if ((stage === "live") !== !!check) throw Error("Missing quota guard");
        const { fingerprint, plan, rows } = current;
        for (const entry of rows.filter((c) => !c.calls.length).slice(0, config.max)) {
          stop.throwIfAborted();
          verify();
          const { calls, exposures, setups } = entry;
          const previous = exposures.length;
          const id = entry.id + "-" + entry.arm;
          const world = plan.worlds.find((w) => w.id === entry.id)!;
          const raw = entry.arm === "originals";
          const chosen = raw ? world.originals : world.maintained;
          const packed = readFileSync(join(root, entry.id + (raw ? "-originals.db.gz" : ".db.gz")));
          if (rawHash(packed) !== chosen.image) throw Error("Changed launch image");
          const prior = raw
            ? undefined
            : rows.find(
                (r) =>
                  r.id === entry.id && r.arm !== entry.arm && r.arm !== "originals" && !!r.calls[0],
              );
          let phase = "start",
            blocked = false,
            quotaRefused = false,
            admitted = false,
            ticket = "";
          const issued: z.infer<typeof issuedAction>[] = [];
          let result: z.infer<typeof outcome>;
          // Seal startup before launching the gateway. Even an interrupted
          // restore remains visible on resume without charging a model call.
          const prefix = id + "." + (setups.length + 1);
          const admission = hash([fingerprint, id, setups]);
          put(prefix + ".setup", { ticket: admission });
          setups.push({ state: "interrupted" });
          const started = performance.now();
          function note(state: z.infer<typeof setupReceipt>["state"]) {
            verify();
            const record = setupReceipt.parse({
              state,
              phase,
              ms: Math.round(performance.now() - started),
            });
            put(prefix + ".opening", { ticket: admission, record });
            setups[setups.length - 1] = record;
          }
          try {
            const received = await perform(
              {
                question: world.question,
                arm: entry.arm,
                image: gunzipSync(packed, { maxOutputLength: 128 * 1024 * 1024 }),
                blank: chosen.blank,
                inventoryHash: chosen.inventoryHash,
                expectedShape: prior?.calls[0]?.info.shape,
              },
              {
                stop,
                run: stage === "dry" ? script : run,
                guard: check
                  ? async (signal) => {
                      // A guard crash, cancellation or failed catalog check
                      // is a setup failure, not a confirmed quota refusal.
                      admitted = false;
                      blocked = true;
                      quotaRefused = false;
                      const code = await check(signal);
                      signal.throwIfAborted();
                      quotaRefused = Number.isInteger(code) && code !== 0;
                      admitted = code === 0;
                      blocked = !admitted;
                      return code;
                    }
                  : undefined,
                phase: (name) => {
                  // Translation diagnostics can include camel-cased wire fields.
                  // Keep every terminal receipt parseable, including failures.
                  const normalized = name.toLowerCase();
                  phase = /^[a-z0-9_-]+$/.test(normalized) ? normalized : "unknown";
                },
                observe: (value) => {
                  if ((stage === "live" && !admitted) || blocked || previous !== exposures.length)
                    throw Error("Invalid opening");
                  const state = exposure.parse(value);
                  note(state);
                  exposures.push(state);
                },
                issue: (name) => {
                  if (issued.length + 1 !== calls.length || !calls.at(-1)?.usage)
                    throw Error("Unexpected action");
                  issued.push(issuedAction.parse(name));
                },
                begin: (n, raw) => {
                  if (
                    (stage === "live" && !admitted) ||
                    blocked ||
                    stop.aborted ||
                    exposures.length !== previous + 1 ||
                    exposures.at(-1) !== "ready" ||
                    n !== calls.length + 1 ||
                    n > LIMIT ||
                    (n > 1 && !calls.at(-1)?.usage)
                  )
                    throw Error("Invalid reservation");
                  verify();
                  admitted = false;
                  const info = round.parse(raw);
                  ticket = hash([fingerprint, id, setups, n, calls]);
                  put(id + "." + n + ".start", { ticket, info });
                  calls.push({ info });
                },
                finish: (n, raw) => {
                  if (n !== calls.length || !calls[n - 1] || calls[n - 1]!.usage)
                    throw Error("Invalid usage");
                  verify();
                  const call = calls[n - 1]!;
                  call.usage = usage.parse(raw);
                  put(id + "." + n + ".usage", {
                    stamp: hash([ticket, call.info]),
                    usage: call.usage,
                  });
                },
              },
            );
            if (stage === "dry") verifyRehearsal(entry.id, entry.arm, received);
            if (!calls.length || hash(issued) !== hash(received.actions))
              throw Error("Unconfirmed actions");
            result = { state: "complete", receipt: receipt.parse(received) };
          } catch {
            if (!calls.length) {
              if (blocked) phase = "guard";
              if (setups.at(-1)?.state === "interrupted") note(quotaRefused ? "quota" : "failed");
              throw Error("Arrival stopped before admission at " + phase);
            }
            result = { state: "failed", issued, phase: blocked ? "guard" : phase };
          }
          verify();
          put(id + ".end", {
            ticket: hash([fingerprint, id, setups, calls]),
            outcome: outcome.parse(result),
          });
          entry.result = result;
          verify();
          if (result.state === "failed") throw Error("Reserved arrival failed at " + result.phase);
        }
      });
    }
    return load();
  });
}
