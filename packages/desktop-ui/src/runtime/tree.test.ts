// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { ui, type UiNode } from "./element.js";
import { Tree } from "./tree.js";
import type { PatchOperation } from "../protocol/messages.js";

interface Shown {
  kind: string;
  props: Record<string, unknown>;
  slots: Record<string, Shown[]>;
}

/** Applies patches the way an application does, so a test can compare the outcome. */
class Applied {
  readonly #nodes = new Map<number, Shown>();
  readonly #places = new Map<number, Shown[]>();
  readonly #root: Shown = { kind: "root", props: {}, slots: {} };

  constructor() {
    this.#nodes.set(0, this.#root);
  }

  apply(operations: readonly PatchOperation[]): void {
    for (const operation of operations) {
      if (operation.op === "create") {
        const node: Shown = { kind: operation.kind, props: { ...operation.props }, slots: {} };
        const siblings = (this.#nodes.get(operation.parent)!.slots[operation.slot] ??= []);
        expect(operation.index).toBeLessThanOrEqual(siblings.length);
        siblings.splice(operation.index, 0, node);
        this.#nodes.set(operation.node, node);
        this.#places.set(operation.node, siblings);
        continue;
      }
      const node = this.#nodes.get(operation.node)!;
      const siblings = this.#places.get(operation.node)!;
      if (operation.op === "update") {
        for (const [name, value] of Object.entries(operation.props ?? {})) {
          if (value === null) delete node.props[name];
          else node.props[name] = value;
        }
        continue;
      }
      siblings.splice(siblings.indexOf(node), 1);
      if (operation.op === "move") siblings.splice(operation.index, 0, node);
    }
  }

  get titles(): unknown[] {
    return (this.#root.slots.children![0]!.slots.children ?? []).map((node) => node.props.title);
  }
}

const rows = (...titles: string[]): UiNode =>
  ui.group(
    {},
    titles.map((title) => ui.row({ key: title, title })),
  );

describe("Tree", () => {
  it("sends only what changed", () => {
    const tree = new Tree();
    tree.render(ui.group({ title: "A" }, ui.row({ title: "One", value: "1", busy: true })));
    expect(tree.render(ui.group({ title: "A" }, ui.row({ title: "One", value: "2" })))).toEqual([
      { op: "update", node: 2, props: { value: "2", busy: null } },
    ]);
    expect(tree.render(ui.group({ title: "A" }, ui.row({ title: "One", value: "2" })))).toEqual([]);
  });

  it("reports when a node starts or stops being interactive", () => {
    const tree = new Tree();
    tree.render(ui.row({ title: "One" }));
    expect(tree.render(ui.row({ title: "One", onActivate: () => {} }))).toEqual([
      { op: "update", node: 1, events: ["activate"] },
    ]);
  });

  it("keeps keyed children through every reordering", () => {
    const orders = [
      ["a", "b", "c", "d"],
      ["d", "a", "b", "c"],
      ["c", "x", "a"],
      [],
      ["a"],
      ["b", "a", "c", "e", "d"],
      ["e", "d", "c", "b", "a"],
      ["a", "c", "e"],
    ];
    const tree = new Tree();
    const applied = new Applied();
    for (const order of orders) {
      applied.apply(tree.render(rows(...order)));
      expect(applied.titles).toEqual(order);
    }
  });

  it("moves a child instead of creating it again", () => {
    const tree = new Tree();
    tree.render(rows("a", "b", "c"));
    expect(tree.render(rows("c", "a", "b"))).toEqual([{ op: "move", node: 4, index: 0 }]);
  });

  it("renames a node that stays", () => {
    const tree = new Tree();
    tree.render(ui.page({ key: "setup", name: "first", title: "Setup" }));
    expect(tree.render(ui.page({ key: "setup", name: "second", title: "Setup" }))).toEqual([
      { op: "update", node: 1, name: "second" },
    ]);
    expect(tree.render(ui.page({ key: "setup", title: "Setup" }))).toEqual([
      { op: "update", node: 1, name: null },
    ]);
  });

  it("replaces a child whose kind changed", () => {
    const tree = new Tree();
    tree.render(ui.group({}, ui.skeleton({ shape: "rows" })));
    expect(tree.render(ui.group({}, ui.row({ title: "One" }))).map(({ op }) => op)).toEqual([
      "remove",
      "create",
    ]);
  });

  it("refuses two siblings with one key", () => {
    expect(() => new Tree().render(rows("a", "a"))).toThrow(/share the key "a"/);
  });

  it("starts the application's tree again after a comparison that ended halfway", () => {
    const tree = new Tree();
    tree.render(rows("a", "b"));
    expect(() => tree.render(rows("c", "c"))).toThrow();
    const operations = tree.render(rows("b", "d"));
    expect(operations.map(({ op, node }) => [op, node])[0]).toEqual(["remove", 1]);
    expect(operations.slice(1).map(({ op }) => op)).toEqual(["create", "create", "create"]);
    expect(tree.render(rows("b", "d"))).toEqual([]);
  });

  it("does not send back what the owner typed", () => {
    const tree = new Tree();
    let value = "";
    const render = () =>
      tree.render(ui.textRow({ label: "Name", value, onChange: (next) => (value = next) }));
    render();
    expect(tree.dispatch(1, "change", "Maya")).toBe(true);
    expect(render()).toEqual([]);
  });

  it("puts back an edit the model did not accept, even from an identical node", () => {
    const tree = new Tree();
    const node = ui.switchRow({ title: "Collect", value: false, onChange: () => {} });
    tree.render(node);
    tree.dispatch(1, "change", true);
    expect(tree.render(node)).toEqual([{ op: "update", node: 1, props: { value: false } }]);
  });

  it("ignores events for nodes that are gone", () => {
    const tree = new Tree();
    let activated = 0;
    tree.render(ui.group({}, ui.button({ title: "Go", onActivate: () => activated++ })));
    tree.render(ui.group({}));
    expect(tree.dispatch(2, "activate", undefined)).toBe(false);
    expect(activated).toBe(0);
  });
});
