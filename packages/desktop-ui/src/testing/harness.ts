// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { connect } from "node:net";
import { App, type AppOptions } from "../app/app.js";
import {
  LifecycleError,
  type LibraryConnection,
  type LibraryLocation,
  type Lifecycle,
  type LifecycleInteraction,
  type LifecycleState,
} from "../app/lifecycle.js";
import { UiRuntime } from "../runtime/runtime.js";
import { nodes, type NodeDefinition, type NodeKind } from "../protocol/nodes.js";
import type { Duplex } from "node:stream";
import type { Hello, HostCallName } from "../protocol/host.js";
import type { JsonObject, PatchOperation, ToApplication } from "../protocol/messages.js";

/** A lifecycle a test scripts: it answers commands and raises interactions on demand. */
export class FakeLifecycle implements Lifecycle {
  state: LifecycleState;
  readonly requests: { command: string; params: Record<string, unknown> | undefined }[] = [];
  /** Answers for commands other than `status`; a missing one returns the state. */
  readonly answers = new Map<string, (params?: Record<string, unknown>) => unknown>();
  place: LibraryLocation = { path: "/srv/home", isDefault: true, fixed: false, freeBytes: 2e11 };
  readonly #listeners = new Set<(interaction: LifecycleInteraction) => void>();

  constructor(state: LifecycleState) {
    this.state = state;
  }

  async request(command: string, params?: Record<string, unknown>): Promise<unknown> {
    if (command !== "status") this.requests.push({ command, params });
    return (await this.answers.get(command)?.(params)) ?? this.state;
  }

