// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Automation, type SeenNode } from "./automation.js";
import { characterKeys, type Input } from "./input.js";
import { Stage } from "./stage.js";
import type { Desk } from "./desk.js";

const SCREEN = { width: 1000, height: 700 };
/** The window fills the screen below a 40 pixel bar. */
const BAR = 40;

/** An application that shows a few controls and reacts to a pointer at the right place. */
class FakeApplication implements Input {
  nodes: SeenNode[] = [];
  readonly events: { node: number; name: string; value?: unknown }[] = [];
  readonly problems: string[] = [];
  readonly dead = new Set<string>();
  state = "normal";
  active = true;
  /** When the title bar was clicked. */
  readonly raised: number[] = [];
  scrolled = 0;
  /** How often someone looked at what is shown. */
  looks = 0;
  #typing: SeenNode | undefined;
  #all = false;

  add(name: string, y: number, more: Partial<SeenNode> = {}): SeenNode {
    const node: SeenNode = {
      id: this.nodes.length + 1,
      kind: "button",
      name,
      parent: 1,
      props: {},
      bounds: { x: 100, y, width: 200, height: 40 },
      visible: true,
      enabled: true,
      focused: false,
      parts: [],
      ...more,
    };
    this.nodes.push(node);
    return node;
  }

  answer(request: { method: string; after?: number; state?: string }): object {
    switch (request.method) {
      case "snapshot":
        this.looks++;
        return {
          window: {
            state: this.state,
            active: this.active,
            width: SCREEN.width,
            height: SCREEN.height - BAR,
            scale: 1,
            screenWidth: SCREEN.width,
            screenHeight: SCREEN.height,
          },
          nodes: this.nodes,
        };
      case "events":
        return { events: this.events.slice(request.after) };
      case "problems":
        return { problems: this.problems };
      case "window":
        this.state = request.state!;
        return {};
      default:
        return { error: "Unknown method." };
    }
  }

  async click(x: number, y: number): Promise<void> {
    await Promise.resolve();
    if (y < BAR) {
      this.active = true;
      this.raised.push(Date.now());
    }
    const inside = ({ bounds }: { bounds?: SeenNode["bounds"] }): boolean =>
      bounds !== undefined &&
      x >= bounds.x &&
      x < bounds.x + bounds.width &&
      y - BAR >= bounds.y &&
      y - BAR < bounds.y + bounds.height;
    const node = this.nodes.findLast((entry) => entry.kind !== "page" && inside(entry));
    if (!node || this.dead.has(node.name ?? "")) return;
    if (node.kind === "textRow") {
      node.focused = true;
      this.#typing = node;
      return;
    }
    const part = node.parts.find(inside);
    this.events.push({ node: node.id, name: "activate", value: part?.id });
  }

  async scroll(_x: number, _y: number, turns: number): Promise<void> {
    await Promise.resolve();
    this.scrolled += turns;
    const hidden = this.nodes.find((node) => node.name === "far");
    if (hidden && this.scrolled >= 8) {
      hidden.visible = true;
      hidden.bounds = { x: 100, y: 500, width: 200, height: 40 };
    }
  }

  async type(text: string): Promise<void> {
    await Promise.resolve();
    const props = this.#typing!.props!;
    props["value"] = this.#all ? text : `${String(props["value"])}${text}`;
    this.#all = false;
  }

  async press(keys: string): Promise<void> {
    await Promise.resolve();
    if (keys === "ctrl+a") this.#all = true;
    if (keys === "Delete") this.#typing!.props!["value"] = "";
    if (keys === "alt+F4") this.state = "hidden";
    const at = this.nodes.findIndex((node) => node.focused);
    // The places are one stop, as in the Windows application.
    const next = this.nodes.findIndex(
      ({ kind }, to) => to > at && (kind !== "navItem" || this.nodes[at]?.kind !== kind),
    );
    const to = { Tab: Math.max(next, 0), Down: at + 1, Up: at - 1 }[keys];
    if (to === undefined) return;
    if (at >= 0) this.nodes[at]!.focused = false;
    this.nodes[to]!.focused = true;
  }

  brightness = (): Promise<number> => Promise.resolve(1);

  async screenshot(): Promise<void> {}
}

