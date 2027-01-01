// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

type Request = { id: string; parts: readonly (readonly string[])[] };
type Scene = {
  rows: ReadonlyMap<string, "today" | "week">;
  visible: ReadonlySet<string>;
  protected: readonly string[];
  requests: readonly Request[];
};

const present = (keys: ReadonlySet<string>, part: readonly string[]) =>
  part.length > 0 && part.every((key) => keys.has(key));

/** An answer-bearing question needs every known slot. A slot may itself
 * need several different facts. Unknowns give no free credit. */
function value(requests: readonly Request[], keys: ReadonlySet<string>) {
  const complete: string[] = [];
  let parts = 0;
  for (const request of requests) {
    const needed = request.parts.filter((p) => p.length);
    const hits = needed.filter((p) => present(keys, p)).length;
    parts += hits;
    if (hits && hits === needed.length) complete.push(request.id);
  }
  return { complete, parts };
}

/** One shared choice for all requests that had the same blank opening.
 * This is a ceiling computed with the answer key after the replay. */
export function exchanges(
  { rows, visible, protected: priority, requests }: Scene,
  limit = 3,
  admits?: (keys: ReadonlySet<string>) => boolean,
) {
  const original = value(requests, visible);
  const size = (keys: ReadonlySet<string>, horizon: "today" | "week") =>
    [...keys].filter((id) => rows.get(id) === horizon).length;
  if (
    [...visible].some((id) => !rows.has(id)) ||
    size(visible, "today") > limit ||
    size(visible, "week") > limit
  )
    throw Error("Blank opening does not fit the inventory");
  const parts = requests.flatMap((r) => r.parts);
  const retained = parts.filter((p) => present(visible, p)).flat();
  const chosen = new Set([...priority.filter((key) => visible.has(key)), ...retained]);
  // With no byte test a non-answer row cannot help. With a real renderer
  // that row might remove a longer directory entry, so try it too.
  const relevant = new Set(parts.flat());
  const extra = [...rows].filter(([id]) => !chosen.has(id) && (admits || relevant.has(id)));
  let best = original;
  let selection = [...visible];
  let edits = 0;
  let inspected = 0;
  function visit(start: number, today: number, week: number) {
    const candidate = value(requests, chosen);
    const changed =
      visible.size + chosen.size - 2 * [...chosen].filter((id) => visible.has(id)).length;
    if (
      candidate.complete.length > best.complete.length ||
      (candidate.complete.length === best.complete.length &&
        (candidate.parts > best.parts || (candidate.parts === best.parts && changed < edits)))
    ) {
      inspected++;
      if (!admits || admits(chosen)) {
        best = candidate;
        edits = changed;
        selection = [...chosen];
      }
    }
    for (let i = start; i < extra.length; i++) {
      const [id, horizon] = extra[i]!;
      const day = horizon === "today";
      if ((day ? today : week) >= limit) continue;
      chosen.add(id);
      visit(i + 1, today + Number(day), week + Number(!day));
      chosen.delete(id);
    }
  }
  visit(0, size(chosen, "today"), size(chosen, "week"));
  const blocked = requests.flatMap((r) => {
    const demand = new Set([...chosen, ...r.parts.flat()]);
    const today = Math.max(0, size(demand, "today") - limit);
    const week = Math.max(0, size(demand, "week") - limit);
    return today || week ? [{ id: r.id, today, week }] : [];
  });
  return { original, best, selection, inspected, blocked };
}
