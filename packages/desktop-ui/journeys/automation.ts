// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { connect, type Socket } from "node:net";
import { createInterface } from "node:readline";
import { z } from "zod";

const bounds = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
const part = z.object({
  id: z.string(),
  title: z.string().optional(),
  bounds,
  enabled: z.boolean(),
  selected: z.boolean(),
});
const node = z.object({
  id: z.number(),
  kind: z.string(),
  name: z.string().nullish(),
  parent: z.number().nullish(),
  slot: z.string().nullish(),
  props: z.record(z.string(), z.unknown()).nullish(),
  bounds: bounds.optional(),
  visible: z.boolean(),
  enabled: z.boolean(),
  focused: z.boolean(),
  parts: z.array(part),
});
const windowState = z.object({
  state: z.string(),
  active: z.boolean(),
  width: z.number(),
  height: z.number(),
  scale: z.number(),
  screenWidth: z.number(),
  screenHeight: z.number(),
  /** Where the window is, on systems that tell an application. */
  x: z.number().optional(),
  y: z.number().optional(),
});
const snapshot = z.object({ window: windowState, nodes: z.array(node) });
const event = z.object({
  node: z.number(),
  kind: z.string().nullish(),
  name: z.string(),
  value: z.unknown().optional(),
});

const notice = z.object({ title: z.string(), body: z.string() });

export type Bounds = z.infer<typeof bounds>;
export type SeenPart = z.infer<typeof part>;
export type SeenNode = z.infer<typeof node>;
export type SeenWindow = z.infer<typeof windowState>;
export type Snapshot = z.infer<typeof snapshot>;
export type SeenEvent = z.infer<typeof event>;

const ANSWER_MS = 15_000;

/** Reads what an automation build of an application shows. It cannot act on it. */
export class Automation {
  readonly #socket: Socket;
  readonly #waiting = new Map<number, (answer: Record<string, unknown>) => void>();
  #next = 0;

  private constructor(socket: Socket) {
    this.#socket = socket;
    const lines = createInterface({ input: socket });
    // A line reader raises its stream's errors again as its own; a closed stream fails each request.
    lines.on("error", () => undefined);
    lines.on("line", (line) => {
      const answer = z.looseObject({ id: z.number() }).parse(JSON.parse(line));
      this.#waiting.get(answer.id)?.(answer);
      this.#waiting.delete(answer.id);
    });
  }

  /** `address` is a socket's path, or `host:port`. */
  static connect(address: string): Promise<Automation> {
    const tcp = /^([\w.-]+):(\d+)$/u.exec(address);
    const socket = tcp ? connect(Number(tcp[2]), tcp[1]) : connect(address);
    return new Promise((resolve, reject) => {
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.off("error", reject);
        socket.on("error", () => socket.destroy());
        resolve(new Automation(socket));
      });
    });
  }

  close(): void {
    this.#socket.destroy();
  }

  async snapshot(): Promise<Snapshot> {
    return snapshot.parse(await this.#ask("snapshot"));
  }

  async events(after: number): Promise<SeenEvent[]> {
    return z.object({ events: z.array(event) }).parse(await this.#ask("events", { after })).events;
  }

  /** Every warning and error the native toolkit logged. */
  async problems(): Promise<string[]> {
    return z.object({ problems: z.array(z.string()) }).parse(await this.#ask("problems")).problems;
  }

  /** The notifications the application showed and did not take back, where only it can tell. */
  async notices(): Promise<z.infer<typeof notice>[]> {
    return z.object({ notices: z.array(notice) }).parse(await this.#ask("notices")).notices;
  }

  async resize(change: { state?: string; width?: number; height?: number }): Promise<void> {
    await this.#ask("window", change);
  }

  #ask(method: string, params: object = {}): Promise<Record<string, unknown>> {
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      const fail = (reason: string): void => {
        clearTimeout(timer);
        this.#socket.off("close", closed);
        this.#waiting.delete(id);
        reject(new Error(reason));
      };
      const closed = (): void => fail(`The application closed during "${method}".`);
      const timer = setTimeout(
        () => fail(`The application did not answer "${method}" in ${ANSWER_MS / 1000} s.`),
        ANSWER_MS,
      );
      if (this.#socket.destroyed) return closed();
      this.#socket.once("close", closed);
      this.#waiting.set(id, (answer) => {
        if (typeof answer["error"] === "string") return fail(`${method}: ${answer["error"]}`);
        clearTimeout(timer);
        this.#socket.off("close", closed);
        resolve(answer);
      });
      this.#socket.write(`${JSON.stringify({ id, method, ...params })}\n`);
    });
  }
}
