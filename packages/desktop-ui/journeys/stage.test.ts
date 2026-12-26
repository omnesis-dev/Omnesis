// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Automation, type SeenNode } from "./automation.js";
import { characterKeys, type Input } from "./input.js";
import { journeys } from "./journeys/index.js";
import { Stage } from "./stage.js";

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
            active: true,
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
  }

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
    await expect(stage.click("broken")).rejects.toThrow('Clicking "broken" did nothing.');
  });

  it("fails on a control that something else covers", async () => {
    application.add("under", 100);
    const cover = application.add("cover", 100);
    application.dead.add("cover");
    await expect(stage.click("under")).rejects.toThrow("did nothing");
    expect(application.events.some((event) => event.node === cover.id)).toBe(false);
  });

  it("scrolls to a control further down the page", async () => {
    const far = application.add("far", 0, { visible: false, bounds: undefined });
    await stage.click("far");
    expect(application.events.at(-1)?.node).toBe(far.id);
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
});

describe("the journeys", () => {
  interface Mapped {
    readonly where?: Readonly<Record<string, string>>;
    readonly journeys?: Readonly<Record<string, Mapped>>;
  }
  const readMap = async (): Promise<Map<string, Mapped>> => {
    const folder = new URL("../../../surfaces/journeys/", import.meta.url);
    const names = await readdir(folder);
    return new Map(
      await Promise.all(
        names.map(async (name): Promise<[string, Mapped]> => [
          name.replace(/\.json$/, ""),
          JSON.parse(await readFile(new URL(name, folder), "utf8")) as Mapped,
        ]),
      ),
    );
  };

  it("have their own names and name journeys of the map", async () => {
    const map = await readMap();
    const known = [...map].flatMap(([id, { journeys: inner }]) => [
      id,
      ...Object.keys(inner ?? {}).map((name) => `${id}/${name}`),
    ]);
    expect(new Set(journeys.map(({ id }) => id)).size).toBe(journeys.length);
    for (const journey of journeys) for (const area of journey.areas) expect(known).toContain(area);
  });

  it("prove every journey these applications have", async () => {
    // Seen only when something outside the window happens, or not a page of its own.
    const undriven = ["connection", "developer-notes", "notifications", "watches", "wording"];
    const proven = new Set(journeys.flatMap(({ areas }) => areas.map((id) => id.split("/")[0])));
    const here = [...(await readMap())].filter(([, { where = {} }]) =>
      /^(yes|simpler)/.test(where["linux-windows"] ?? where["desktop"] ?? where["all"] ?? "no"),
    );
    expect(here.map(([id]) => id).filter((id) => !proven.has(id))).toEqual(undriven);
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
