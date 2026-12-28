// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { z } from "zod";
import { exclusive, freezeGuard, sealResult, verifyResultSeal } from "../qualification-custody.mjs";
import { withModel } from "../dialogue-bridge.mjs";
import { MODEL } from "../dialogue-protocol.mjs";
import { snapshots } from "./arrival-story.mjs";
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

const version = "arrival-v2";
const rawHash = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
const sources = (files: string[]) =>
  hash(files.map((f) => rawHash(readFileSync(new URL(f, import.meta.url)))));
const contract = () =>
  sources([
    ...["story", "fixture", "gateway", "ledger", "proof", "questions", "score", "run"].map(
      (n) => "arrival-" + n + ".mts",
    ),
    "replay.mts",
    "../dialogue-bridge.mts",
    "../dialogue-protocol.mts",
    "../dialogue-documents.mts",
    "../dialogue-trace.mts",
    "../dialogue-gateway.mts",
    "../qualification-custody.mts",
    "../luna.mts",
    "../open/transfer-roster.mts",
    "../gateway.mts",
    "../../watch/codex.ts",
  ]);
const candidate = () =>
  sources([
    ...[
      "owner-orientation",
      "orientation-root",
      "orientation-calendar",
      "orientation-clock",
      "orientation-briefs",
      "orientation-wiki",
      "orientation-claims",
      "orientation-tasks",
      "orientation-analytics",
      "page-directory",
      "context-reads",
      "qualified-support",
      "read-lookups",
      "reference-reader",
      "retrieval-fence",
      "answer-routes",
      "source-revision",
      "source-evidence",
      "storage-fence",
      "storage-source-fence",
      "storage-validation",
      "storage-read",
    ].map((name) => "../../../packages/gateway/src/brain/knowledge/" + name + ".ts"),
    ...["turn-context", "system-prompt", "agent-lifecycle", "service"].map(
      (name) => "../../../packages/gateway/src/agent/" + name + ".ts",
    ),
    "../../../packages/agent/src/instructions/read-only-retrieval.ts",
    "../../../packages/agent/src/tool-result-text.ts",
    "../../../packages/agent/src/session.ts",
    "../../../packages/agent/src/http-backend.ts",
  ]);
export function command(args: string[], env: NodeJS.ProcessEnv) {
  const [stage, root, third, fourth] = args;
  if (!root || !isAbsolute(root) || env.CI || env.VITEST || env.NODE_ENV === "test")
    throw Error("Manual arrivals only");
  if (stage === "report" && args.length === 2) return { stage, root } as const;
  const size = (n = "2") => {
    if (!/^(?:[1-9]|1\d|2[0-4])$/.test(n)) throw Error("Expected 1 to 24 exchanges");
    return Number(n);
  };
  if (stage === "dry" && args.length <= 3) return { stage, root, max: size(third) } as const;
  if (!third || !isAbsolute(third)) throw Error("Missing absolute quota guard");
  if (stage === "freeze" && args.length === 3) return { stage, root, guard: third } as const;
  if (stage === "live" && args.length <= 4)
    return { stage, root, guard: third, max: size(fourth) } as const;
  throw Error("Invalid arrival command");
}

