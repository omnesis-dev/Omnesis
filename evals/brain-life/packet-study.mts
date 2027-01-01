// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual single-request experiments over synthetic inputs. Freeze each
 * packet and the whole roster before opening the paid lane. Record only
 * validated, bounded output and retain costs even for rejected proposals. */
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { checkModel, modelStamp, withModel } from "./dialogue-bridge.mjs";
import { MODEL } from "./dialogue-protocol.mjs";
import { exclusive, freezeGuard } from "./qualification-custody.mjs";
import { sealedTrials } from "./sealed-trials.mjs";

export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function contract(files: string[]) {
  const paths = new Set([
    "packet-study.mts",
    "qualification-custody.mts",
    "sealed-trials.mts",
    "luna.mts",
    "dialogue-protocol.mts",
    "dialogue-bridge.mts",
    "../watch/codex.ts",
    "../../package-lock.json",
    ...files,
  ]);
  return hash(
    [...paths].sort().map((file) => [
      file,
      createHash("sha256")
        .update(readFileSync(new URL(file, import.meta.url)))
        .digest("hex"),
    ]),
  );
}
export type Packet<T> = {
  id: string;
  system: string;
  input: string;
  schema: object;
  validate: (value: unknown) => T;
};
export interface Plan<T> {
  version: string;
  packets: Packet<T>[];
  source: () => string;
}
const count = z.number().int().nonnegative();
const measurement = z.object({ inputTokens: count, cachedTokens: count, outputTokens: count });
const reply = z.strictObject({
  ms: count,
  usage: measurement.optional(),
  value: z.unknown().optional(),
  failure: z.enum(["model", "aborted", "invalid"]).optional(),
});
export type Reading<T> = {
  id: string;
  reserved: boolean;
  output?: T;
  failure?: string;
  ms?: number;
  usage?: z.infer<typeof measurement>;
};

export function packetCommand(args: string[], env: NodeJS.ProcessEnv) {
  const [stage, split, root, guard, limit = "1"] = args;
  if (
    env.VITEST ||
    env.NODE_ENV === "test" ||
    env.CI ||
    !root ||
    !isAbsolute(root) ||
    (split !== "dev" && split !== "holdout")
  )
    throw Error("Manual study only");
  if ((stage === "dry" || stage === "report") && args.length === 3)
    return { stage, split, root } as const;
  if (
    stage === "live" &&
    args.length <= 5 &&
    guard &&
    isAbsolute(guard) &&
    /^(?:[1-9]|[1-5]\d|6[0-4])$/.test(limit)
  )
    return { stage, split, root, guard, limit: Number(limit) } as const;
  throw Error("Invalid study arguments");
}
type Command = ReturnType<typeof packetCommand>;

function requests<T>(plan: Plan<T>) {
  const ids = new Set<string>();
  if (!plan.packets.length) throw Error("Empty study");
  return plan.packets.map(({ id, system, input, schema }) => {
    if (
      !id ||
      ids.has(id) ||
      !system.trim() ||
      !input.trim() ||
      Buffer.byteLength(system + input) > 131072
    )
      throw Error("Invalid packet");
    ids.add(id);
    return { id, key: hash([id, system, input, schema]) };
  });
}
type Driver = { drive: typeof withModel; catalog: typeof modelStamp; guard: typeof freezeGuard };
const manual: Driver = { drive: withModel, catalog: modelStamp, guard: freezeGuard };

