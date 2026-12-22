// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { nodes, type NodeDefinition } from "../protocol/nodes.js";
import type { UiNode } from "../runtime/element.js";
import { UiRuntime } from "../runtime/runtime.js";
import { Gallery } from "./gallery.js";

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
