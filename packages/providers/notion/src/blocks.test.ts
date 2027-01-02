// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { renderBlocks, type BlockWithChildren } from "./blocks.js";

type Item = Record<string, unknown>;
const text = (value: string, annotations: Item = {}, href: string | null = null): Item => ({
  type: "text",
  plain_text: value,
  annotations,
  href,
});
const mention = (value: string, target: Item, href: string | null = null): Item => ({
  ...text(value, {}, href),
  type: "mention",
  mention: target,
});

let ids = 0;
function block(type: string, content: Item, children: BlockWithChildren[] = []) {
  return {
    block: { object: "block", id: `block-${++ids}`, type, [type]: content },
    children,
  } as unknown as BlockWithChildren;
}
const say = (type: string, value: string, children: BlockWithChildren[] = [], more: Item = {}) =>
  block(type, { rich_text: [text(value)], ...more }, children);
const p = (value: string) => say("paragraph", value);
const render = (...nodes: BlockWithChildren[]) => renderBlocks(nodes).markdown;

describe("text inside blocks that can hold others", () => {
  test.each([
    ["heading_1", "# Title"],
    ["heading_2", "## Title"],
    ["heading_3", "### Title"],
    ["heading_4", "#### Title"],
  ])("a toggle %s keeps its section", (type, heading) => {
    expect(render(say(type, "Title", [p("Inside")], { is_toggleable: true }))).toBe(
      `${heading}\nInside`,
    );
  });

  test.each([
    ["paragraph", "Outer\nInner"],
    ["bulleted_list_item", "- Outer\n  Inner"],
    ["numbered_list_item", "1. Outer\n  Inner"],
    ["to_do", "- [ ] Outer\n  Inner"],
    ["toggle", "> Outer\n  Inner"],
    ["quote", "> Outer\nInner"],
    ["callout", "> Outer\nInner"],
    ["template", "Outer\nInner"],
  ])("a %s keeps what is nested in it", (type, expected) => {
    expect(render(say(type, "Outer", [p("Inner")]))).toBe(expected);
  });

  test.each(["synced_block", "column_list", "column", "tab", "unsupported"])(
    "a %s, which has no text of its own, keeps what it holds",
    (type) => {
      expect(render(block(type, {}, [p("Inner")]))).toBe("Inner");
    },
  );

  test.each(["meeting_notes", "transcription"])(
    "a %s block keeps its title and sections",
    (type) => {
      expect(render(block(type, { title: [text("Weekly sync")] }, [p("Decided to ship")]))).toBe(
        "## Weekly sync\nDecided to ship",
      );
      expect(render(block(type, {}, [p("Notes")]))).toBe("Notes");
    },
  );
});

describe("links and captions", () => {
  test("bookmarks, embeds and link previews keep their address and caption", () => {
    const url = "https://example.com/a";
    expect(render(block("bookmark", { url, caption: [text("Read this")] }))).toBe(
      `[bookmark](${url}) Read this`,
    );
    expect(render(block("embed", { url, caption: [] }))).toBe(`[embed](${url})`);
    expect(render(block("link_preview", { url }))).toBe(`[link preview](${url})`);
  });

  test("numbered items count up, and start over after anything else", () => {
    const item = (value: string, ...children: BlockWithChildren[]) =>
      say("numbered_list_item", value, children);
    expect(
      render(
        item("One", item("Inner one"), item("Inner two")),
        item("Two"),
        p("Then"),
        item("New"),
      ),
    ).toBe("1. One\n  1. Inner one\n  2. Inner two\n2. Two\nThen\n1. New");
  });

  test("a numbered list starts where Notion says", () => {
    const five = say("numbered_list_item", "Five", [], { list_start_index: 5 });
    expect(render(five, say("numbered_list_item", "Six"))).toBe("5. Five\n6. Six");
  });

  test("code that holds a fence gets a longer one", () => {
    const code = { rich_text: [text('fence = "```"')], language: "python", caption: [] };
    expect(render(block("code", code))).toBe('````python\nfence = "```"\n````');
  });

  test("code is kept as written, with its caption under it", () => {
    const code = { rich_text: [text("a ** b", { bold: true })], language: "python" };
    expect(render(block("code", { ...code, caption: [text("Powers")] }))).toBe(
      "```python\na ** b\n```\nPowers",
    );
  });

  test("a callout shows its emoji", () => {
    expect(render(say("callout", "Mind", [], { icon: { type: "emoji", emoji: "💡" } }))).toBe(
      "> 💡 Mind",
    );
  });
});

describe("formatting", () => {
  const line = (...items: Item[]) => render(block("paragraph", { rich_text: items }));

  test("markers stand against the words, not against the spaces around them", () => {
    expect(line(text("no ", { bold: true }), text("capacity"))).toBe("**no** capacity");
    expect(line(text("a"), text(" ", { bold: true, italic: true }), text("b"))).toBe("a b");
    expect(line(text("all", { bold: true, italic: true, strikethrough: true, code: true }))).toBe(
      "~~***`all`***~~",
    );
  });

  test("a cell keeps to its row whatever it holds", () => {
    const row = (...cells: string[]) =>
      block("table_row", { cells: cells.map((cell) => [text(cell)]) });
    expect(
      render(block("table", { has_column_header: true }, [row("A", "B"), row("x|y", "1\n2")])),
    ).toBe("| A | B |\n| --- | --- |\n| x\\|y | 1 2 |");
  });
});

describe("what a page points at", () => {
  test("pages and databases are linked from anywhere, each once", () => {
    const child = block("child_page", { title: "Plan" });
    const database = block("child_database", { title: "Tasks" });
    child.block.id = "aaaa-1";
    database.block.id = "bbbb-2";
    const { children, links, markdown } = renderBlocks([
      say("bulleted_list_item", "Nested", [say("toggle", "Deeper", [child, database])]),
      block("link_to_page", { type: "database_id", database_id: "bbbb-2" }),
      block("link_to_page", { type: "page_id", page_id: "cccc-3" }),
      block("paragraph", {
        rich_text: [
          mention("Plan", { type: "page", page: { id: "dddd-4" } }, "https://notion.so/dddd4"),
          mention("Tasks", { type: "database", database: { id: "bbbb-2" } }),
        ],
      }),
    ]);
    expect(links).toEqual([
      "page-aaaa1",
      "db-bbbb2",
      "page-cccc3",
      "row-cccc3",
      "page-dddd4",
      "row-dddd4",
    ]);
    expect(markdown).toContain("[child page: Plan]");
    // Only what is on the page, not what it points at.
    expect(children).toEqual(["aaaa-1", "bbbb-2"]);
    expect(markdown).toContain("[Plan](https://notion.so/dddd4)");
  });

  test("the people it mentions are collected, each once", () => {
    const maya = mention("@Maya Reeves", { type: "user", user: { object: "user", id: "u9" } });
    const result = renderBlocks([
      block("paragraph", { rich_text: [maya] }),
      block("to_do", { rich_text: [maya], checked: true }),
    ]);
    expect(result.mentionedUserIds).toEqual(["u9"]);
    expect(result.markdown).toBe("@Maya Reeves\n- [x] @Maya Reeves");
  });
});
