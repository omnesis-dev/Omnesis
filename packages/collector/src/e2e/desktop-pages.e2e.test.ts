// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Every page of the Linux and Windows applications against a real gateway.
 *
 * The interface checks each answer it reads, so an answer it does not expect ends in a sentence on
 * the page and nothing else. Its unit tests script those answers and cannot see that. Here the whole
 * interface runs over a gateway holding the default universe, and opens each place, each tab and
 * the first items of every list, two pages deep. Any answer it could not read, and any page that
 * never finishes loading, fails.
 */
import "./synth-env.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  openTestApp,
  places,
  type Place,
  recordUnexplained,
  type ShownNode,
} from "@omnesis/desktop-ui/testing";
import { SyntheticE2EHarness } from "./synth-harness.js";

/** Items opened from one list: the others are drawn by the same code. */
const PER_LIST = 3;
const DEPTH = 3;
/** Other buttons act on the library or on this computer. */
const OPENING_BUTTONS = new Set(["access-level-create", "assistant-policies", "devices-connect"]);
const PAGE_MS = 15_000;

type Opened = Awaited<ReturnType<typeof openTestApp>>;

let harness: SyntheticE2EHarness;
let opened: Opened;
const problems: string[] = [];
let where = "";
let seq = 0;

const describeError = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message.slice(0, 600)}` : String(error);

beforeAll(async () => {
  harness = new SyntheticE2EHarness({ gatewayMode: "stable" });
  await harness.start();
  await harness.syncAllSources();
  recordUnexplained((error) => void problems.push(`${where}: ${describeError(error)}`));
  opened = await openTestApp({
    phase: "ready",
    mode: "home",
    encrypted: true,
    connection: {
      url: harness.gatewayUrl,
      token: harness.apiKey,
      certificatePEM: readFileSync(join(harness.getConfigDir(), "tls", "cert.pem"), "utf8"),
    },
  });
}, 240_000);

afterAll(async () => {
  recordUnexplained(() => {});
  await opened?.app.close();
  await harness?.destroy();
}, 30_000);

/** The node and everything in it, in the order it is read. */
const inside = (node: ShownNode): ShownNode[] => [
  node,
  ...[...node.slots.values()].flat().flatMap(inside),
];

async function loaded(): Promise<void> {
  const { ui } = opened;
  const deadline = Date.now() + PAGE_MS;
  let quiet = 0;
  while (quiet < 3) {
    // stability-ok: the pace of a loop that ends on the page being quiet, or on its deadline
    await delay(20);
    for (const error of ui.errors.splice(0)) problems.push(`${where}: ${describeError(error)}`);
    quiet = ui.all().some(({ kind }) => kind === "skeleton") ? 0 : quiet + 1;
    if (Date.now() > deadline) {
      problems.push(`${where}: still loading after ${PAGE_MS / 1000} s`);
      return;
    }
  }
}

/** One thing the owner does on a page. */
interface Step {
  readonly name: string;
  readonly event: "activate" | "select";
  readonly value?: string;
}

async function press({ name, event, value }: Step): Promise<void> {
  const node = opened.ui.all().find((shown) => shown.name === name);
  // A list may have changed since it was read.
  if (!node || node.props.disabled || !node.events.includes(event)) return;
  opened.ui.runtime.receive({ type: "event", seq: ++seq, node: node.id, name: event, value });
  await loaded();
}

/** What opens something from the page in front, a few of each list. */
function openings(): Step[] {
  const seen = new Map<ShownNode | undefined, number>();
  return inside(opened.ui.page).flatMap(({ kind, name, props, events, parent }): Step[] => {
    if (name === undefined || !events.includes("activate")) return [];
    if (props.disabled || props.destructive || props.external) return [];
    if (kind === "button" && !OPENING_BUTTONS.has(name)) return [];
    if (kind === "table") {
      const rows = (props.rows as { id: string }[]).slice(0, PER_LIST);
      return rows.map(({ id }) => ({ name, event: "activate", value: id }));
    }
    const count = (seen.get(parent) ?? 0) + 1;
    seen.set(parent, count);
    return count > PER_LIST ? [] : [{ name, event: "activate" }];
  });
}

const tabs = (): Step[] =>
  inside(opened.ui.page)
    .filter(({ kind }) => kind === "tabs")
    .flatMap(({ name, props }) =>
      (props.items as { id: string }[]).map(({ id }): Step => ({
        name: name!,
        event: "select",
        value: id,
      })),
    );

const pages = new Set<string>();

async function visit(place: Place, path: readonly Step[]): Promise<void> {
  const arrive = async (): Promise<void> => {
    where = place;
    opened.app.show(place);
    await loaded();
    for (const step of path) {
      where += ` > ${step.name}${step.value === undefined ? "" : ` ${step.value}`}`;
      await press(step);
    }
  };
  await arrive();
  pages.add(String(opened.ui.page.name ?? opened.ui.page.props.title));
  const last = path.at(-1);
  const deeper = path.filter(({ event }) => event === "activate").length + 1 < DEPTH;
  const next = [...(last?.event === "select" ? [] : tabs()), ...(deeper ? openings() : [])];
  for (const step of next) await visit(place, [...path, step]);
}

test.each(places)(
  "%s and what opens from it can read every answer of the library",
  async (place) => {
    problems.length = 0;
    await visit(place, []);
    expect(problems).toEqual([]);
  },
  300_000,
);

test("opened more than the places themselves", () => {
  console.log([...pages].join("\n"));
  expect(pages.size).toBeGreaterThan(places.length * 2);
});
