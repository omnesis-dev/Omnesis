// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { computeContentHash } from "@omnesis/core";
import {
  DEFAULT_WEB_CAPTURE_RULES,
  type WebCapturePolicy,
} from "@omnesis/provider-web/capture-policy";
import {
  MAX_CAPTURED_PAGE_CHARS,
  MAX_CAPTURED_TEXT_CHARS,
  redactSecrets,
} from "@omnesis/provider-web/redact-secrets";
import { documentContinuationProblem } from "@omnesis/types";
import {
  filterCapturableVisits,
  partitionCapturableDocuments,
  redactWebDocument,
  redactWebDocuments,
  redactWebVisitRecords,
  splitWebDocument,
} from "./ingest.js";
import type { DocumentInput } from "@omnesis/types";

/** Invented credential, assembled at run time so no scanner matches this file. */
const TOKEN = ["gh", "p_", "Q7rT2mX9pL4vN8kB3cZ6wY1hJ5dF0sGaAbCd"].join("");

function doc(sourceId: string, title: string, content: string): DocumentInput {
  return {
    providerId: sourceId,
    sourceId,
    externalId: `id-${sourceId}`,
    title,
    content,
    contentHash: computeContentHash(content),
    metadata: { documentType: "webpage" },
  } as unknown as DocumentInput;
}

describe("redactWebDocuments", () => {
  it("lets other work run between large pages", async () => {
    const body = "An invented paragraph of a long fictional report. ".repeat(3_000);
    const pages = Array.from({ length: 40 }, (_, index) => doc("web", `Page ${index}`, body));
    let ranBetween = 0;
    let done = false;
    const tick = (): void => {
      if (done) return;
      ranBetween += 1;
      setImmediate(tick);
    };
    setImmediate(tick);
    const out = await redactWebDocuments(pages);
    done = true;
    expect(out).toHaveLength(40);
    expect(ranBetween).toBeGreaterThan(0);
  });

  it("redacts a web page's title and content and rehashes the redacted text", async () => {
    const [out] = await redactWebDocuments([
      doc("web", `Token ${TOKEN}`, `Copy the deploy token ${TOKEN} into the fictional runner.`),
    ]);
    expect(out!.title).toBe("Token [redacted]");
    expect(out!.content).toBe("Copy the deploy token [redacted] into the fictional runner.");
    expect(out!.contentHash).toBe(computeContentHash(out!.content));
  });

  it("returns an already-clean page unchanged, hash included, declared whole", async () => {
    const clean = doc("web", "Field notes", "A fictional logbook entry with nothing secret in it.");
    clean.contentHash = "client-hash";
    const [out] = await redactWebDocuments([clean]);
    expect(out).toEqual({ ...clean, continuation: { of: "id-web", part: 1, parts: 1 } });
  });

  it("keeps the client's hash when only the title changed", async () => {
    const page = doc("web", `Token ${TOKEN}`, "Nothing secret in the body.");
    page.contentHash = "client-hash";
    const [out] = await redactWebDocuments([page]);
    expect(out!.title).toBe("Token [redacted]");
    expect(out!.contentHash).toBe("client-hash");
  });

  it("leaves every other source's documents exactly as written", async () => {
    const note = doc("notes", `Token ${TOKEN}`, `The token is ${TOKEN}.`);
    const [out] = await redactWebDocuments([note]);
    expect(out).toBe(note);
  });
});