const snapshot = z.strictObject({
  id: z.string(),
  image: z.string(),
  inventoryHash: z.string(),
  blank: z.string(),
  question: z.string(),
});
const assignment = z.strictObject({
  version: z.literal(version),
  mode: z.enum(["dry", "live"]),
  model: z.literal(MODEL),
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
export type Case = {
  id: string;
  arm: "direct" | "blank";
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

/** One writer. Seal every private image, admission, model meter and terminal
 * receipt independently. An unfinished exchange consumes its own place,
 * including a launch without an observed usage result. */
export async function manual(config: Config, drive = withModel, perform = exchange) {
  const { root, stage } = config;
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
      const worlds = snapshots.map((id) => {
        const { image, rows, blank } = fixture(id);
        const packed = gzipSync(image, { level: 1 });
        put(id + ".db.gz", packed);
        return { id, image: rawHash(packed), inventoryHash: hash(rows), blank: hash(blank) };
      });
      // No question file or solution is opened before the last passive capture.
      const { question } = await import("./arrival-questions.mjs");
      if (revision !== candidate()) throw Error("Changed arrival candidate");
      put("assignment", {
        version,
        model: MODEL,
        mode: stage === "dry" ? "dry" : "live",
        guard: pin(config),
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
          w.id !== snapshots[i] ||
          w.question !== question(w.id) ||
          take(w.id + ".db.gz", true) !== w.image
        )
          throw Error("Unbound snapshot");
        const order = i % 2 ? (["direct", "blank"] as const) : (["blank", "direct"] as const);
        return order.map((arm) => {
          const id = w.id + "-" + arm;
          const exposures: Case["exposures"] = [];
          for (let n = 1; ; n++) {
            const opening = take(id + "." + n + ".opening");
            if (opening === undefined) break;
            if (pending) throw Error("Noncontiguous openings");
            const ticket = hash([fingerprint, id, exposures]);
            const record = z
              .strictObject({ ticket: z.literal(ticket), state: exposure })
              .parse(opening);
            exposures.push(record.state);
          }
          const calls: Case["calls"] = [];
          for (let n = 1; n <= LIMIT; n++) {
            const ticket = hash([fingerprint, id, exposures, n, calls]);
            const begin = take(id + "." + n + ".start"),
              meter = take(id + "." + n + ".usage");
            if (begin === undefined && meter === undefined) continue;
            if (
              pending ||
              exposures.at(-1) !== "ready" ||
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
                    ticket: z.literal(hash([fingerprint, id, exposures, calls])),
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
          return { id: w.id, arm, exposures, calls, result };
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
      await drive(guard, async (run, check, stop) => {
        if ((stage === "live") !== !!check) throw Error("Missing quota guard");
        const { fingerprint, plan, rows } = current;
        for (const entry of rows.filter((c) => !c.calls.length).slice(0, config.max)) {
          stop.throwIfAborted();
          verify();
          const { calls, exposures } = entry;
          const previous = exposures.length;
          const id = entry.id + "-" + entry.arm;
          const world = plan.worlds.find((w) => w.id === entry.id)!;
          const packed = readFileSync(join(root, entry.id + ".db.gz"));
          if (rawHash(packed) !== world.image) throw Error("Changed launch image");
          const prior = rows.find((r) => r.id === entry.id && r.arm !== entry.arm);
          let phase = "start",
            blocked = false,
            admitted = false,
            ticket = "";
          const issued: z.infer<typeof issuedAction>[] = [];
          let result: z.infer<typeof outcome>;
          try {
            const received = await perform(
              {
                question: world.question,
                arm: entry.arm,
                image: gunzipSync(packed, { maxOutputLength: 128 * 1024 * 1024 }),
                blank: world.blank,
                inventoryHash: world.inventoryHash,
                expectedShape: prior?.calls[0]?.info.shape,
              },
              {
                stop,
                run: stage === "dry" ? script : run,
                guard: check
                  ? async (signal) => {
                      const code = await check(signal);
                      if (code !== 0) blocked = true;
                      admitted = code === 0;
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
                  verify();
                  const state = exposure.parse(value);
                  put(id + "." + (previous + 1) + ".opening", {
                    ticket: hash([fingerprint, id, exposures]),
                    state,
                  });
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
                  ticket = hash([fingerprint, id, exposures, n, calls]);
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
            if (!calls.length || hash(issued) !== hash(received.actions))
              throw Error("Unconfirmed actions");
            result = { state: "complete", receipt: receipt.parse(received) };
          } catch {
            if (!calls.length)
              throw Error("Arrival stopped before admission at " + (blocked ? "guard" : phase));
            result = { state: "failed", issued, phase: blocked ? "guard" : phase };
          }
          verify();
          put(id + ".end", {
            ticket: hash([fingerprint, id, exposures, calls]),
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
