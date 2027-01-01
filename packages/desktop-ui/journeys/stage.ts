// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Desk } from "./desk.js";
import type { Automation, Bounds, SeenNode, SeenPart, Snapshot } from "./automation.js";
import type { Input, MouseButton } from "./input.js";

const LOOK_MS = 100;
/** How often a control that moves away is aimed at. */
const CLICKS = 3;
const WAIT_MS = 15_000;
/** How often a window is asked to fill the screen before that counts as a failure. */
const OPENINGS = 5;
/** Turns of the wheel that reach the end of any page. */
const SCROLLS = 25;
/** A place in the title bar of a window that fills the screen, counted from the top. */
const TITLE_BAR = 20;
/** Two clicks on a title bar within the desktop's double-click time change the size of the window. */
const DOUBLE_CLICK_MS = 1_000;
/** A click this close to the window's end could land on the taskbar below it. */
const EDGE = 16;
/** How long a click may take to show that it did something. A computer can stall for some seconds. */
const REACTION_MS = 10_000;
/** A click that takes longer than this to show is worth knowing about. */
const SLOW_MS = 3_000;
/** How long a click on a control that moved may take to show before it counts as a miss. */
const MISS_MS = 2_000;
/** How long a list gets to load before the page is searched for what it does not show. */
const LOAD_MS = 3_000;
/** GTK says this of a session without a desktop portal, then opens the link without one. */
const NO_PORTAL = /Not a supported version of the OpenURI portal: 0$/u;

/** More stops than the keyboard makes on its way round any page. */
const STOPS = 80;

/** What a journey can use outside the application's window. */
export interface Outside {
  readonly desk: Desk;
  /** Uses a shortcut of the application's launcher, such as `tell`. */
  readonly shortcut: (name: string) => Promise<void>;
}

export interface ClickOptions {
  /** A place inside the node: a table row, a tab, a menu entry, an answer of an alert. */
  readonly part?: string;
  readonly button?: MouseButton;
  readonly count?: number;
}

/**
 * An open application as its owner meets it: found by name, acted on with the real pointer and
 * keyboard. A control that is covered, off screen, disabled or dead fails the journey.
 */
export class Stage {
  readonly #automation: Automation;
  readonly #input: Input;
  readonly #pictures: string;
  readonly #outside: Outside | undefined;
  readonly #reactionMs: number;
  /** Clicks that worked, but took long to show it. */
  readonly slow: string[] = [];
  #raisedAt = 0;
  /** The size the window had when its owner last closed it. */
  #closedAs = "not closed";
  #picture = 0;
  #ended = false;

  constructor(
    automation: Automation,
    input: Input,
    pictures: string,
    outside?: Outside,
    reactionMs = REACTION_MS,
  ) {
    this.#reactionMs = reactionMs;
    this.#automation = automation;
    this.#input = input;
    this.#pictures = pictures;
    this.#outside = outside;
  }