describe("a captured page longer than one document carries", () => {
  const HEADING = /^_\(part \d+ of \d+\)_\n\n/;
  const bodies = (docs: DocumentInput[]) => docs.map((d) => d.content.replace(HEADING, ""));

  it("is the same single document up to and at the limit", async () => {
    for (const length of [MAX_CAPTURED_TEXT_CHARS - 1, MAX_CAPTURED_TEXT_CHARS]) {
      const page = doc("web", "Long read", "x".repeat(length));
      page.contentHash = "client-hash";
      const out = await redactWebDocuments([page]);
      expect(out).toEqual([{ ...page, continuation: { of: "id-web", part: 1, parts: 1 } }]);
    }
  });

  it("continues one character over the limit in a second document", async () => {
    const page = doc("web", "Long read", "x".repeat(MAX_CAPTURED_TEXT_CHARS + 1));
    page.metadata = { documentType: "webpage", sourceUrl: "https://a.example/long" };
    const out = await redactWebDocuments([page]);
    expect(out.map((d) => d.externalId)).toEqual(["id-web", "id-web#part-2"]);
    expect(out.map((d) => d.title)).toEqual(["Long read", "Long read (part 2 of 2)"]);
    expect(out[0]!.content).toBe("x".repeat(MAX_CAPTURED_TEXT_CHARS));
    expect(out[1]!.content).toBe("_(part 2 of 2)_\n\nx");
    expect(out.map((d) => d.continuation)).toEqual([
      { of: "id-web", part: 1, parts: 2 },
      { of: "id-web", part: 2, parts: 2 },
    ]);
    for (const part of out) {
      expect(part.contentHash).toBe(computeContentHash(part.content));
      expect(part.metadata).toEqual(page.metadata);
      expect(part.sourceId).toBe("web");
    }
  });

  it("stores a page of several documents whole, cut between its lines", async () => {
    const line = "An invented line of a very long fictional page.";
    const text = Array.from({ length: 18_000 }, () => line).join("\n");
    const out = await redactWebDocuments([doc("web", "Feed", text)]);
    expect(out.length).toBe(Math.ceil(text.length / MAX_CAPTURED_TEXT_CHARS));
    expect(bodies(out).join("\n")).toBe(text);
    out.forEach((part, index) => {
      expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
      expect(part.continuation).toEqual({ of: "id-web", part: index + 1, parts: out.length });
      expect(bodies([part])[0]!.length).toBeLessThanOrEqual(MAX_CAPTURED_TEXT_CHARS);
      expect(bodies([part])[0]!.endsWith("page.")).toBe(true);
    });
  });

  it("redacts a credential in every part, wherever it sits", async () => {
    const filler = "An invented line with nothing secret in it.\n";
    const block = filler.repeat(Math.ceil(MAX_CAPTURED_TEXT_CHARS / filler.length / 2));
    // A credential in each half-document of text, so every part holds several.
    const text = Array.from({ length: 9 }, (_, i) => `${block}deploy token ${i}: ${TOKEN}\n`).join(
      "",
    );
    const out = await redactWebDocuments([doc("web", `Token ${TOKEN}`, text)]);
    expect(out.length).toBeGreaterThan(3);
    for (const part of out) {
      expect(part.content).not.toContain(TOKEN);
      expect(part.content).toContain("[redacted]");
      expect(part.title).not.toContain(TOKEN);
      // Redacting a part again finds nothing left to redact.
      expect(redactSecrets(part.content)).toBe(part.content);
      expect(part.contentHash).toBe(computeContentHash(part.content));
    }
    expect(
      bodies(out)
        .join("\n")
        .match(/\[redacted\]/g),
    ).toHaveLength(9);
  });

  it("redacts a credential that lies across the place a part ends", async () => {
    const filler = "y".repeat(MAX_CAPTURED_TEXT_CHARS - 20);
    // No line break near the limit: the cut is forced at the limit itself,
    // which falls inside the credential as written.
    const text = `${filler} ${TOKEN} ${"z".repeat(MAX_CAPTURED_TEXT_CHARS)}`;
    expect(text.indexOf(TOKEN)).toBeLessThan(MAX_CAPTURED_TEXT_CHARS);
    expect(text.indexOf(TOKEN) + TOKEN.length).toBeGreaterThan(MAX_CAPTURED_TEXT_CHARS);
    const out = await redactWebDocuments([doc("web", "Page", text)]);
    expect(out.length).toBeGreaterThan(1);
    const joined = out.map((d) => d.content).join("");
    for (let size = 8; size <= TOKEN.length; size += 1) {
      expect(joined).not.toContain(TOKEN.slice(0, size));
      expect(joined).not.toContain(TOKEN.slice(-size));
    }
    expect(joined).toContain("[redacted]");
  });

  it("redacts a multi-line private key whole even when the page is divided", async () => {
    const begin = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
    const end = ["-----END", "PRIVATE KEY-----"].join(" ");
    const keyBody = Array.from({ length: 40 }, () => "A".repeat(64)).join("\n");
    const filler = "An invented line with nothing secret in it.\n";
    const lead = filler.repeat(Math.floor((MAX_CAPTURED_TEXT_CHARS - 1_200) / filler.length));
    const text = `${lead}${begin}\n${keyBody}\n${end}\n${filler.repeat(5_000)}`;
    const out = await redactWebDocuments([doc("web", "Keys", text)]);
    expect(out.length).toBeGreaterThan(1);
    for (const part of out) {
      expect(part.content).not.toContain("A".repeat(64));
      expect(part.content).not.toContain("PRIVATE KEY");
    }
  });

  it("never cuts an astral character in half, wherever the limit falls on it", async () => {
    for (let lead = 0; lead < 4; lead += 1) {
      const text = `${"a".repeat(MAX_CAPTURED_TEXT_CHARS - 3 + lead)}${"😀".repeat(6)}${"b".repeat(40)}`;
      const out = await redactWebDocuments([doc("web", "Page", text)]);
      expect(out).toHaveLength(2);
      expect(bodies(out).join("")).toBe(text);
      for (const body of bodies(out)) {
        expect(/[\ud800-\udbff]$/.test(body)).toBe(false);
        expect(/^[\udc00-\udfff]/.test(body)).toBe(false);
      }
    }
  });

  it("splits CJK, right-to-left and repeated paragraphs whole", async () => {
    for (const { body, mark } of scriptBodies(MAX_CAPTURED_TEXT_CHARS)) {
      const out = await redactWebDocuments([doc("web", "Page", body)]);
      expectWholeScript(out, "id-web", body, mark);
    }
  });

  it("follows the page as it grows and shrinks between captures", async () => {
    const counts = async (length: number) =>
      (await redactWebDocuments([doc("web", "Page", "x".repeat(length))])).map(
        (d) => d.continuation?.parts,
      );
    expect(await counts(MAX_CAPTURED_TEXT_CHARS * 2 + 1)).toEqual([3, 3, 3]);
    expect(await counts(MAX_CAPTURED_TEXT_CHARS + 1)).toEqual([2, 2]);
    expect(await counts(MAX_CAPTURED_TEXT_CHARS)).toEqual([1]);
  });

  it("takes a page up to the gateway's ceiling whole, and says when it cut one past it", async () => {
    const line = "An invented line of an endless fictional feed.\n";
    const atCeiling = line
      .repeat(MAX_CAPTURED_PAGE_CHARS / line.length + 1)
      .slice(0, MAX_CAPTURED_PAGE_CHARS);
    const whole = await redactWebDocuments([doc("web", "Feed", atCeiling)]);
    expect(bodies(whole).join("\n")).toBe(atCeiling.trimEnd());
    expect(whole.every((d) => d.metadata.extra?.truncated === undefined)).toBe(true);

    const past = `${atCeiling}${line.repeat(20_000)}`;
    const cut = await redactWebDocuments([doc("web", "Feed", past)]);
    const kept = bodies(cut).join("\n");
    expect(kept.length).toBeLessThanOrEqual(MAX_CAPTURED_PAGE_CHARS);
    expect(kept.length).toBeGreaterThan(MAX_CAPTURED_PAGE_CHARS * 0.8);
    expect(past.startsWith(kept)).toBe(true);
    expect(cut.length).toBeGreaterThanOrEqual(Math.ceil(kept.length / MAX_CAPTURED_TEXT_CHARS));
    expect(cut.every((d) => d.metadata.extra?.truncated === true)).toBe(true);
    expect(MAX_CAPTURED_PAGE_CHARS).toBeGreaterThanOrEqual(MAX_CAPTURED_TEXT_CHARS * 5);
  });

  it("does not cut an astral character in half at the ceiling", () => {
    const text = `${"a".repeat(MAX_CAPTURED_PAGE_CHARS - 1)}😀tail`;
    const out = redactWebDocument(doc("web", "Page", text));
    expect(out.content).toBe("a".repeat(MAX_CAPTURED_PAGE_CHARS - 1));
  });

  it("leaves a part that already declares its place in a whole undivided", () => {
    const part = doc("web", "Page", "x".repeat(MAX_CAPTURED_TEXT_CHARS + 50));
    part.continuation = { of: "id-web", part: 1, parts: 2 };
    expect(splitWebDocument(part)).toEqual([part]);
  });

  it("drops item positions, which describe the undivided text, from the parts", () => {
    const page = doc("web", "Page", "x".repeat(MAX_CAPTURED_TEXT_CHARS + 50));
    page.items = { version: 1, items: [] };
    const parts = splitWebDocument(page);
    expect(parts).toHaveLength(2);
    expect(parts.every((part) => !("items" in part))).toBe(true);
  });

  it("never divides another source's document, however long", async () => {
    const note = doc("notes", "Long note", "x".repeat(MAX_CAPTURED_PAGE_CHARS + 10));
    expect(await redactWebDocuments([note])).toEqual([note]);
    expect(splitWebDocument(note)).toEqual([note]);
  });

  it("rehashes a page whose only change is the blank space lost where it was divided", () => {
    const text = `${"x".repeat(MAX_CAPTURED_TEXT_CHARS)}${"\n".repeat(40)}`;
    const page = doc("web", "Page", text);
    const parts = splitWebDocument(page);
    expect(parts).toHaveLength(1);
    expect(parts[0]!.content).toBe("x".repeat(MAX_CAPTURED_TEXT_CHARS));
    expect(parts[0]!.contentHash).toBe(computeContentHash(parts[0]!.content));
    expect(parts[0]!.continuation).toEqual({ of: "id-web", part: 1, parts: 1 });
    expect(parts[0]!.externalId).toBe("id-web");
  });
});