export async function collect<T>(
  config: Command,
  plan: Plan<T>,
  driver: Driver = manual,
  expectedGuard?: string,
) {
  if (
    config.stage === "live" &&
    driver.drive === withModel &&
    (process.env.CI || process.env.VITEST || process.env.NODE_ENV === "test")
  )
    throw Error("Manual study only");
  const { root, stage } = config;
  const source = plan.source();
  const roster = requests(plan);
  const signature = hash([config.split, MODEL, plan.version, roster]);
  const unchanged = () => {
    if (plan.source() !== source || hash(requests(plan)) !== hash(roster))
      throw Error("Changed study");
  };
  return exclusive(root, stage === "dry", async (location) => {
    const { put, open } = sealedTrials(root, location, plan.version, source);
    if (stage === "dry") put("manifest", signature);
    function read() {
      const { get, finish } = open();
      if (get<string>("manifest") !== signature) throw Error("Unsealed study");
      const guard = get<string>("guard");
      if (expectedGuard !== undefined && guard !== undefined && guard !== expectedGuard)
        throw Error("Different guard or model");
      let pending = false;
      const rows: Reading<T>[] = roster.map(({ id, key }, i) => {
        const attempt = get<string>(i + ".start");
        const result = get<unknown>(i + ".result");
        if (attempt === undefined) {
          if (result !== undefined) throw Error("Unreserved reply");
          pending = true;
          return { id, reserved: false };
        }
        if (pending || !guard || attempt !== key) throw Error("Changed reservation");
        if (result === undefined) return { id, reserved: true, failure: "interrupted" };
        const { value, ms, usage, failure } = reply.parse(result);
        if (
          !!failure === (value !== undefined) ||
          (!usage && (!failure || failure === "invalid")) ||
          (failure === "model" && usage)
        )
          throw Error("Unverified proposal");
        const output = failure ? undefined : plan.packets[i]!.validate(value);
        return { id, reserved: true, ms, usage, output, failure };
      });
      finish();
      return { rows, guard };
    }
    const state = read();
    const start = state.rows.findIndex((r) => !r.reserved);
    if (config.stage === "live" && start >= 0) {
      const stamp = await driver.catalog();
      const pin = () =>
        hash([
          stamp,
          driver.guard({ root, stage: "live", guard: config.guard, candidate: source }),
        ]);
      const frozen = pin();
      if (state.guard !== undefined && state.guard !== frozen) throw Error("Changed guard");
      if (expectedGuard !== undefined && expectedGuard !== frozen)
        throw Error("Different guard or model");
      if (!state.guard) put("guard", frozen);
      await driver.drive(config.guard, async (run, guard, stop, actual) => {
        checkModel(stamp, actual);
        if (!guard) throw Error("Missing guard");
        for (let i = start; i < Math.min(plan.packets.length, start + config.limit); i++) {
          const { system, input, schema, validate } = plan.packets[i]!;
          const signal = AbortSignal.any([stop, AbortSignal.timeout(100_000)]);
          signal.throwIfAborted();
          unchanged();
          if (pin() !== frozen || (await guard(signal)) !== 0 || pin() !== frozen)
            throw Error("Guard stopped");
          signal.throwIfAborted();
          unchanged();
          put(i + ".start", roster[i]!.key);
          const begin = performance.now();
          let usage: z.infer<typeof measurement> | undefined;
          let value: unknown;
          let failure: z.infer<typeof reply>["failure"];
          try {
            const response = await run(system, input, signal, schema);
            usage = measurement.parse(response);
            signal.throwIfAborted();
            const parsed = JSON.parse(response.text) as unknown;
            validate(parsed);
            value = parsed;
          } catch {
            failure = signal.aborted ? "aborted" : usage ? "invalid" : "model";
          }
          put(i + ".result", { ms: Math.round(performance.now() - begin), usage, value, failure });
          if (failure && failure !== "invalid") throw Error("Single shot failed");
        }
      });
    }
    unchanged();
    const { rows, guard } = read();
    return { signature, guard, source, rows };
  });
}

export function spend(rows: Reading<unknown>[]) {
  const started = rows.filter((r) => r.reserved);
  const meter = started.flatMap((r) => (r.usage ? [r.usage] : []));
  return {
    assigned: rows.length,
    started: started.length,
    failures: started.filter((r) => r.failure).length,
    unmetered: started.length - meter.length,
    ms: started.reduce((n, r) => n + (r.ms ?? 0), 0),
    input: meter.reduce((n, r) => n + r.inputTokens + r.cachedTokens, 0),
    cached: meter.reduce((n, r) => n + r.cachedTokens, 0),
    output: meter.reduce((n, r) => n + r.outputTokens, 0),
  };
}
