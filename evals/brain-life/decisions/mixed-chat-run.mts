// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Manual conversations on the real owner path. Use one private directory
// per candidate. Report pairs only after both arms close the same roster.
import { readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { candidate } from "../awareness/arrival-candidate.mjs";
import { exclusive, freezeGuard, sealResult, verifyResultSeal } from "../qualification-custody.mjs";
import { checkModel, modelStamp, withModel } from "../dialogue-bridge.mjs";
import { MODEL } from "../dialogue-protocol.mjs";
import { readPrivate, write } from "../dialogue-run.mjs";
import { digest, mixedBanks } from "./cases.mjs";
import { mixedImages, mixedChat, type MixedImages } from "./mixed-chat.mjs";
import { adjudicate, summarize, observation, type Exchange } from "./mixed-chat-grades.mjs";

const version = "mixed-chat-1";
const bank = z.enum(mixedBanks);
const natural = z.number().int().nonnegative().safe();
const signature = z.string().regex(/^[a-f0-9]{64}$/);
const assignment = z.strictObject({
  version: z.literal(version),
  model: z.literal(MODEL),
  location: signature,
  guard: signature.nullable(),
  catalog: signature.nullable(),
  source: signature,
  harness: signature,
  bank,
  snapshot: signature,
  rosterDigest: signature,
  order: z.array(natural).min(1),
});
type Plan = z.infer<typeof assignment>;
const fee = z.strictObject({
  ms: natural,
  inputTokens: natural,
  cachedTokens: natural,
  outputTokens: natural,
});
const start = z.strictObject({ stamp: signature, inputBytes: natural });
type Call = { start: z.infer<typeof start>; fee?: z.infer<typeof fee> };
type Config = {
  root: string;
  mode: "dry" | "freeze" | "live";
  bank: MixedImages["bank"];
  guard?: string;
  max: number;
};

function harness() {
  const files = [
    ...readdirSync(import.meta.dirname)
      .filter((n) => n.startsWith("mixed-") && n.endsWith(".mts"))
      .sort(),
    "cases.mts",
    "locators.mts",
    "../archive/store.mts",
    "../awareness/arrival-candidate.mts",
    "../awareness/arrival-proof.mts",
    "../awareness/return-score.mts",
    "../open/transfer-roster.mts",
    "../gateway.mts",
    "../reader-ready.mts",
    "../qualification-custody.mts",
    "../dialogue-bridge.mts",
    "../dialogue-documents.mts",
    "../dialogue-gateway.mts",
    "../dialogue-protocol.mts",
    "../rehearsal-search.mts",
    "../dialogue-trace.mts",
    "../dialogue-run.mts",
    "../luna.mts",
    "../../watch/codex.ts",
    "../../../package-lock.json",
  ];
  return digest(files.map((n) => [n, digest(readFileSync(new URL(n, import.meta.url), "utf8"))]));
}
const ticket = (a: Plan) => digest(a);
const prefix = (i: number) => "question-" + i;

function log(root: string, location: string) {
  const put = (name: string, value: unknown) => {
    const path = join(root, name);
    write(path, value);
    sealResult(root, version, path);
  };
  function read() {
    const unused = new Set(readdirSync(join(root, "reservations")));
    const rest = new Set(readdirSync(root).filter((f) => f !== "reservations" && f !== "run.lock"));
    const take = (name: string) => {
      const path = join(root, name);
      verifyResultSeal(root, version, path, unused);
      return rest.delete(name) ? readPrivate(path) : undefined;
    };
    const plan = assignment.parse(take("assignment"));
    const stamp = ticket(plan);
    if (
      plan.location !== location ||
      plan.harness !== harness() ||
      new Set(plan.order).size !== plan.order.length
    )
      throw Error("Changed experiment");
    const captured = new Map<number, Exchange>();
    let pending = false;
    for (const position of plan.order) {
      const name = prefix(position);
      const calls: Call[] = [];
      for (let n = 1; n <= 4; n++) {
        const begin = take(name + "." + n + ".start");
        if (begin === undefined) continue;
        if (n !== calls.length + 1 || (n !== 1 && !calls.at(-1)?.fee))
          throw Error("Unordered calls");
        const entry = z
          .strictObject({ ticket: z.literal(digest([stamp, position, n, calls])), start })
          .parse(begin);
        const bill = take(name + "." + n + ".fee");
        const cost =
          bill === undefined
            ? undefined
            : z.strictObject({ ticket: z.literal(digest(entry)), fee }).parse(bill).fee;
        calls.push({ start: entry.start, ...(cost && { fee: cost }) });
      }
      const raw = take(name + ".end");
      if (!calls.length && !raw) {
        pending = true;
        continue;
      }
      if (pending) throw Error("Out of order");
      const end =
        raw === undefined
          ? undefined
          : z
              .strictObject({
                ticket: z.literal(digest([stamp, position, calls])),
                outcome: z.union([
                  observation,
                  z.strictObject({ failure: z.string().regex(/^[a-z0-9_-]+$/) }),
                ]),
              })
              .parse(raw).outcome;
      if (
        end &&
        !("failure" in end) &&
        (!calls.length || calls.some((c) => !c.fee) || calls.length !== end.rounds)
      )
        throw Error("Incomplete calls");
      captured.set(position, { calls, outcome: end });
    }
    if (rest.size || unused.size) throw Error("Unexpected results");
    return { plan, captured };
  }
  return { put, read };
}
export function readStudy(root: string) {
  return exclusive(root, false, async (location) => log(root, location).read());
}

// A missing bill can mean the local model never started, or that a
// request was charged and interrupted. Keep the receipt either way.
// On explicit resume, skip every started question, including failures.
export async function collectPending(
  order: number[],
  captured: Map<number, Exchange>,
  max: number,
  record: (position: number) => Promise<Exchange>,
) {
  for (const position of order) {
    if (captured.has(position)) continue;
    if (max-- <= 0) return;
    const entry = await record(position);
    captured.set(position, entry);
    if (
      !entry.calls.length ||
      entry.calls.some((c) => !c.fee) ||
      !entry.outcome ||
      ("failure" in entry.outcome && entry.outcome.failure === "guard")
    )
      throw Error("Dialogue stopped");
  }
}

// Guard denial before a model request leaves the question pending. A
// previously issued request, even if interrupted, always consumes its slot.
export async function capture(
  config: Config,
  drive = withModel,
  perform = mixedChat,
  library = mixedImages,
) {
  const { root, mode, guard } = config;
  if (
    (mode === "dry" && config.bank !== "practice") ||
    (mode === "dry") !== !guard ||
    process.env.CI ||
    process.env.NODE_ENV === "test" ||
    process.env.VITEST
  )
    throw Error("Manual dialogue only");
  return exclusive(root, mode !== "live", async (location) => {
    const { put, read } = log(root, location);
    const images = library(config.bank);
    const { bank, rosterDigest, snapshot } = images;
    const pin = () =>
      guard ? freezeGuard({ stage: "freeze", root, guard, candidate: version }) : null;
    const source = candidate();
    const order = images.versions
      .flatMap((v) => v.requests.map((r) => r.i))
      .sort((a, b) => digest([snapshot, a]).localeCompare(digest([snapshot, b])));
    if (mode !== "live") {
      put("assignment", {
        version,
        model: MODEL,
        location,
        guard: pin(),
        catalog: guard ? await modelStamp() : null,
        source,
        harness: harness(),
        bank,
        snapshot,
        rosterDigest,
        order,
      });
    }
    const { plan, captured } = read();
    const stamp = ticket(plan);
    const check = () => {
      if (plan.source !== candidate() || plan.guard !== pin() || plan.harness !== harness())
        throw Error("Changed runtime");
    };
    check();
    if (
      plan.bank !== bank ||
      plan.snapshot !== snapshot ||
      plan.rosterDigest !== rosterDigest ||
      digest(plan.order) !== digest(order)
    )
      throw Error("Changed questions or sources");
    if (mode !== "freeze" && order.some((i) => !captured.has(i))) {
      await drive(guard, async (run, gate, stop, catalog) => {
        if (guard) {
          if (!gate || !plan.catalog) throw Error("Missing admission");
          checkModel(plan.catalog, catalog);
        }
        await collectPending(order, captured, config.max, async (position) => {
          stop.throwIfAborted();
          check();
          const name = prefix(position);
          const calls: Call[] = [];
          let phase = "startup",
            blocked = false,
            admitted = false;
          let outcome: Exchange["outcome"];
          try {
            const result = await perform(images, position, {
              run,
              stop,
              phase: (value) => {
                phase = /^[a-z0-9_-]+$/iu.test(value) ? value.toLowerCase() : "unknown";
              },
              guard: gate
                ? async (signal) => {
                    admitted = false;
                    blocked = true;
                    const code = await gate(signal);
                    admitted = code === 0;
                    blocked = !admitted;
                    return code;
                  }
                : undefined,
              begin(n, info) {
                if (
                  (guard && !admitted) ||
                  n !== calls.length + 1 ||
                  n > 4 ||
                  (n > 1 && !calls.at(-1)?.fee)
                )
                  throw Error("Invalid call");
                admitted = false;
                check();
                const value = start.parse(info);
                put(name + "." + n + ".start", {
                  ticket: digest([stamp, position, n, calls]),
                  start: value,
                });
                calls.push({ start: value });
              },
              finish(n, usage) {
                const call = calls[n - 1];
                if (!call || call.fee || n !== calls.length) throw Error("Invalid meter");
                call.fee = fee.parse(usage);
                put(name + "." + n + ".fee", {
                  ticket: digest({
                    ticket: digest([stamp, position, n, calls.slice(0, -1)]),
                    start: call.start,
                  }),
                  fee: call.fee,
                });
              },
            });
            outcome = observation.parse({
              answer: result.trace.answer,
              citations: result.trace.citations,
              actions: result.trace.steps.map((s) => ({ tool: s.tool, errors: s.errors.length })),
              chatMs: result.chatMs,
              rounds: result.rounds.length,
              reads: result.reads,
              leads: result.leads.length,
            });
          } catch {
            if (blocked && !calls.length) throw Error("Admission paused before start");
            outcome = { failure: blocked ? "guard" : phase };
          }
          check();
          put(name + ".end", { ticket: digest([stamp, position, calls]), outcome });
          process.stderr.write(
            `captured ${captured.size + 1}/${order.length} ${"failure" in outcome ? outcome.failure : "complete"}\n`,
          );
          return { calls, outcome };
        });
      });
    }
    const verified = read();
    return summarize(verified);
  });
}

async function main(argv: string[]) {
  const [op, root, arg, guard, limit, ...rest] = argv;
  if (!root || !isAbsolute(root)) throw Error("Expected an absolute private path");
  if (op === "report" && !arg) return summarize(await readStudy(root));
  if (op === "compare" && arg && isAbsolute(arg) && root !== arg)
    return adjudicate(await readStudy(root), await readStudy(arg), argv.slice(3));
  const max = z.coerce
    .number()
    .int()
    .min(1)
    .max(128)
    .parse(limit ?? 128);
  if (
    (op === "freeze" || op === "--manual-gpt-6-luna") &&
    guard &&
    isAbsolute(guard) &&
    !rest.length &&
    !(op === "freeze" && limit)
  )
    return capture({
      root,
      bank: bank.parse(arg),
      mode: op === "freeze" ? "freeze" : "live",
      guard,
      max,
    });
  if (op === "dry" && !limit)
    return capture({
      root,
      bank: bank.parse(arg),
      mode: "dry",
      max: z.coerce
        .number()
        .int()
        .min(1)
        .max(128)
        .parse(guard ?? 1),
    });
  throw Error("Unexpected dialogue command");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.stdout.write(JSON.stringify(await main(process.argv.slice(2))) + "\n");