describe("redactWebVisitRecords", () => {
  it("redacts page titles in the web source's page_visits rows", async () => {
    const records = [{ url: "https://a.example/", title: `Token ${TOKEN}` }, { title: null }];
    expect(await redactWebVisitRecords("web", "page_visits", records)).toEqual([
      { url: "https://a.example/", title: "Token [redacted]" },
      { title: null },
    ]);
  });

  it("leaves other tables and sources alone", async () => {
    const records = [{ title: `Token ${TOKEN}` }];
    expect(await redactWebVisitRecords("web", "other_table", records)).toBe(records);
    expect(await redactWebVisitRecords("health", "page_visits", records)).toBe(records);
    expect(await redactWebVisitRecords(undefined, "page_visits", records)).toBe(records);
  });
});

describe("the web source type, whatever its account suffix", () => {
  it("redacts documents and visit rows of web:<account> too, and matches the table in any case", async () => {
    const [out] = await redactWebDocuments([doc("web:alt", `Token ${TOKEN}`, `Body ${TOKEN}`)]);
    expect(out!.title).toBe("Token [redacted]");
    expect(out!.content).toBe("Body [redacted]");
    expect(
      await redactWebVisitRecords("web:alt", "Page_Visits", [{ title: `T ${TOKEN}` }]),
    ).toEqual([{ title: "T [redacted]" }]);
  });
});