  onInteraction(listener: (interaction: LifecycleInteraction) => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  raise(interaction: LifecycleInteraction): void {
    for (const listener of this.#listeners) listener(interaction);
  }

  location(): Promise<LibraryLocation> {
    return Promise.resolve(this.place);
  }

  setLocation(folder: string | null): Promise<LibraryLocation> {
    if (folder === "/refused") {
      return Promise.reject(new LifecycleError("LOCATION", "Choose a writable folder."));
    }
    this.place = { ...this.place, path: folder ?? "/srv/home", isDefault: folder === null };
    return Promise.resolve(this.place);
  }

  leaveMissingLibrary(): Promise<void> {
    this.state = { phase: "welcome" };
    return Promise.resolve();
  }

  /** Reaches a library that answers in the clear on this computer, as every library of a test does. */
  reach(connection: LibraryConnection): Promise<Duplex> {
    const { hostname, port } = new URL(connection.capture?.url ?? connection.url);
    return Promise.resolve(connect(Number(port), hostname));
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

export interface ShownNode {
  readonly id: number;
  readonly kind: string;
  name: string | undefined;
  readonly props: Record<string, unknown>;
  events: readonly string[];
  readonly parent: ShownNode | undefined;
  readonly slots: Map<string, ShownNode[]>;
}

/** Told each time an application a test draws comes to rest. */
export const onSettled = new Set<(application: TestApplication) => void>();

/** Applies patches as an application does and acts on the result as its owner would. */
export class TestApplication {
  readonly #nodes = new Map<number, ShownNode>();
  readonly calls: { method: HostCallName; params: JsonObject }[] = [];
  /** Results of host calls by name; a missing one returns nothing, an error refuses the call. */
  readonly results = new Map<HostCallName, unknown>();
  readonly errors: unknown[] = [];
  /** The images the interface sent, by the identifier they are drawn by. */
  readonly assets = new Map<string, { readonly mime: string; readonly data: string }>();
  /** Every change sent to the window, for checks of how much work one takes. */
  readonly operations: PatchOperation[] = [];
  readonly runtime: UiRuntime;
  #root: ShownNode | undefined;
  #sequence = 0;

  constructor(render: () => ReturnType<App["render"]>) {
    this.runtime = new UiRuntime({
      channel: { send: (message) => this.#receive(message) },
      render,
      onError: (error) => void this.errors.push(error),
      schedule: (work) => queueMicrotask(work),
    });
  }

  /** Lets pending work finish. */
  async settle(): Promise<void> {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    if (this.errors.length > 0) throw this.errors[0];
    for (const listener of onSettled) listener(this);
  }

  /** The window with everything in it, once there is one. */
  get root(): ShownNode | undefined {
    return this.#root;
  }

  all(): ShownNode[] {
    const visit = (node: ShownNode): ShownNode[] => [
      node,
      ...[...node.slots.values()].flat().flatMap(visit),
    ];
    return this.#root ? visit(this.#root) : [];
  }

  find(name: string): ShownNode | undefined {
    const found = this.all().filter((node) => node.name === name);
    if (found.length > 1) throw new Error(`${found.length} nodes are named ${name}.`);
    return found[0];
  }

  get(name: string): ShownNode {
    const node = this.find(name);
    if (!node) {
      const names = this.all().flatMap((shown) => shown.name ?? []);
      throw new Error(`Nothing is named ${name}. Shown: ${names.join(", ")}`);
    }
    return node;
  }

  /** The page in front. */
  get page(): ShownNode {
    return this.all().findLast((node) => node.kind === "page")!;
  }

  /** Every string the owner can read, for checks that some text is or is not there. */
  text(): string {
    return JSON.stringify(this.all().map((node) => node.props));
  }

  async act(name: string, event = "activate", value?: unknown): Promise<void> {
    const node = this.get(name);
    if (node.props.disabled) throw new Error(`${name} is disabled.`);
    if (!node.events.includes(event)) throw new Error(`${name} does not listen for ${event}.`);
    // A control shows what its owner did to it before the interface answers.
    const { edits }: NodeDefinition = nodes[node.kind as NodeKind];
    if (edits?.event === event) node.props[edits.property] = value;
    this.runtime.receive({
      type: "event",
      seq: ++this.#sequence,
      node: node.id,
      name: event,
      value,
    });
    await this.settle();
  }

  #receive(message: ToApplication): void {
    if (message.type === "patch") {
      this.operations.push(...message.operations);
      for (const operation of message.operations) this.#apply(operation);
    } else if (message.type === "asset") {
      this.assets.set(message.id, { mime: message.mime, data: message.data });
    } else if (message.type === "host") {
      this.calls.push({ method: message.method, params: message.params });
      const { method, call } = message;
      const value = this.results.get(method);
      if (value instanceof Error) {
        const refusal = { type: "hostError", call, message: value.message } as const;
        queueMicrotask(() => this.runtime.receive(refusal));
        return;
      }
      // An application that is leaving closes its side without an answer.
      if (method === "relaunch" || method === "quit") return;
      queueMicrotask(() => this.runtime.receive({ type: "hostResult", call, value }));
    }
  }

  #apply(operation: PatchOperation): void {
    if (operation.op === "create") {
      const parent = this.#nodes.get(operation.parent);
      const node: ShownNode = {
        id: operation.node,
        kind: operation.kind,
        name: operation.name,
        props: { ...operation.props },
        events: operation.events,
        parent,
        slots: new Map(),
      };
      this.#nodes.set(node.id, node);
      if (!parent) {
        this.#root = node;
        return;
      }
      const siblings = parent.slots.get(operation.slot) ?? [];
      parent.slots.set(operation.slot, siblings);
      siblings.splice(operation.index, 0, node);
      return;
    }
    const node = this.#nodes.get(operation.node)!;
    if (operation.op === "update") {
      if (operation.name !== undefined) node.name = operation.name ?? undefined;
      node.events = operation.events ?? node.events;
      for (const [name, value] of Object.entries(operation.props ?? {})) {
        if (value === null) delete node.props[name];
        else node.props[name] = value;
      }
      return;
    }
    const siblings = [...(node.parent?.slots.values() ?? [])].find((list) => list.includes(node));
    siblings?.splice(siblings.indexOf(node), 1);
    if (operation.op === "move") siblings?.splice(operation.index, 0, node);
  }
}

export const testHello: Hello = {
  protocol: 1,
  platform: "linux",
  appVersion: "0.0.0",
  locale: "en-GB",
  timeZone: "Europe/London",
};

/** The whole application over a scripted lifecycle, ready to act on. */
export async function openTestApp(
  state: LifecycleState,
  hello: Partial<Hello> = {},
  options: AppOptions = {},
): Promise<{ app: App; ui: TestApplication; lifecycle: FakeLifecycle }> {
  const lifecycle = new FakeLifecycle(state);
  const application = new TestApplication(() => app.render());
  const app: App = new App(application.runtime, { ...testHello, ...hello }, lifecycle, options);
  app.start();
  await application.settle();
  return { app, ui: application, lifecycle };
}
