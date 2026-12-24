// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { nodes, type NodeDefinition } from "../protocol/nodes.js";
import { UiRuntime } from "../runtime/runtime.js";
import { Gallery } from "./gallery.js";
import type { UiNode } from "../runtime/element.js";

function named(node: UiNode, name: string): UiNode | undefined {
  if (node.name === name) return node;
  for (const child of Object.values(node.slots).flat()) {
    const found = named(child, name);
    if (found) return found;
  }
  return undefined;
}

it("shows every kind of node with all it can carry", () => {
  const seen = new Map<string, Set<string>>();
  const visit = (node: UiNode): void => {
    const used = seen.get(node.kind) ?? new Set();
    seen.set(node.kind, used);
    for (const name of Object.keys(node.props)) used.add(`property ${name}`);
    for (const name of Object.keys(node.handlers)) used.add(`event ${name}`);
    for (const [name, children] of Object.entries(node.slots)) {
      used.add(`slot ${name}`);
      children.forEach(visit);
    }
  };
  const gallery: Gallery = new Gallery(
    new UiRuntime({
      channel: { send: () => {} },
      render: () => gallery.render(),
      onError: (error) => {
        throw error;
      },
      schedule: () => {},
    }),
  );
  const places = [
    "controls",
    "content",
    "status",
    "data",
    "conversation",
    "pushed",
    "dialog",
    "alert",
    "setup",
  ] as const;
  for (const place of places) {
    gallery.open(place);
    visit(gallery.render());
  }
  // This card only comes once something went wrong.
  gallery.open("status");
  named(gallery.render(), "gallery-fail")?.handlers.activate?.(null);
  visit(gallery.render());
  const missing = Object.entries<NodeDefinition>(nodes).flatMap(([kind, definition]) => {
    const used = seen.get(kind);
    if (!used) return [kind];
    return [
      ...Object.keys(definition.props).map((name) => `property ${name}`),
      ...Object.keys(definition.events).map((name) => `event ${name}`),
      ...definition.slots.map((name) => `slot ${name}`),
    ]
      .filter((entry) => !used.has(entry))
      .map((entry) => `${kind}: ${entry}`);
  });
  expect(missing).toEqual([]);
});
