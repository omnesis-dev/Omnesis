// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { expect, it, vi } from "vitest";
import { replay, timeline, type Trial } from "./replay.js";
import { breakdown, markdown } from "./report.js";
import type { Snapshot } from "./gateway.js";
import type { Case, World } from "./types.js";

const start = "2027-01-02T00:00:00.000Z",
  end = "2027-01-03T00:00:00.000Z";
const entry: Case = {
  id: "quiet",
  request: "Is there a new message?",
  expected: [],
  tags: ["quiet"],
};
const world: World = {
  owner: { name: "Owner", emails: ["maya@example.org"] },
  start,
  end,
  events: [
    { at: end, doc: { externalId: "future" } },
    { at: "2027-01-01T00:00:00.000Z", doc: { externalId: "past" } },
  ],
  cases: [entry],
};
const trial: Trial = { sample: 1, url: "", world, cases: [entry], save: () => {}, variant: "base" };

function fake() {
  const actions: string[] = [];
  const state: Snapshot = { at: start, head: 0, indexed: [], watches: [] };
  const g = {
    start() {
      actions.push("start");
      return Promise.resolve();
    },
    arrive(at: string) {
      actions.push(at);
      return Promise.resolve(state);
    },
    tick(at: string) {
      actions.push("tick " + at);
      return Promise.resolve(state);
    },
    install: vi.fn((_request: string, _dsl?: unknown) => {
      actions.push("installed");
      state.watches.push({ id: "w", status: "active", note: null, pending: 0, firings: [] });
      return Promise.resolve({ status: 201, answer: { watch: { id: "w", dsl: { watch: {} } } } });
    }),
    diagnostics() {
      return Promise.resolve({ trace: [], state: {}, exchanges: [] });
    },
    close() {
      actions.push("close");
      return Promise.resolve();
    },
  };
  return { actions, state, g };
}

it("withholds future arrivals until after installation and settles an idle end", async () => {
  const { actions, g } = fake();
  const makeGateway = vi.fn(() => g);
  const { rows, definitions } = await replay(trial, makeGateway);
  expect(makeGateway).toHaveBeenCalledWith(world.events[1].at, trial.url, world.owner, true);
  expect(actions).toEqual([
    "start",
    world.events[1].at,
    "tick " + start,
    "installed",
    "tick " + start,
    end,
    "tick " + end,
    "close",
  ]);
  expect(rows[0].pass).toBe(true);
  const { g: second } = fake();
  await replay({ ...trial, frozen: definitions }, () => second);
  expect(second.install).toHaveBeenCalledWith(entry.request, definitions.quiet);
  const text = markdown(rows, breakdown(rows, []), new Map([["1-base/quiet", false]]));
  expect(text).toContain("fixed");
});

it("counts a refused silent request as a failure, and never installs invented fallback DSL", async () => {
  const { g } = fake();
  const { rows } = await replay(trial, () => ({
    ...g,
    install: () => Promise.resolve({ status: 422, answer: { reasons: ["unsupported"] } }),
  }));
  expect(rows[0]).toMatchObject({ pass: false, compiled: false, faults: ["refused"] });
  expect((await replay({ ...trial, frozen: {} }, () => g)).rows[0].pass).toBe(false);
  expect(g.install).not.toHaveBeenCalled();
});

it("rejects history leakage and tears down a failed replay", async () => {
  expect(() => timeline({ ...world, variants: { other: [world.events[0]] } }, "other")).toThrow(
    /history/,
  );
  const { g, actions } = fake();
  g.install.mockRejectedValueOnce(new Error("broken transport"));
  await expect(replay(trial, () => g)).rejects.toThrow(/broken transport/);
  expect(actions.at(-1)).toBe("close");
});

it("treats a parked judge as a fault even if the watch produces no alarms", async () => {
  const { g, state } = fake();
  const { rows } = await replay(trial, () => ({
    ...g,
    tick: (at) => {
      if (at === end) state.watches[0].pending = 1;
      return Promise.resolve(state);
    },
  }));
  expect(rows[0]).toMatchObject({ pass: false, faults: ["parked judge"] });
});

it("accepts retirement only for a requested one-shot with a matching firing", async () => {
  for (const once of [true, false]) {
    const { g, state } = fake();
    const { rows } = await replay(
      { ...trial, cases: [{ ...entry, once, expected: [{ at: end }] }] },
      () => ({
        ...g,
        tick(at) {
          if (at === end) {
            state.watches[0].status = "retired";
            state.watches[0].firings.push({
              observedAt: end,
              firedAt: end,
              externalIds: [],
              payload: {},
            });
          }
          return Promise.resolve(state);
        },
      }),
    );
    expect(rows[0].pass).toBe(once);
  }
});

it("bounds long idle advances and keeps a deadline arrival first at its instant", async () => {
  const { g, actions } = fake();
  const end = "2027-01-06T00:00:00.000Z";
  await replay(
    {
      ...trial,
      world: {
        ...world,
        end,
        events: [{ at: "2027-01-05T00:00:00.000Z", doc: { externalId: "cancel" } }],
      },
    },
    () => g,
  );
  expect(actions.slice(-6)).toEqual([
    "tick " + start,
    "tick 2027-01-03T00:00:00.000Z",
    "tick 2027-01-04T00:00:00.000Z",
    "2027-01-05T00:00:00.000Z",
    "tick " + end,
    "close",
  ]);
});

it("retains portable bindings from judge-only input for the next gateway", async () => {
  const quiet = {
    watch: {},
    watchbenchPeople: { "00000000-0000-4000-8000-000000000001": "reader@example.org" },
  };
  const { definitions } = await replay({ ...trial, frozen: { quiet } }, () => fake().g);
  expect(definitions.quiet).toEqual(quiet);
});
