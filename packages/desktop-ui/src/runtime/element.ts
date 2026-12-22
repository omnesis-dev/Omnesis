// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { nodes, type NodeKind, type Nodes } from "../protocol/nodes.js";
import type { FieldType, ShapeOf, ValueOf } from "../protocol/schema.js";

type EventHandler<T extends FieldType | null> = T extends FieldType
  ? (value: ValueOf<T>) => void
  : () => void;

type HandlersOf<K extends NodeKind> = {
  readonly [E in keyof Nodes[K]["events"] & string as `on${Capitalize<E>}`]?:
    EventHandler<Extract<Nodes[K]["events"][E], FieldType | null>> | undefined;
};
type NamedSlot<K extends NodeKind> = Exclude<Nodes[K]["slots"][number], "children">;
type SlotsOf<K extends NodeKind> = { readonly [S in NamedSlot<K>]?: Children };

/** Falsy children are left out, so a condition can be written inline. */
export type Children = Child | readonly Children[];
export type Child = UiNode | false | null | undefined | "";

interface Identity {
  /** Tells siblings apart when their order or number changes. Defaults to the name. */
  readonly key?: string | number;
  /** Stable name for tests and assistive technology, unique in the window. */
  readonly name?: string;
}

export type NodeOptions<K extends NodeKind> = Identity &
  ShapeOf<Nodes[K]["props"]> &
  HandlersOf<K> &
  SlotsOf<K>;

/** One immutable node of a rendered tree. Returning the same object again skips its comparison. */
export interface UiNode {
  readonly kind: NodeKind;
  readonly key: string | undefined;
  readonly name: string | undefined;
  readonly props: { readonly [name: string]: unknown };
  readonly handlers: { readonly [event: string]: (value?: unknown) => void };
  readonly slots: { readonly [slot: string]: readonly UiNode[] };
}

type Builder<K extends NodeKind> = (options: NodeOptions<K>, ...children: Children[]) => UiNode;
export type Ui = { readonly [K in NodeKind]: Builder<K> };

function flatten(children: Children, into: UiNode[]): UiNode[] {
  if (Array.isArray(children)) {
    for (const child of children as readonly Children[]) flatten(child, into);
  } else if (children) {
    into.push(children as UiNode);
  }
  return into;
}

function build(kind: NodeKind, options: object, children: readonly Children[]): UiNode {
  const definition = nodes[kind];
  const input = options as Record<string, unknown>;
  const props: Record<string, unknown> = {};
  for (const name of Object.keys(definition.props)) {
    if (input[name] !== undefined) props[name] = input[name];
  }
  const handlers: Record<string, (value?: unknown) => void> = {};
  for (const event of Object.keys(definition.events)) {
    const handler = input[`on${event[0]!.toUpperCase()}${event.slice(1)}`];
    if (typeof handler === "function") handlers[event] = handler as (value?: unknown) => void;
  }
  const slots: Record<string, readonly UiNode[]> = {};
  for (const slot of definition.slots as readonly string[]) {
    const content = slot === "children" ? children : (input[slot] as Children);
    const list = flatten(content, []);
    if (list.length > 0) slots[slot] = list;
  }
  const name = input.name as string | undefined;
  const key = input.key === undefined ? name : String(input.key);
  return { kind, key, name, props, handlers, slots };
}

/** One function for each node kind: `ui.row({ title: "Storage", onActivate })`. */
export const ui: Ui = Object.fromEntries(
  (Object.keys(nodes) as NodeKind[]).map((kind) => [
    kind,
    (options: object, ...children: Children[]) => build(kind, options, children),
  ]),
) as unknown as Ui;
