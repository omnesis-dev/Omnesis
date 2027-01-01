// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);

export type MouseButton = "left" | "middle" | "right";

const cover = z.object({ by: z.string(), ms: z.number() });
/** The program whose window covered a place, and how long the wait for it took. */
export type Cover = z.infer<typeof cover>;

/** A real pointer, keyboard and screen, in screen pixels. */
export interface Input {
  click(x: number, y: number, button?: MouseButton, count?: number): Promise<void>;
  /**
   * Waits for a while until no other program's window covers this place, such as a notification over
   * the application's corner. Answers what covered it. Absent where notifications show elsewhere.
   */
  uncover?(x: number, y: number): Promise<Cover | undefined>;
  /** Positive turns scroll down. */
  scroll(x: number, y: number, turns: number): Promise<void>;
  type(text: string): Promise<void>;
  /** A combination such as `ctrl+comma`, in X key names. */
  press(keys: string): Promise<void>;
  screenshot(path: string): Promise<void>;
  /** How bright the whole screen is, from 0 for black to 1 for white. */
  brightness(): Promise<number>;
}

const PLAIN: Record<string, string> = {
  " ": "spc",
  "\n": "ret",
  "\t": "tab",
  "-": "minus",
  "=": "equal",
  "[": "bracket_left",
  "]": "bracket_right",
  "\\": "backslash",
  ";": "semicolon",
  "'": "apostrophe",
  "`": "grave_accent",
  ",": "comma",
  ".": "dot",
  "/": "slash",
};
const SHIFTED = new Map(
  [...'!@#$%^&*()_+{}|:"~<>?'].map((sign, at) => [sign, "1234567890-=[]\\;'`,./"[at]!]),
);
const NAMED: Record<string, string> = {
  Return: "ret",
  Escape: "esc",
  Tab: "tab",
  BackSpace: "backspace",
  Delete: "delete",
  Left: "left",
  Right: "right",
  Up: "up",
  Down: "down",
  Home: "home",
  End: "end",
  Page_Up: "pgup",
  Page_Down: "pgdn",
  Super_L: "meta_l",
  super: "meta_l",
  comma: "comma",
  space: "spc",
};

/** The keys that type one character on a US keyboard. */
export function characterKeys(character: string): string[] {
  const plain = PLAIN[character];
  if (plain) return [plain];
  if (/^[a-z0-9]$/u.test(character)) return [character];
  if (/^[A-Z]$/u.test(character)) return ["shift", character.toLowerCase()];
  const base = SHIFTED.get(character);
  if (base) return ["shift", PLAIN[base] ?? base];
  throw new Error(`${JSON.stringify(character)} is not on a US keyboard.`);
}

type QmpEvent = { type: string; data: Record<string, unknown> };

