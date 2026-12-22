// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { nodes, type NodeDefinition } from "../protocol/nodes.js";
import { schemaFor } from "../protocol/validate.js";
import type { JsonObject, PatchOperation } from "../protocol/messages.js";
import type { UiNode } from "./element.js";

interface MountedNode {
  readonly id: number;
  source: UiNode;
  /** The properties as the application has them, including edits the owner made there. */
  props: { [name: string]: unknown };
  readonly slots: Map<string, MountedNode[]>;
}

export function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || !left || !right) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameValue(item, right[index]))
    );
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!sameValue(a[name], b[name])) return false;
  }
  return true;
}

const definitionOf = (node: UiNode): NodeDefinition => nodes[node.kind];

/** Siblings match by key, or by kind and order among the siblings without one. */
function identities(children: readonly UiNode[]): string[] {
  const counts = new Map<string, number>();
  return children.map((child) => {
    const base = child.key === undefined ? `${child.kind}#` : `${child.kind}:${child.key}`;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    if (child.key !== undefined && seen > 0) {
      throw new Error(`Two sibling ${child.kind} nodes share the key "${child.key}".`);
    }
    return child.key === undefined ? `${base}${seen}` : base;
  });
}

/** Holds the tree the application shows and turns the next one into the operations between them. */
export class Tree {
  #root: MountedNode | undefined;
  #nextId = 1;
  readonly #byId = new Map<number, MountedNode>();
  /** A comparison ended halfway, so this no longer says what the application shows. */
  #broken = false;

  render(next: UiNode): PatchOperation[] {
    const operations: PatchOperation[] = [];
    try {
      this.#compare(next, operations);
      this.#broken = false;
    } catch (error) {
      this.#broken = true;
      throw error;
    }
    return operations;
  }

  /** The strings among the properties shown, such as the names of the images drawn. */
  strings(): Set<string> {
    const found = new Set<string>();
    const visit = (value: unknown): void => {
      if (typeof value === "string") found.add(value);
      else if (typeof value === "object" && value) Object.values(value).forEach(visit);
    };
    for (const { props } of this.#byId.values()) visit(props);
    return found;
  }

  #compare(next: UiNode, operations: PatchOperation[]): void {
    if (this.#broken) {
      // The application still has the root it was last sent, with everything in it.
      if (this.#root) operations.push({ op: "remove", node: this.#root.id });
      this.#byId.clear();
      this.#root = this.#create(next, 0, "children", 0, operations);
    } else if (this.#root && identities([this.#root.source])[0] === identities([next])[0]) {
      this.#update(this.#root, next, operations);
    } else {
      if (this.#root) this.#remove(this.#root, operations);
      this.#root = this.#create(next, 0, "children", 0, operations);
    }
  }

  /** Records an edit made in the application and calls the handler for it. */
  dispatch(id: number, event: string, value: unknown): boolean {
    const mounted = this.#byId.get(id);
    if (!mounted) return false;
    const { edits, events } = definitionOf(mounted.source);
    const type = events[event];
    if (type === undefined) throw new Error(`${mounted.source.kind} has no event "${event}".`);
    const checked = type ? schemaFor(type).parse(value) : undefined;
    if (edits?.event === event) mounted.props[edits.property] = checked;
    const handler = mounted.source.handlers[event];
    if (!handler) return false;
    handler(checked);
    return true;
  }

  #create(
    source: UiNode,
    parent: number,
    slot: string,
    index: number,
    operations: PatchOperation[],
  ): MountedNode {
    const mounted: MountedNode = {
      id: this.#nextId++,
      source,
      props: { ...source.props },
      slots: new Map(),
    };
    this.#byId.set(mounted.id, mounted);
    operations.push({
      op: "create",
      node: mounted.id,
      kind: source.kind,
      ...(source.name === undefined ? {} : { name: source.name }),
      props: source.props,
      events: Object.keys(source.handlers),
      parent,
      slot,
      index,
    });
    for (const [name, children] of Object.entries(source.slots)) {
      identities(children);
      mounted.slots.set(
        name,
        children.map((child, at) => this.#create(child, mounted.id, name, at, operations)),
      );
    }
    return mounted;
  }

  #update(mounted: MountedNode, next: UiNode, operations: PatchOperation[]): void {
    const previous = mounted.source;
    const definition = definitionOf(next);
    const changed: Record<string, unknown> = {};
    const names = previous === next ? [] : Object.keys(definition.props);
    // An unchanged node can still differ from the application in the one property edited there.
    if (previous === next && definition.edits) names.push(definition.edits.property);
    for (const name of names) {
      if (!sameValue(mounted.props[name], next.props[name])) {
        changed[name] = next.props[name] ?? null;
        mounted.props[name] = next.props[name];
      }
    }
    const events = Object.keys(next.handlers);
    const eventsChanged = previous !== next && !sameValue(Object.keys(previous.handlers), events);
    const renamed = previous.name !== next.name;
    if (Object.keys(changed).length > 0 || eventsChanged || renamed) {
      operations.push({
        op: "update",
        node: mounted.id,
        ...(renamed ? { name: next.name ?? null } : {}),
        ...(Object.keys(changed).length > 0 ? { props: changed as JsonObject } : {}),
        ...(eventsChanged ? { events } : {}),
      });
    }
    mounted.source = next;
    for (const slot of definition.slots) {
      const children = next.slots[slot] ?? [];
      const current = mounted.slots.get(slot) ?? [];
      if (children.length === 0 && current.length === 0) continue;
      mounted.slots.set(slot, this.#updateSlot(mounted.id, slot, current, children, operations));
    }
  }

  #updateSlot(
    parent: number,
    slot: string,
    current: readonly MountedNode[],
    next: readonly UiNode[],
    operations: PatchOperation[],
  ): MountedNode[] {
    const wanted = identities(next);
    const wantedSet = new Set(wanted);
    const currentIds = identities(current.map((child) => child.source));
    const working: { identity: string; mounted: MountedNode }[] = [];
    current.forEach((mounted, index) => {
      const identity = currentIds[index]!;
      if (wantedSet.has(identity)) working.push({ identity, mounted });
      else this.#remove(mounted, operations);
    });
    next.forEach((source, index) => {
      const identity = wanted[index]!;
      if (working[index]?.identity !== identity) {
        const found = working.findIndex((entry, at) => at > index && entry.identity === identity);
        if (found < 0) {
          const mounted = this.#create(source, parent, slot, index, operations);
          working.splice(index, 0, { identity, mounted });
          return;
        }
        const [entry] = working.splice(found, 1);
        working.splice(index, 0, entry!);
        operations.push({ op: "move", node: entry!.mounted.id, index });
      }
      this.#update(working[index]!.mounted, source, operations);
    });
    return working.map((entry) => entry.mounted);
  }

  #remove(mounted: MountedNode, operations: PatchOperation[]): void {
    operations.push({ op: "remove", node: mounted.id });
    this.#forget(mounted);
  }

  #forget(mounted: MountedNode): void {
    this.#byId.delete(mounted.id);
    for (const children of mounted.slots.values()) {
      for (const child of children) this.#forget(child);
    }
  }
}