describe("redaction of addresses and metadata", () => {
  it("strips credentials from a page's address, tags and extra metadata", async () => {
    const page = doc("web", "Callback", "Nothing secret in the body.");
    page.metadata = {
      documentType: "webpage",
      sourceUrl: "https://maya:hunter-two@app.example.com/cb?access_token=abc&tab=2",
      tags: [`tag ${TOKEN}`],
      extra: { browserProfileLabel: `Work ${TOKEN}`, browserDeviceId: "d-1" },
      description: `Summary with ${TOKEN}`,
      people: [{ name: `Maker ${TOKEN}` }],
    } as unknown as DocumentInput["metadata"];
    const [out] = await redactWebDocuments([page]);
    const metadata = out!.metadata as unknown as Record<string, unknown>;
    expect(metadata.sourceUrl).toBe("https://app.example.com/cb?tab=2");
    expect(metadata.tags).toEqual(["tag [redacted]"]);
    expect(metadata.documentType).toBe("webpage");
    expect(metadata.description).toBe("Summary with [redacted]");
    expect(metadata.people).toEqual([{ name: "Maker [redacted]" }]);
    expect(metadata.extra).toEqual({
      browserProfileLabel: "Work [redacted]",
      browserDeviceId: "d-1",
    });
    expect(out!.contentHash).toBe(page.contentHash);
  });

  it("strips credentials from a visit's address and browser label", async () => {
    const [row] = await redactWebVisitRecords("web", "page_visits", [
      {
        url: "https://app.example.com/x?api_key=k&id=1",
        title: "Page",
        browser_profile_label: `Work ${TOKEN}`,
      },
    ]);
    expect(row).toEqual({
      url: "https://app.example.com/x?id=1",
      title: "Page",
      browser_profile_label: "Work [redacted]",
    });
  });
});

