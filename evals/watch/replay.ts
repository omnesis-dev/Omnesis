// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { createLogger } from "@omnesis/core";
import { gateway, type Snapshot } from "./gateway.js";
import { score, type Result } from "./score.js";
import type { Arrival, Case, World } from "./types.js";

const definition = z.object({
  watch: z.object({ nodes: z.array(z.object({ type: z.string() })) }),
});
const log = createLogger("watchbench");
export type Frozen = Record<string, unknown>;
export interface Trial {
  world: World;
  cases: Case[];
  variant: string;
  sample: number;
  url: string;
  compilerTools?: boolean;
  frozen?: Frozen;
  save: (name: string, data: unknown) => void;
}

export function timeline(world: World, variant: string) {
  const events = variant === "base" ? world.events : world.variants?.[variant];
  if (!events?.length) throw new Error("Missing timeline " + variant);
  const start = Date.parse(world.start),
    end = Date.parse(world.end);
  if (!(end > start)) throw new Error("Invalid observation window");
  const batches = new Map<number, Arrival[]>();
  for (const e of events) {
    const ms = Date.parse(e.at);
    if (!Number.isFinite(ms) || ms > end) throw new Error("Invalid arrival " + e.at);
    const batch = batches.get(ms) ?? [];
    batch.push(e);
    batches.set(ms, batch);
  }
  const sorted = [...batches.entries()].sort(([a], [b]) => a - b);
  const history = sorted.filter(([at]) => at < start);
  if (
    variant !== "base" &&
    JSON.stringify(history) !== JSON.stringify(timeline(world, "base").history)
  )
    throw new Error("Variants must share the installation history");
  return { history, future: sorted.filter(([at]) => at >= start), days: (end - start) / 86400000 };
}

export async function replay(
  { world, cases, variant, sample, url, compilerTools = true, frozen, save }: Trial,
  makeGateway = gateway,
): Promise<{ rows: Result[]; definitions: Frozen }> {
  const { history, future, days } = timeline(world, variant);
  const iso = (ms: number) => new Date(ms).toISOString();
  if (variant !== "base" && frozen && cases.every((c) => !Object.hasOwn(frozen, c.id))) {
    const rows = cases.map((c) => {
      const expected = c.variants?.[variant];
      if (!expected) throw new Error("Missing variant expectations");
      const outcome = score(expected, [], ["missing frozen definition"]);
      save(c.id, { request: c.request, expected, outcome });
      return {
        ...outcome,
        id: c.id,
        family: c.family,
        paths: 1 + Object.keys(c.variants ?? {}).length,
        tags: c.tags,
        frontier: !!c.frontier,
        compiled: false,
        installed: false,
        variant,
        sample,
        days,
      };
    });
    return { rows, definitions: {} };
  }
  const g = makeGateway(
    iso(history[0]?.[0] ?? Date.parse(world.start)),
    url,
    world.owner,
    compilerTools,
  );
  const definitions: Frozen = {};
  const ids = new Map<string, string>();
  const problems = new Map<string, Set<string>>();
  const steps: { at: string; head: number }[] = [];
  const inspect = (s: Snapshot) => {
    steps.push({ at: s.at, head: s.head });
    for (const [id, key] of ids) {
      const w = s.watches.find((w) => w.id === key);
      if (!w) throw new Error("Installed watch disappeared: " + id);
      const faults = problems.get(id)!;
      const finished =
        w.status === "retired" && cases.find((c) => c.id === id)?.once && w.firings.length === 1;
      if (w.status !== "active" && !finished) faults.add(w.status + " " + (w.note ?? ""));
      if (w.pending > 0) faults.add("parked judge");
    }
  };
  try {
    await g.start();
    for (const [ms, batch] of history) inspect(await g.arrive(iso(ms), batch));
    inspect(await g.tick(world.start));
    for (const c of cases) {
      const faults = new Set<string>();
      problems.set(c.id, faults);
      if (frozen && !Object.hasOwn(frozen, c.id)) {
        faults.add("missing frozen definition");
        continue;
      }
      const { answer, status } = await g.install(c.request, frozen?.[c.id]);
      save(c.id + "-install", { status, answer });
      if (status === 201 && answer.watch) {
        ids.set(c.id, answer.watch.id);
        definitions[c.id] = frozen?.[c.id] ?? answer.watch.dsl;
      } else faults.add(status === 422 ? "refused" : "installation HTTP " + status);
      log.info(`Sample ${sample} ${variant} ${c.id} HTTP ${status}`);
      save("definitions", definitions);
    }
    inspect(await g.tick(world.start));
    // Several months of timer judgments inside a single HTTP request can
    // exceed the transport timeout. Intermediate ticks never consume an
    // arrival instant, preserving cancellation at the exact boundary.
    let cursor = Date.parse(world.start);
    const advance = async (target: number) => {
      const day = 86400000;
      while (ids.size && target - cursor > day) {
        cursor += day;
        inspect(await g.tick(iso(cursor)));
      }
      cursor = target;
    };
    if (ids.size)
      for (const [ms, batch] of future) {
        await advance(ms);
        const state = await g.arrive(iso(ms), batch);
        inspect(state);
        log.info(
          `${state.at} journal ${state.head}, ${state.watches.reduce((n, w) => n + w.firings.length, 0)} firings`,
        );
      }
    await advance(Date.parse(world.end));
    const final = await g.tick(world.end);
    inspect(final);
    save("steps", steps);
    const rows: Result[] = [];
    for (const c of cases) {
      const w = final.watches.find((w) => w.id === ids.get(c.id));
      const expected = variant === "base" ? c.expected : c.variants?.[variant];
      if (!expected) throw new Error("Missing variant expectations");
      const outcome = score(expected, w?.firings ?? [], [...problems.get(c.id)!]);
      save(c.id, {
        request: c.request,
        expected,
        watch: w,
        outcome,
        diagnostics: w ? await g.diagnostics(w.id) : undefined,
      });
      const parsed = definition.safeParse(definitions[c.id]);
      rows.push({
        nodeTypes: parsed.success ? parsed.data.watch.nodes.map((n) => n.type) : [],
        ...outcome,
        id: c.id,
        family: c.family,
        paths: 1 + Object.keys(c.variants ?? {}).length,
        tags: c.tags,
        frontier: !!c.frontier,
        compiled: !!w,
        installed: !!w,
        variant,
        sample,
        days,
      });
    }
    return { rows, definitions };
  } finally {
    await g.close();
  }
}
