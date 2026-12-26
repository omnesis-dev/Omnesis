// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { journeys } from "./journeys/index.js";
import { unplayed } from "./unplayed.js";

type Where = Readonly<Record<string, string>>;
interface Mapped {
  readonly where?: Where;
  readonly journeys?: Readonly<Record<string, Mapped>>;
}

const read = (path: string): string =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

/** Every journey of the map by its id, with what a nested one takes over from the one around it. */
const map = new Map<string, readonly Where[]>();
const add = (id: string, { where = {}, journeys: inner = {} }: Mapped, around: Where[]): void => {
  const all = [where, ...around];
  map.set(id, all);
  for (const [name, one] of Object.entries(inner)) add(`${id}/${name}`, one, all);
};
for (const name of readdirSync(new URL("../../../surfaces/journeys/", import.meta.url)))
  add(name.replace(/\.json$/u, ""), JSON.parse(read(`surfaces/journeys/${name}`)) as Mapped, []);

/** Whether the Linux or the Windows application has it. The narrower name decides, as in the map. */
const isHere = (wheres: readonly Where[]): boolean =>
  ["gtk", "winui"].some((application) => {
    for (const where of wheres)
      for (const name of [application, "linux-windows", "desktop", "all"])
        if (where[name] !== undefined) return !where[name].startsWith("no");
    return false;
  });
const here = [...map].filter(([, wheres]) => isHere(wheres)).map(([id]) => id);
const played = new Set(journeys.flatMap(({ areas }) => areas));

describe("the journeys", () => {
  it("have their own names", () => {
    expect(new Set(journeys.map(({ id }) => id)).size).toBe(journeys.length);
  });

  it("name journeys of the map that these applications have", () => {
    expect([...played].filter((id) => !here.includes(id))).toEqual([]);
  });

  it("play every journey these applications have, or say why not", () => {
    expect(here.filter((id) => !played.has(id) && !(id in unplayed))).toEqual([]);
  });

  it("give a reason only for what these applications have and nothing plays", () => {
    expect(Object.keys(unplayed).filter((id) => played.has(id) || !here.includes(id))).toEqual([]);
    for (const reason of Object.values(unplayed)) expect(reason.length).toBeGreaterThan(40);
  });
});

describe("the workflows", () => {
  /** Every journey that a job of this workflow asks for. */
  const asked = (workflow: string): Set<string> => {
    const { jobs } = parse(read(`.github/workflows/${workflow}`)) as {
      jobs: Record<string, { steps?: { run?: string }[] }>;
    };
    const words = Object.values(jobs)
      .flatMap(({ steps = [] }) =>
        steps.flatMap(({ run = "" }) => run.replace(/\\\n/gu, " ").split("\n")),
      )
      .filter((line) => /journeys\/local(?:\.sh|-windows\.ts)/u.test(line))
      .flatMap((line) => line.split(/\s+/u));
    const starts = new Set(words.filter((_, at) => words[at - 1] === "--starts"));
    return new Set(
      journeys
        .filter(({ id, starts: from }) => starts.has(from) || words.includes(id))
        .map(({ id }) => id),
    );
  };
  const left = (workflow: string): string[] => {
    const all = asked(workflow);
    return journeys.map(({ id }) => id).filter((id) => !all.has(id));
  };

  it("play every journey on Linux", () => {
    expect(left("linux-desktop.yml")).toEqual([]);
  });

  it("play every journey on Windows but the one whose second computer needs Linux", () => {
    expect(left("windows-desktop.yml")).toEqual(["role-keep"]);
  });
});