describe("the capture policy on ingest", () => {
  const policy: WebCapturePolicy = {
    updatedAt: "",
    pause: { until: null },
    excludedDomains: ["bank.example"],
    ownedDomains: ["notes.example"],
    rules: DEFAULT_WEB_CAPTURE_RULES,
    removedPages: [],
    removedPagesTruncated: false,
  };
  function at(url: string, sourceId = "web"): DocumentInput {
    const page = doc(sourceId, "Page", "Body");
    page.externalId = url;
    page.metadata = { documentType: "webpage", sourceUrl: url } as DocumentInput["metadata"];
    return page;
  }

  it("refuses built-in sites, excluded and owned domains and credential paths, and ignores the pause", () => {
    const refusedUrls = [
      "https://vault.bitwarden.com/#/vault",
      "https://online.bank.example/statements",
      "https://notes.example/page",
      "https://code.example.org/settings/tokens",
      "https://www.linkedin.com/messaging/thread/1",
      "not a url",
      "ftp://files.example.org/report",
    ];
    const keptUrls = ["https://blog.example.org/post"];
    const { kept, refused } = partitionCapturableDocuments(
      [...refusedUrls, ...keptUrls].map((url) => at(url)),
      policy,
    );
    expect(refused.map((page) => page.externalId)).toEqual(refusedUrls);
    expect(kept.map((page) => page.externalId)).toEqual(keptUrls);
  });

  it("refuses a web page with no http(s) address even without a policy", () => {
    const missing = at("https://blog.example.org/x");
    missing.metadata = { documentType: "webpage" } as DocumentInput["metadata"];
    const { kept, refused } = partitionCapturableDocuments(
      [missing, at("javascript:alert(1)"), at("https://blog.example.org/ok")],
      null,
    );
    expect(refused).toHaveLength(2);
    expect(kept.map((page) => page.externalId)).toEqual(["https://blog.example.org/ok"]);
  });

  it("judges web:<account> pages too, and never another source's documents", () => {
    const { refused } = partitionCapturableDocuments(
      [
        at("https://online.bank.example/a", "web:alt"),
        at("https://online.bank.example/b", "notes"),
      ],
      policy,
    );
    expect(refused.map((page) => page.externalId)).toEqual(["https://online.bank.example/a"]);
  });

  it("drops refused visit rows and keeps the rest", () => {
    const rows = [{ url: "https://online.bank.example/x" }, { url: "https://blog.example.org/y" }];
    expect(filterCapturableVisits("web", "page_visits", rows, policy)).toEqual([rows[1]]);
    expect(filterCapturableVisits("web", "other", rows, policy)).toBe(rows);
    expect(filterCapturableVisits("web", "page_visits", rows, null)).toEqual(rows);
    expect(
      filterCapturableVisits("web", "page_visits", [{ url: "mailto:a@example.com" }], null),
    ).toEqual([]);
  });
});

/**
 * Bodies several documents long in scripts whose cut points are not ASCII
 * spaces: CJK lines, right-to-left lines, and one paragraph with a joined
 * emoji repeated word for word. `mark` occurs only in the body.
 */
function scriptBodies(limit: number): Array<{ body: string; mark: string }> {
  const repeated = (line: string, separator: string): string =>
    Array.from(
      { length: Math.ceil((limit * 2.3) / (line.length + separator.length)) },
      () => line,
    ).join(separator);
  return [
    {
      body: repeated(
        "\u6f22\u5b57\u304b\u306a\u4ea4\u3058\u308a\u6587\u306e\u4e00\u884c\u3067\u3059\u3002",
        "\n",
      ),
      mark: "\u6f22",
    },
    {
      body: repeated(
        "\u0645\u0631\u062d\u0628\u0627 \u0628\u0627\u0644\u0639\u0627\u0644\u0645 \u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd",
        "\n",
      ),
      mark: "\u0645",
    },
    {
      body: repeated(
        "The same paragraph, word for word. \u{1F469}\u200D\u{1F469}\u200D\u{1F467}",
        "\n\n",
      ),
      mark: "\u{1F467}",
    },
  ];
}

/** How many times `mark` occurs in `text`. */
function occurrences(text: string, mark: string): number {
  return text.split(mark).length - 1;
}

/** Every part is sound, whole characters only, and together they hold every `mark` of `body`. */
function expectWholeScript(
  parts: readonly DocumentInput[],
  baseId: string,
  body: string,
  mark: string,
): void {
  expect(parts.length).toBeGreaterThan(2);
  parts.forEach((part, index) => {
    expect(part.continuation).toEqual({ of: baseId, part: index + 1, parts: parts.length });
    expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
    expect(part.content.isWellFormed()).toBe(true);
    expect(part.contentHash).toBe(computeContentHash(part.content));
  });
  expect(parts.reduce((total, part) => total + occurrences(part.content, mark), 0)).toBe(
    occurrences(body, mark),
  );
}