describe("the journey stage", () => {
  let folder: string;
  let server: Server;
  let application: FakeApplication;
  let automation: Automation;
  let stage: Stage;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "omnesis-journeys-"));
    application = new FakeApplication();
    application.add("page", 0, {
      kind: "page",
      parent: null,
      bounds: { x: 0, y: 0, width: 1000, height: 660 },
    });
    server = createServer((socket) => {
      const end = () => void socket.destroy();
      socket.on("error", end);
      const lines = createInterface({ input: socket });
      // A line reader raises its stream's errors again as its own.
      lines.on("error", end);
      lines.on("line", (line) => {
        const request = JSON.parse(line) as { id: number; method: string };
        socket.write(`${JSON.stringify({ ...application.answer(request), id: request.id })}\n`);
      });
    });
    // Loopback TCP rather than a socket file: Windows listens only on named pipes, not paths.
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    automation = await Automation.connect(`127.0.0.1:${port}`);
    stage = new Stage(automation, application, folder);
    await stage.open();
  });

  afterEach(async () => {
    automation.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  });

  /** Move the page while the runner reads the events that preceded its click. */
  function beforePress(move: () => void): void {
    const events = automation.events.bind(automation);
    vi.spyOn(automation, "events").mockImplementationOnce(async (after) => {
      const before = await events(after);
      move();
      return before;
    });
  }

  it("points at a control inside a window that starts below the system's bar", async () => {
    const save = application.add("save", 0);
    await stage.click("save");
    expect(application.events).toEqual([{ node: save.id, name: "activate", value: undefined }]);
  });

  it("points at a place inside a control", async () => {
    const table = application.add("table", 100, {
      parts: [
        {
          id: "a",
          bounds: { x: 100, y: 100, width: 200, height: 20 },
          enabled: true,
          selected: false,
        },
        {
          id: "b",
          bounds: { x: 100, y: 120, width: 200, height: 20 },
          enabled: true,
          selected: false,
        },
      ],
    });
    await stage.click("table", { part: "b" });
    expect(application.events).toEqual([{ node: table.id, name: "activate", value: "b" }]);
  });

  it("fails on a place that is selected but not drawn so", async () => {
    const bounds = { x: 100, y: 100, width: 200, height: 40 };
    const place = application.add("place", 100, {
      kind: "navItem",
      props: { selected: true },
      parts: [{ id: "entry", bounds, enabled: true, selected: false }],
    });
    await expect(stage.selected("navItem", "place")).rejects.toThrow("is not the selected");
    place.parts = [{ id: "entry", bounds, enabled: true, selected: true }];
    await stage.selected("navItem", "place");
  });

  it("fails on a control that does nothing", async () => {
    application.add("broken", 100);
    application.dead.add("broken");
    const hasty = new Stage(automation, application, folder, undefined, 300);
    await expect(hasty.click("broken")).rejects.toThrow('Clicking "broken" did nothing.');
  });

  it("leaves a list open that opened while its control was still moving", async () => {
    const list = application.add("list", 300);
    const clicks = vi.spyOn(application, "click").mockImplementation(async () => {
      list.bounds!.y = 290;
      const bounds = { x: 100, y: 200, width: 200, height: 40 };
      list.parts = [{ id: "b", title: "Second", bounds, enabled: true, selected: false }];
      await Promise.resolve();
    });
    await stage.click("list");
    expect(clicks).toHaveBeenCalledOnce();
  });

  it("aims again at a control that was still moving", async () => {
    const save = application.add("save", 300);
    const click = application.click.bind(application);
    const clicks = vi.spyOn(application, "click").mockImplementationOnce(async () => {
      save.bounds!.y = 200;
      await Promise.resolve();
    });
    clicks.mockImplementation(click);
    await stage.click("save");
    expect(clicks).toHaveBeenCalledTimes(2);
    expect(application.events).toHaveLength(1);
  });

  it("does not click twice when a control that was still moving reacts late", async () => {
    const row = application.add("row", 300);
    const clicks = vi.spyOn(application, "click").mockImplementation(() => {
      row.bounds!.y = 290;
      setTimeout(() => {
        application.events.push({ node: row.id, name: "activate" });
        application.nodes = application.nodes.filter((node) => node !== row);
      }, 600);
      return Promise.resolve();
    });
    await stage.click("row");
    expect(clicks).toHaveBeenCalledOnce();
  });

  it("waits for a control that reacts late, and tells how long it took", async () => {
    application.add("late", 100);
    const press = application.click.bind(application);
    vi.spyOn(application, "click").mockImplementation((x, y) => {
      setTimeout(() => void press(x, y), 3_100);
      return Promise.resolve();
    });
    await stage.click("late");
    expect(stage.slow).toEqual([expect.stringMatching(/^"late" took \d+ ms to react$/u)]);
  });

  it("fails on a control that something else covers", async () => {
    application.add("under", 100);
    const cover = application.add("cover", 100);
    application.dead.add("cover");
    const hasty = new Stage(automation, application, folder, undefined, 300);
    await expect(hasty.click("under")).rejects.toThrow("did nothing");
    expect(application.events.some((event) => event.node === cover.id)).toBe(false);
  });

  it("waits for a notification over a control, then clicks where the control is by then", async () => {
    const allow = application.add("allow", 500);
    const uncover = vi
      .fn<NonNullable<Input["uncover"]>>()
      .mockImplementationOnce(() => {
        expect(application.events).toEqual([]);
        allow.bounds = { x: 100, y: 300, width: 200, height: 40 };
        return Promise.resolve({ by: "ShellExperienceHost", ms: 4_200 });
      })
      .mockResolvedValue({ by: "ShellExperienceHost", ms: 15_000 });
    await new Stage(automation, Object.assign(application, { uncover }), folder).click("allow");
    expect(uncover.mock.calls).toEqual([[200, 560]]);
    expect(application.events).toEqual([expect.objectContaining({ node: allow.id })]);
  });

  it("says what covered a control, and clicks at once where nothing does", async () => {
    application.add("allow", 500);
    const uncover = vi
      .fn<NonNullable<Input["uncover"]>>()
      .mockResolvedValueOnce({ by: "ShellExperienceHost", ms: 4_200 })
      .mockResolvedValue(undefined);
    const covered = new Stage(automation, Object.assign(application, { uncover }), folder);
    await covered.click("allow");
    expect(covered.slow).toEqual(['"allow" was under ShellExperienceHost for 4200 ms']);
    await covered.click("allow");
    expect(covered.slow).toHaveLength(1);
    expect(application.events).toHaveLength(2);
  });

  it("scrolls to a control further down the page", async () => {
    const far = application.add("far", 0, { visible: false, bounds: undefined });
    await stage.click("far");
    expect(application.events.at(-1)?.node).toBe(far.id);
  });

  it("does not click the next row when scrolling continues before the press", async () => {
    const row = application.add("far", 0, { visible: false, bounds: undefined });
    const next = application.add("next", 540);
    beforePress(() => {
      next.bounds!.y = row.bounds!.y;
      row.bounds!.y -= row.bounds!.height;
    });
    await stage.click("far");
    expect(application.events).toEqual([{ node: row.id, name: "activate", value: undefined }]);
  });

  it("follows a menu entry that moves over its neighbour while the button is covered", async () => {
    const menu = application.add("menu", 100, {
      visible: false,
      parts: ["first", "second"].map((id, index) => ({
        id,
        bounds: { x: 100, y: 100 + index * 20, width: 200, height: 20 },
        enabled: true,
        selected: false,
      })),
    });
    beforePress(() => {
      menu.parts.reverse().forEach((part, index) => {
        part.bounds.y = 100 + index * 20;
      });
    });
    await stage.click("menu", { part: "first" });
    expect(application.events).toEqual([{ node: menu.id, name: "activate", value: "first" }]);
  });

  it("moves a control clear of the end of the window", async () => {
    // Its centre is on the last line of the window, where the taskbar starts.
    application.add("edge", SCREEN.height - BAR - 21);
    await stage.click("edge");
    expect(application.scrolled).toBeGreaterThan(0);
  });

  it("does not scroll for a control that is well inside the window", async () => {
    application.add("inside", 400);
    await stage.click("inside");
    expect(application.scrolled).toBe(0);
  });

  it("opens a sidebar that a narrow window hides", async () => {
    const sidebar = application.add("sidebar", 0, {
      kind: "sidebar",
      parent: null,
      parts: [
        {
          id: "open",
          bounds: { x: 0, y: 0, width: 40, height: 40 },
          enabled: true,
          selected: false,
        },
      ],
    });
    const place = application.add("place", 300, { parent: sidebar.id, visible: false });
    const press = application.click.bind(application);
    vi.spyOn(application, "click").mockImplementation(async (x, y) => {
      if (sidebar.parts.length > 0) {
        sidebar.parts = [];
        place.visible = true;
        return;
      }
      await press(x, y);
    });
    await stage.click("place");
    expect(application.events.at(-1)?.node).toBe(place.id);
  });

  it("replaces a field's text and checks what the field shows", async () => {
    const field = application.add("title", 100, { kind: "textRow", props: { value: "Old" } });
    await stage.fill("title", "New name");
    expect(field.props?.["value"]).toBe("New name");
    await stage.fill("title", "");
    expect(field.props?.["value"]).toBe("");
  });

  it("names what is shown when something is missing", async () => {
    application.add("save", 100);
    await expect(stage.see("cancel", 200)).rejects.toThrow("Shown: page, save");
  });

  it("waits for a page until the one before it is gone", async () => {
    const before = application.nodes[0]!;
    application.add("next", 0, { kind: "page", parent: null, props: { title: "Sources" } });
    let arrived = false;
    const waiting = stage.front("Sources").then(() => {
      arrived = true;
    });
    const looked = application.looks;
    await vi.waitFor(() => expect(application.looks).toBeGreaterThan(looked + 2));
    expect(arrived).toBe(false);
    before.visible = false;
    await waiting;
  });

  it("reports what the toolkit complained about", async () => {
    application.problems.push("Gtk-WARNING **: Not a supported version of the OpenURI portal: 0");
    await stage.clean();
    application.problems.push("Gtk-CRITICAL: broken");
    await expect(stage.clean()).rejects.toThrow("Gtk-CRITICAL: broken");
  });

  it("says when the application goes away", async () => {
    const looking = stage.see("anything");
    automation.close();
    await expect(looking).rejects.toThrow("The application closed");
  });

  it("moves the keyboard from control to control", async () => {
    application.add("one", 100);
    application.add("two", 200);
    await stage.tabTo("two");
    await stage.focused("two");
  });

  it("goes from place to place with the arrows", async () => {
    for (const [at, name] of ["ask", "search", "notes"].entries())
      application.add(name, 100 * (at + 1), { kind: "navItem" });
    await stage.tabTo("notes");
    await stage.focused("notes");
    await stage.tabTo("search");
    await stage.focused("search");
  });

  it("brings a window forward that the desktop kept behind", async () => {
    application.active = false;
    await stage.open();
    expect(application.active).toBe(true);
  });

  it("closes the window without ending the application, and sees it come back", async () => {
    await stage.close();
    application.state = "maximized";
    await stage.returned();
  });

  it("never clicks the title bar twice as one double-click", async () => {
    for (let turn = 0; turn < 2; turn++) {
      application.state = "maximized";
      application.active = false;
      await stage.close();
    }
    const [first, second] = application.raised;
    expect(second! - first!).toBeGreaterThan(500);
  });

  it("follows the notifications of the desktop around the window", async () => {
    let shown = [{ title: "A device is waiting", body: "" }];
    const desk = { notices: () => Promise.resolve(shown) } as unknown as Desk;
    const around = new Stage(automation, application, folder, {
      desk,
      shortcut: () => Promise.resolve(),
    });
    await around.noticed("A device is waiting");
    shown = [];
    await around.withdrawn("A device is waiting");
  });

  it("says when nothing around the window can be used", async () => {
    await expect(stage.noticed("A device is waiting")).rejects.toThrow("cannot be used");
  });
});

describe("typing on a US keyboard", () => {
  it("holds shift where a character needs it", () => {
    expect(["a", "A", "1", "!", "/", "?", "_"].map(characterKeys)).toEqual([
      ["a"],
      ["shift", "a"],
      ["1"],
      ["shift", "1"],
      ["slash"],
      ["shift", "slash"],
      ["shift", "minus"],
    ]);
    expect(() => characterKeys("é")).toThrow("US keyboard");
  });
});
