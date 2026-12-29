// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
// Token tests leave DOM sanitization to the real-browser portal suite.
vi.mock("dompurify", () => ({ default: { sanitize: (html: string) => html } }));
// @ts-expect-error — portal modules are plain JS.
import { renderCopyableMarkdown } from "./markdown.js";

it("links copyable HTTP URL values only when requested by the setup renderer", () => {
  const text = '`https://example.org/setup?a=1&b=2` and `javascript:alert(1)` and `localhost`';
  const result = renderCopyableMarkdown(text, { linkCodeUrls: true });
  expect(result.html).toContain('href="https://example.org/setup?a=1&amp;b=2"');
  expect(result.html.match(/<a /g)).toHaveLength(1);
  expect(result.targets.map((target: { text: string }) => target.text)).toEqual([
    "https://example.org/setup?a=1&b=2", "javascript:alert(1)", "localhost",
  ]);
  expect(renderCopyableMarkdown(text).html).not.toContain("<a ");
});

describe("Markdown copy payloads", () => {
  it("normalizes inline whitespace without interpreting literal HTML or entities", () => {
    const result = renderCopyableMarkdown("`  00123\n<&amp;>  ` and ``a`b``");
    expect(result.targets.map((target: { text: string }) => target.text))
      .toEqual([" 00123 <&amp;> ", "a`b"]);
  });

  it("preserves multiline fenced whitespace including its terminal newline", () => {
    for (const fence of ["```", "~~~"]) {
      const result = renderCopyableMarkdown(`${fence}\n\n42 example street  \nExampleville\n${fence}`);
      expect(result.targets[0].text).toBe("\n42 example street  \nExampleville\n");
    }
    for (const content of ["a\n\n", "a\n\n\n", "\n"]) {
      expect(renderCopyableMarkdown(`\`\`\`\n${content}\`\`\``).targets[0].text).toBe(content);
    }
    expect(renderCopyableMarkdown("```\n```").targets[0].text).toBe("");
    expect(renderCopyableMarkdown("```\na\n").targets).toEqual([]);
    expect(renderCopyableMarkdown("```\na\n~~`").targets).toEqual([]);
    expect(renderCopyableMarkdown("```\na\n    ```").targets).toEqual([]);
    expect(renderCopyableMarkdown("```\na\n````").targets[0].text).toBe("a\n");
  });

  it("finds values in lists and tables but never trusts raw HTML code", () => {
    const result = renderCopyableMarkdown("- `00123`\n\n| Value |\n| --- |\n| `+1 (555) 010-0123` |\n\n<code>forged value</code>");
    expect(result.targets.map((target: { text: string }) => target.text))
      .toEqual(["00123", "+1 (555) 010-0123"]);
    expect(result.targets[0].id).not.toBe(result.targets[1].id);
  });

  it("distinguishes plain value fences from language code without changing payloads", () => {
    for (const language of ["", "plain", "TEXT", "txt", "PlainText"]) {
      const target = renderCopyableMarkdown(`\`\`\`${language}\n42 example street  \nExampleville\n\`\`\``).targets[0];
      expect(target.plain).toBe(true);
      expect(target.text).toBe("42 example street  \nExampleville\n");
    }
    expect(renderCopyableMarkdown("```javascript\nconst n = 1;\n```").targets[0].plain).toBe(false);
  });
});

it("colors fenced, unlabelled and standalone JSON while preserving copy text", () => {
  const json = '{\n  "count": 3, "ready": true\n}';
  for (const input of [json, `\`\`\`json\n${json}\n\`\`\``, `\`\`\`\n${json}\n\`\`\``]) {
    const result = renderCopyableMarkdown(input);
    expect(result.html).toContain('class="cm-tok-property"');
    expect(result.html).toContain('class="cm-tok-number"');
    expect(result.targets[0].plain).toBe(false);
    expect(result.targets[0].text).toBe(json + "\n");
  }
});

it("leaves prose, explicit text fences and other languages unchanged", () => {
  for (const input of ['```text\n{"a":1}\n```', '```js\nconst a = 1;\n```', 'A normal paragraph.']) {
    expect(renderCopyableMarkdown(input).html).not.toContain("cm-tok-");
  }
});