  /** Gives the window this size. Without one it fills the screen, which also settles where it is. */
  async open(size?: { width: number; height: number }): Promise<void> {
    if (size) {
      await this.#automation.resize({ state: "normal", ...size });
      await this.#until("The window did not take its size.", ({ window }) =>
        window.state === "normal" && Math.abs(window.width - size.width) < 2 ? true : undefined,
      );
      return;
    }
    // A desktop can lose the request while it still brings the window up.
    for (let turn = 1; ; turn++) {
      await this.#automation.resize({ state: "maximized" });
      try {
        await this.#until(
          "The window did not fill the screen.",
          ({ window }) => (window.state === "maximized" ? true : undefined),
          WAIT_MS / OPENINGS,
        );
        break;
      } catch (error) {
        if (turn === OPENINGS) throw error;
      }
    }
    await this.#bringForward();
  }

  /** Follows an application that closes to start again, as it does after an erase. */
  async startedAgain(timeoutMs: number): Promise<void> {
    await this.#automation.startedAgain(timeoutMs);
    await this.open();
  }

  /**
   * Keys go to the window in front. A desktop can keep a program it did not expect behind, and Windows
   * leaves no window in front once the icon's menu is gone. The owner then clicks the title bar.
   */
  async #bringForward(): Promise<Snapshot["window"]> {
    const { window } = await this.#automation.snapshot();
    if (!window.active) {
      await delay(Math.max(0, this.#raisedAt + DOUBLE_CLICK_MS - Date.now()));
      await this.#input.click((window.screenWidth / 2) * window.scale, TITLE_BAR * window.scale);
      this.#raisedAt = Date.now();
    }
    return this.#until("The window is not in front.", ({ window }) =>
      window.active ? window : undefined,
    );
  }

  /** What the desktop shows outside the window. Only for a journey that says it needs it. */
  get desk(): Desk {
    return this.#around.desk;
  }

  /** Uses a shortcut of the application's launcher, such as `tell`. */
  shortcut(name: string): Promise<void> {
    return this.#around.shortcut(name);
  }

  get #around(): Outside {
    if (!this.#outside) throw new Error("This computer's desktop cannot be used.");
    return this.#outside;
  }

  /** Closes the window as its owner does, which leaves the application running. */
  async close(): Promise<void> {
    this.#closedAs = (await this.#bringForward()).state;
    await this.#input.press("alt+F4");
    await this.#until("The window stayed.", ({ window }) =>
      window.state === "hidden" ? true : undefined,
    );
  }

  /** Waits until the closed window is back in front of its owner, over the whole screen as it was. */
  async returned(): Promise<void> {
    await this.#until(
      `The window did not come back as it was. It was ${this.#closedAs} when it closed.`,
      ({ window }) => (window.state === "maximized" && window.active ? true : undefined),
    );
  }

  /** Waits for something that is not on the screen, such as an answer of the library. */
  async until<T>(
    failure: string,
    look: () => Promise<T | undefined>,
    timeoutMs = WAIT_MS,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = await look();
      if (found !== undefined) return found;
      if (Date.now() >= deadline) throw new Error(failure);
      await delay(LOOK_MS);
    }
  }

  /** Waits for a notification with this title. */
  async noticed(title: string): Promise<void> {
    await this.until(`No notification said "${title}".`, async () =>
      (await this.desk.notices()).some((notice) => notice.title === title) ? true : undefined,
    );
  }

  /** Waits until no notification has this title. */
  async withdrawn(title: string): Promise<void> {
    await this.until(`The notification "${title}" stayed.`, async () =>
      (await this.desk.notices()).some((notice) => notice.title === title) ? undefined : true,
    );
  }

  /** Waits until this control has the keyboard. */
  async focused(name: string): Promise<void> {
    await this.#until(`"${name}" does not have the keyboard.`, ({ nodes }) =>
      named(name, nodes)?.focused ? true : undefined,
    );
  }

  /** Waits until the application has quit, which ends the journey. */
  async ended(): Promise<void> {
    await this.until("The application did not quit.", () =>
      this.look().then(
        () => undefined,
        () => true,
      ),
    );
    this.#ended = true;
  }

  /** Moves the keyboard to a control with the Tab key alone. */
  async tabTo(name: string): Promise<void> {
    await this.see(name);
    for (let stop = 0; stop < STOPS; stop++) {
      const { nodes } = await this.look();
      const wanted = named(name, nodes);
      if (wanted?.focused) return;
      // The places of the sidebar can be one stop together, with the arrows going from one to the next.
      const place = nodes.find(({ kind, focused }) => kind === "navItem" && focused);
      const arrow =
        place?.bounds && wanted?.kind === "navItem" && wanted.bounds
          ? wanted.bounds.y > place.bounds.y
            ? "Down"
            : "Up"
          : undefined;
      await this.#input.press(arrow ?? "Tab");
      await delay(LOOK_MS);
    }
    throw new Error(`The Tab key never reached "${name}".`);
  }

  /** How bright the screen is, from 0 to 1, once nothing moves any more. */
  async brightness(): Promise<number> {
    await this.still();
    await delay(400);
    return this.#input.brightness();
  }

  look(): Promise<Snapshot> {
    return this.#automation.snapshot();
  }

  /** The node with this name, once it is there. */
  see(name: string, timeoutMs = WAIT_MS): Promise<SeenNode> {
    return this.#until(
      `Nothing named "${name}" appeared.`,
      ({ nodes }) => named(name, nodes),
      timeoutMs,
    );
  }

  /** The first control whose name starts like this, such as the first of a list. */
  async first(prefix: string, timeoutMs = WAIT_MS): Promise<string> {
    return this.#until(
      `Nothing named "${prefix}…" appeared.`,
      ({ nodes }) =>
        nodes.find((node) => node.name?.startsWith(prefix) && shown(node, nodes))?.name ??
        undefined,
      timeoutMs,
    );
  }

  /** The control with this title, or one of these, among those whose names start with a prefix. */
  async titled(
    prefix: string,
    title: string | readonly string[],
    timeoutMs = WAIT_MS,
  ): Promise<string> {
    const titles: readonly unknown[] = typeof title === "string" ? [title] : title;
    return this.#until(
      `Nothing named "${prefix}…" is titled "${titles.join('" or "')}".`,
      ({ nodes }) =>
        nodes.find(
          (node) =>
            node.name?.startsWith(prefix) &&
            titles.includes(node.props?.["title"]) &&
            shown(node, nodes),
        )?.name ?? undefined,
      timeoutMs,
    );
  }

  /** The place with this title inside a node, such as a row of a table, which may be further down. */
  async part(name: string, title: string): Promise<string> {
    await this.see(name);
    const loaded = Date.now() + LOAD_MS;
    const deadline = Date.now() + 2 * WAIT_MS;
    let turns = 0;
    while (Date.now() < deadline) {
      const { nodes, window } = await this.look();
      const node = named(name, nodes);
      const found = node?.parts.find((part) => part.title === title);
      if (found) return found.id;
      const page = node && around(node, nodes);
      if (page?.bounds && Date.now() > loaded && turns++ < SCROLLS) {
        const { x, y } = onScreen(window, page.bounds);
        await this.#input.scroll(x, y, 4);
      }
      await delay(LOOK_MS);
    }
    throw new Error(`"${name}" has no "${title}".`);
  }

  /** Waits until this control is the one selected among its kind, and is drawn so where it is in view. */
  async selected(kind: string, name: string): Promise<void> {
    await this.#until(`"${name}" is not the selected ${kind}.`, ({ nodes }) => {
      const chosen = nodes.filter((node) => node.kind === kind && node.props?.["selected"]);
      if (chosen.length !== 1 || chosen[0]?.name !== name) return undefined;
      const drawn = nodes
        .filter((node) => node.kind === kind)
        .flatMap((node) => node.parts.filter((part) => part.id === "entry" && part.selected));
      const entry = chosen[0].parts.find((part) => part.id === "entry");
      return entry === undefined || (entry.selected && drawn.length === 1) ? true : undefined;
    });
  }

  /** Waits until this page is the one the owner sees, after it was laid out and took its place. */
  async front(title: string): Promise<void> {
    await this.#until(`The page "${title}" did not come to the front.`, ({ nodes }) => {
      const pages = nodes.filter((node) => node.kind === "page" && node.visible);
      return pages.length === 1 && pages[0]?.props?.["title"] === title ? true : undefined;
    });
  }

  async gone(name: string, timeoutMs = WAIT_MS): Promise<void> {
    await this.#until(
      `"${name}" stayed.`,
      ({ nodes }) => (named(name, nodes) ? undefined : true),
      timeoutMs,
    );
  }

  /** Waits until some text the owner can read matches. */
  async read(pattern: RegExp, timeoutMs = WAIT_MS): Promise<void> {
    await this.#until(
      `No text matched ${pattern}.`,
      ({ nodes }) =>
        nodes.some((node) => shown(node, nodes) && texts(node.props).some((t) => pattern.test(t)))
          ? true
          : undefined,
      timeoutMs,
    );
  }

  /** Waits until the owner can read exactly this text. */
  reads(text: string, timeoutMs = WAIT_MS): Promise<void> {
    const exact = new RegExp(`^${text.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&")}$`, "u");
    return this.read(exact, timeoutMs);
  }

  async click(name: string, options: ClickOptions = {}): Promise<void> {
    for (let attempt = 1; !(await this.#clickOnce(name, options)); attempt++)
      if (attempt === CLICKS) throw new Error(`"${name}" kept moving away from the pointer.`);
  }

  /** False when the control moved before or during the press. */
  async #clickOnce(name: string, options: ClickOptions): Promise<boolean> {
    const { node: reached, bounds } = await this.#reach(name, options.part);
    const before = await this.#automation.events(0);
    // The page can scroll another row while the event history arrives. Check the target and
    // take the window position from the same snapshot, with no further requests before the press.
    const ready = await this.look();
    const node = named(name, ready.nodes);
    const target = pointerTarget(node, options.part);
    if (
      node?.id !== reached.id ||
      !target?.enabled ||
      !target.bounds ||
      !same(target.bounds, bounds)
    )
      return false;
    const heard = async (): Promise<boolean> =>
      (await this.#automation.events(before.length)).some((event) => event.node === node.id);
    const shape = outline(ready);
    const { x, y } = onScreen(ready.window, bounds);
    await this.#input.click(x, y, options.button, options.count);
    const clicked = Date.now();
    while (Date.now() < clicked + this.#reactionMs) {
      const now = await this.look();
      const after = now.nodes.find(({ id }) => id === node.id);
      // A list of choices that opens says so by offering them, and reports no event.
      const opened = !options.part && (after?.parts.length ?? 0) > node.parts.length;
      const took = opened || (await heard());
      const place = options.part
        ? after?.parts.find(({ id }) => id === options.part)?.bounds
        : after?.bounds;
      const moved = place !== undefined && !same(place, bounds);
      if (took || moved || outline(now) !== shape) {
        // A page that goes on scrolling changes as well, without its control having been clicked.
        if (!took && moved) {
          const missed = Date.now() + MISS_MS;
          while (!(await heard())) {
            if (Date.now() >= missed) return false;
            await delay(LOOK_MS);
          }
        }
        const taken = Date.now() - clicked;
        if (taken > SLOW_MS) this.slow.push(`"${name}" took ${taken} ms to react`);
        return true;
      }
      await delay(LOOK_MS);
    }
    throw new Error(`Clicking "${name}"${options.part ? ` (${options.part})` : ""} did nothing.`);
  }

  /** Replaces a field's text. */
  async fill(name: string, text: string): Promise<void> {
    const { bounds, window } = await this.#reach(name);
    const { x, y } = onScreen(window, bounds);
    await this.#input.click(x, y);
    await this.#until(`"${name}" did not take the keyboard.`, ({ nodes }) =>
      named(name, nodes)?.focused ? true : undefined,
    );
    await this.#input.press("ctrl+a");
    if (text) await this.#input.type(text);
    else await this.#input.press("Delete");
    // A text box may keep the line break its text ended with when everything in it is replaced.
    await this.#until(`"${name}" does not show what was typed.`, ({ nodes }) =>
      String(named(name, nodes)?.props?.["value"] ?? "").replace(/\n$/, "") === text
        ? true
        : undefined,
    );
  }

  /** Leaves the page in front, with the shortcut both desktops use for it. */
  back(): Promise<void> {
    return this.#input.press("alt+Left");
  }

  press(keys: string): Promise<void> {
    return this.#input.press(keys);
  }

  type(text: string): Promise<void> {
    return this.#input.type(text);
  }

  /** Keeps a picture of the screen for a person to judge. */
  async picture(label: string): Promise<void> {
    await mkdir(this.#pictures, { recursive: true });
    // Movement ends before the picture is taken.
    await delay(400);
    const number = String(++this.#picture).padStart(2, "0");
    await this.#input.screenshot(join(this.#pictures, `${number}-${label}.png`));
  }

  /** Keeps a picture under a name of its own, of a window that already stands still. */
  async pictureAs(name: string): Promise<void> {
    await mkdir(this.#pictures, { recursive: true });
    await this.#input.screenshot(join(this.#pictures, `${name}.png`));
  }

  /** Waits until two looks in a row show everything in the same place. */
  async still(): Promise<void> {
    let last: string | undefined;
    await this.#until("The window did not come to rest.", (snapshot) => {
      const now = outline(snapshot);
      const rests = now === last;
      last = now;
      return rests ? true : undefined;
    });
  }

  /** Every event the application reported so far, as `kind.event`. */
  async heard(): Promise<ReadonlySet<string>> {
    const events = await this.#automation.events(0);
    return new Set(events.map((event) => `${event.kind}.${event.name}`));
  }

  /** Fails when the native toolkit complained about anything so far, but for `NO_PORTAL`. */
  async clean(): Promise<void> {
    if (this.#ended) return;
    const problems = (await this.#automation.problems()).filter((line) => !NO_PORTAL.test(line));
    if (problems.length > 0) throw new Error(`The toolkit logged:\n${problems.join("\n")}`);
  }

  /** Scrolls to a node, waits until it stands still and can be used. */
  async #reach(
    name: string,
    part?: string,
  ): Promise<{ node: SeenNode; bounds: Bounds; window: Snapshot["window"] }> {
    await this.see(name);
    const label = part ? `"${name}" (${part})` : `"${name}"`;
    let deadline = Date.now() + WAIT_MS;
    let last: Bounds | undefined;
    let steady = 0;
    let turns = 0;
    let cleared = false;
    let uncovered = false;
    while (Date.now() < deadline) {
      const { nodes, window } = await this.look();
      const node = named(name, nodes);
      const target = pointerTarget(node, part);
      const bounds = target?.bounds;
      if (node && target?.enabled && bounds && bounds.width > 0 && bounds.height > 0) {
        steady = last && same(last, bounds) ? steady + 1 : 1;
        last = bounds;
        // A wheel scroll can pause between steps. Confirm the position once more after scrolling.
        if (steady >= (turns > 0 || cleared ? 3 : 2)) {
          const page = around(node, nodes);
          if (cleared || !page?.bounds || centre(bounds).y < window.height - EDGE) {
            const place = onScreen(window, bounds);
            const cover = uncovered ? undefined : await this.#input.uncover?.(place.x, place.y);
            if (!cover) return { node, bounds, window };
            this.slow.push(`${label} was under ${cover.by} for ${cover.ms} ms`);
            // The page may have changed during the wait, so the control is found anew. What still
            // covers it then fails the journey.
            uncovered = true;
            last = undefined;
            deadline = Date.now() + WAIT_MS;
            continue;
          }
          // Once is enough: what stays at the end of the window belongs there.
          cleared = true;
          last = undefined;
          const { x, y } = onScreen(window, page.bounds);
          await this.#input.scroll(x, y, 2);
        }
      } else {
        last = undefined;
        if (node && !target) {
          const page = around(node, nodes);
          const opens = page?.parts.find(({ id }) => id === "open");
          if (opens) {
            // A narrow window keeps the sidebar behind a button.
            const { x, y } = onScreen(window, opens.bounds);
            await this.#input.click(x, y);
            // It slides in, and pressing again would close it.
            await this.#until("The sidebar did not open.", ({ nodes: now }) =>
              now.find(({ id }) => id === page?.id)?.parts.some(({ id }) => id === "open")
                ? undefined
                : true,
            );
          } else if (page?.bounds) {
            const { x, y } = onScreen(window, page.bounds);
            // Down to the end first, then back up.
            await this.#input.scroll(x, y, turns++ < SCROLLS ? 4 : -4);
            // A long list on a slow computer takes longer than a control takes to appear.
            if (turns <= 2 * SCROLLS) deadline = Date.now() + WAIT_MS;
          }
        }
      }
      await delay(LOOK_MS);
    }
    throw new Error(`${label} could not be reached: it is hidden, moving or disabled.`);
  }

  async #until<T>(
    failure: string,
    look: (snapshot: Snapshot) => T | undefined,
    timeoutMs = WAIT_MS,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const snapshot = await this.look();
      const found = look(snapshot);
      if (found !== undefined) return found;
      if (Date.now() >= deadline) {
        const names = snapshot.nodes
          .filter((node) => shown(node, snapshot.nodes))
          .flatMap((node) => node.name ?? []);
        const { state, active } = snapshot.window;
        throw new Error(
          `${failure} Window: ${state}${active ? "" : ", not in front"}. Shown: ${names.join(", ")}`,
        );
      }
      await delay(LOOK_MS);
    }
  }
}