/** Drives a virtual machine through QEMU's control socket, below the guest's own software. */
export function virtualMachineInput(options: {
  socket: string;
  width: number;
  height: number;
}): Input {
  // QEMU serves one client at a time, so each action opens the socket only while it needs it.
  const session = async (
    work: (send: (command: string, params?: object) => Promise<void>) => Promise<void>,
  ): Promise<void> => {
    const socket = connect(options.socket);
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    const read = async (): Promise<Record<string, unknown>> => {
      const line = await lines.next();
      if (line.done) throw new Error("The virtual machine closed its control socket.");
      return z.record(z.string(), z.unknown()).parse(JSON.parse(line.value));
    };
    const send = async (command: string, params: object = {}): Promise<void> => {
      socket.write(`${JSON.stringify({ execute: command, arguments: params })}\n`);
      for (;;) {
        const reply = await read();
        if ("error" in reply) throw new Error(`${command}: ${JSON.stringify(reply["error"])}`);
        if ("return" in reply) return;
      }
    };
    try {
      await read();
      await send("qmp_capabilities");
      await work(send);
    } finally {
      socket.destroy();
    }
  };
  const events = (send: (command: string, params?: object) => Promise<void>, list: QmpEvent[]) =>
    send("input-send-event", { events: list });
  const at = (x: number, y: number): QmpEvent[] => {
    if (x < 0 || y < 0 || x >= options.width || y >= options.height)
      throw new Error(`(${x}, ${y}) is outside the screen.`);
    const axis = (name: string, value: number, size: number): QmpEvent => ({
      type: "abs",
      data: { axis: name, value: Math.floor(((value + 0.5) * 32768) / size) },
    });
    return [axis("x", x, options.width), axis("y", y, options.height)];
  };
  const button = (name: string, down: boolean): QmpEvent => ({
    type: "btn",
    data: { button: name, down },
  });
  const press = async (
    send: (command: string, params?: object) => Promise<void>,
    keys: string[],
  ): Promise<void> => {
    const key = (code: string, down: boolean): QmpEvent => ({
      type: "key",
      data: { down, key: { type: "qcode", data: code } },
    });
    const held: string[] = [];
    try {
      for (const code of keys) {
        await events(send, [key(code, true)]);
        held.unshift(code);
      }
      await delay(15);
    } finally {
      for (const code of held) await events(send, [key(code, false)]);
    }
  };
  return {
    click: (x, y, name = "left", count = 1) =>
      session(async (send) => {
        await events(send, at(x, y));
        await delay(50);
        for (let turn = 0; turn < count; turn++) {
          await events(send, [button(name, true)]);
          await delay(40);
          await events(send, [button(name, false)]);
          await delay(60);
        }
      }),
    scroll: (x, y, turns) =>
      session(async (send) => {
        await events(send, at(x, y));
        await delay(50);
        const wheel = turns > 0 ? "wheel-down" : "wheel-up";
        for (let turn = 0; turn < Math.abs(turns); turn++) {
          await events(send, [button(wheel, true)]);
          await events(send, [button(wheel, false)]);
          await delay(30);
        }
      }),
    type: (text) =>
      session(async (send) => {
        for (const character of text) {
          await press(send, characterKeys(character));
          await delay(15);
        }
      }),
    press: (keys) =>
      session((send) =>
        press(
          send,
          keys.split("+").map((key) => NAMED[key] ?? key),
        ),
      ),
    screenshot: (path) => session((send) => send("screendump", { filename: path, format: "png" })),
    async brightness() {
      const folder = await mkdtemp(join(tmpdir(), "omnesis-screen-"));
      try {
        const path = join(folder, "screen.ppm");
        await session((send) => send("screendump", { filename: path, format: "ppm" }));
        // Three bytes for each pixel follow a header of a few characters.
        const pixels = (await readFile(path)).subarray(-3 * options.width * options.height);
        return pixels.reduce((sum, value) => sum + value, 0) / pixels.length / 255;
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}

/** Drives the X display named by `DISPLAY`, for machines without a virtual machine. */
export function xInput(): Input {
  const xdotool = async (...parts: string[]): Promise<void> => {
    await run("xdotool", parts);
  };
  const buttons = { left: "1", middle: "2", right: "3" };
  const move = (x: number, y: number): string[] => [
    "mousemove",
    String(Math.round(x)),
    String(Math.round(y)),
  ];
  return {
    click: (x, y, button = "left", count = 1) =>
      xdotool(...move(x, y), "click", "--repeat", `${count}`, "--delay", "60", buttons[button]),
    scroll: (x, y, turns) =>
      xdotool(
        ...move(x, y),
        "click",
        "--repeat",
        `${Math.abs(turns)}`,
        "--delay",
        "30",
        turns > 0 ? "5" : "4",
      ),
    type: (text) => xdotool("type", "--delay", "15", "--", text),
    press: (keys) => xdotool("key", keys),
    screenshot: async (path) => {
      await run("import", ["-window", "root", path]);
    },
    async brightness() {
      const small = ["-colorspace", "Gray", "-resize", "1x1!", "-depth", "8", "gray:-"];
      const { stdout } = await run("import", ["-window", "root", ...small], { encoding: "buffer" });
      return stdout[0]! / 255;
    },
  };
}

export interface WindowsDesktop extends Input {
  /** An action of `windows-input.ps1` that has an answer. */
  ask(action: object): Promise<unknown>;
}

/** Drives the Windows desktop this runs in. */
export function windowsInput(): WindowsDesktop {
  const script = fileURLToPath(new URL("windows-input.ps1", import.meta.url));
  const desk = spawn(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
    { stdio: ["pipe", "pipe", "inherit"], windowsHide: true },
  );
  // It ends with the program that started it and must not keep that one running.
  desk.unref();
  for (const stream of [desk.stdin, desk.stdout]) (stream as Socket).unref();
  const answers = createInterface({ input: desk.stdout })[Symbol.asyncIterator]();
  const ask = async (action: object): Promise<unknown> => {
    (desk.stdout as Socket).ref();
    // Windows PowerShell reads its input in the computer's old code page, so only ASCII is sent.
    const line = JSON.stringify(action).replace(
      /[^\x20-\x7e]/g,
      (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    desk.stdin.write(`${line}\n`);
    const { value, done } = await answers.next();
    (desk.stdout as Socket).unref();
    if (done) throw new Error("The Windows desktop's input ended.");
    if (value === "ok") return undefined;
    if (!value.startsWith("ok ")) throw new Error(value);
    return JSON.parse(value.slice(3)) as unknown;
  };
  const act = async (action: object): Promise<void> => {
    await ask(action);
  };
  return {
    click: (x, y, button = "left", count = 1) => act({ do: "click", x, y, button, count }),
    uncover: async (x, y) => cover.optional().parse(await ask({ do: "uncover", x, y })),
    scroll: (x, y, turns) => act({ do: "scroll", x, y, turns }),
    type: (text) => act({ do: "type", text }),
    press: (keys) => act({ do: "press", keys }),
    screenshot: (path) => act({ do: "screenshot", path }),
    brightness: async () => z.number().parse(await ask({ do: "brightness" })),
    ask,
  };
}
