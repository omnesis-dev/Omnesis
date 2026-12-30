// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { nodes, type NodeDefinition, type NodeKind } from "../src/protocol/nodes.js";
import { ui, type UiNode } from "../src/runtime/element.js";
import type { ShownNode } from "../src/testing/harness.js";

export interface SceneNode {
  readonly kind: string;
  readonly name?: string | undefined;
  readonly props: Readonly<Record<string, unknown>>;
  readonly events: readonly string[];
  readonly slots: Readonly<Record<string, readonly SceneNode[]>>;
}

const sceneNode: z.ZodType<SceneNode> = z.lazy(() =>
  z.object({
    kind: z.string(),
    name: z.string().optional(),
    props: z.record(z.string(), z.unknown()),
    events: z.array(z.string()),
    slots: z.record(z.string(), z.array(sceneNode)),
  }),
);
const scene = z.object({
  id: z.string(),
  /** The test that drew it, and how often that test had come to rest before. */
  file: z.string(),
  test: z.string(),
  step: z.number(),
  window: sceneNode,
  assets: z.record(z.string(), z.object({ mime: z.string(), data: z.string() })),
});
/** One window a test drew, with everything needed to draw it again. */
export type Scene = z.infer<typeof scene>;

/** A copy of what the application shows now. */
export function copyOf(node: ShownNode): SceneNode {
  return {
    kind: node.kind,
    ...(node.name !== undefined && { name: node.name }),
    props: structuredClone(node.props),
    events: [...node.events],
    slots: Object.fromEntries(
      [...node.slots].flatMap(([slot, children]) =>
        children.length > 0 ? [[slot, children.map(copyOf)]] : [],
      ),
    ),
  };
}

/** What a run makes up or reads from the clock: random identifiers and times of day. */
const PASSING = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|\b\d{2}:\d{2}\b/gu;

/** The same window has the same identifier in every run. */
export const sceneId = (window: SceneNode): string =>
  createHash("sha256")
    .update(JSON.stringify(window).replace(PASSING, ""))
    .digest("hex")
    .slice(0, 12);

/** Everything a run of the tests recorded, each window once, in the order of the tests. */
export function readScenes(folder: string): Scene[] {
  const found = new Map<string, Scene>();
  for (const file of readdirSync(folder)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()) {
    for (const line of readFileSync(join(folder, file), "utf8").split("\n")) {
      if (line === "") continue;
      const read = scene.parse(JSON.parse(line));
      if (!found.has(read.id)) found.set(read.id, read);
    }
  }
  return [...found.values()].sort((a, b) => (a.file === b.file ? 0 : a.file < b.file ? -1 : 1));
}

/**
 * Which part of a run draws a scene, from 1 to `parts`. Each part records the tests itself, and two
 * recordings can differ by a few windows, so the part follows from the test and not from the position.
 */
export const partOf = ({ file, test }: Pick<Scene, "file" | "test">, parts: number): number =>
  (createHash("sha256").update(`${file}\n${test}`).digest().readUInt32BE() % parts) + 1;

/** The window again, with controls that listen for the same things and do nothing. */
export function elementOf(node: SceneNode, key = ""): UiNode {
  const kind = node.kind as NodeKind;
  const definition: NodeDefinition = nodes[kind];
  const slots = Object.fromEntries(
    Object.entries(node.slots).map(([slot, children]) => [
      slot,
      children.map((child, index) => elementOf(child, `${key}${slot}${index}`)),
    ]),
  );
  const { children = [], ...named } = slots;
  const handlers = Object.fromEntries(
    node.events
      .filter((event) => event in definition.events)
      .map((event) => [`on${event[0]!.toUpperCase()}${event.slice(1)}`, () => undefined]),
  );
  const build = ui[kind] as (options: object, ...content: UiNode[]) => UiNode;
  return build({ ...node.props, ...handlers, ...named, key, name: node.name }, ...children);
}