/** The node with this name on the page in front: pages behind it may repeat the name. */
const named = (name: string, nodes: readonly SeenNode[]): SeenNode | undefined =>
  nodes.findLast((node) => node.name === name && shown(node, nodes));

/** Whether a node belongs to the page in front. Scrolled away still counts. */
function shown(node: SeenNode, nodes: readonly SeenNode[]): boolean {
  if (node.visible) return true;
  const page = around(node, nodes);
  return page !== undefined && page.visible;
}

/** The page or dialog a node is in. */
function around(node: SeenNode, nodes: readonly SeenNode[]): SeenNode | undefined {
  const byId = new Map(nodes.map((entry) => [entry.id, entry]));
  for (let at = node.parent; at !== null && at !== undefined;) {
    const parent = byId.get(at);
    if (!parent) return undefined;
    if (["page", "dialog", "alert", "sidebar"].includes(parent.kind)) return parent;
    at = parent.parent;
  }
  return undefined;
}

function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object") return [];
  return Object.values(value).flatMap(texts);
}

const centre = ({ x, y, width, height }: Bounds): { x: number; y: number } => ({
  x: x + width / 2,
  y: y + height / 2,
});

/** A part is only named while it is on screen, even when it covers its own control. */
const pointerTarget = (
  node: SeenNode | undefined,
  part?: string,
): SeenNode | SeenPart | undefined =>
  part ? node?.parts.find((entry) => entry.id === part) : node?.visible ? node : undefined;

function onScreen(window: Snapshot["window"], bounds: Bounds): { x: number; y: number } {
  const point = centre(bounds);
  // Without a position, a window that fills the screen ends at its lower right corner.
  const left = window.x ?? window.screenWidth - window.width;
  const top = window.y ?? window.screenHeight - window.height;
  return { x: (left + point.x) * window.scale, y: (top + point.y) * window.scale };
}

const same = (a: Bounds, b: Bounds): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

const outline = ({ nodes }: Snapshot): string =>
  JSON.stringify(nodes.map(({ id, props, visible, parts }) => [id, props, visible, parts]));
