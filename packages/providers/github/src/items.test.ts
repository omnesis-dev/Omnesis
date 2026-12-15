// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  documentItemsProblem,
  DOCUMENT_ITEM_LIMITS,
  itemFingerprint,
  ProviderId,
  SourceId,
  type DocumentInput,
  type DocumentItem,
} from "@omnesis/types";
import { GithubClient } from "./client.js";
import { githubThreadsDocumentProfile } from "./document-profiles.js";
import { FakeGithub } from "./fake-github.js";
import { discussionToDocument, THREADS_RENDER_VERSION, threadToDocument } from "./normalizer.js";
import { GithubThreadsSource } from "./threads.js";
import githubProvider from "./index.js";
import type {
  GithubThreadsCursor,
  GqlActor,
  GqlComment,
  GqlDiscussion,
  GqlIssue,
  GqlPullRequest,
} from "./types.js";

const providerId = ProviderId("github:tester");
const sourceId = SourceId("github:tester");
const REPO = "acme/widgets";

const maya: GqlActor = { login: "maya-reeves", __typename: "User", name: "Maya Reeves" };
const jamie: GqlActor = { login: "jlopez-dev", __typename: "User", name: "Jamie Lopez" };
const david: GqlActor = { login: "dlin-eng", __typename: "User" };
const bot: GqlActor = { login: "deploy-bot[bot]", __typename: "Bot" };

const lid = (login: string) => ({ kind: "lid", value: `github:${login}` });

function issue(overrides: Partial<GqlIssue> = {}): GqlIssue {
  return {
    __typename: "Issue",
    id: "I_node12",
    number: 12,
    title: "Sync cursor drops watermark on retry",
    body: "After a 502 mid-page the next run restarts.",
    state: "OPEN",
    createdAt: "2026-03-12T18:40:00Z",
    updatedAt: "2026-03-13T08:15:00Z",
    url: `https://github.com/${REPO}/issues/12`,
    author: maya,
    comments: { totalCount: 0, nodes: [] },
    ...overrides,
  };
}

function comment(id: string | undefined, overrides: Partial<GqlComment> = {}): GqlComment {
  return {
    ...(id !== undefined ? { id } : {}),
    author: jamie,
    body: `Words of ${id ?? "a comment without an id"}.`,
    createdAt: "2026-03-13T08:15:00Z",
    ...overrides,
  };
}

const withComments = (nodes: GqlComment[], overrides: Partial<GqlIssue> = {}) =>
  issue({ comments: { totalCount: nodes.length, nodes }, ...overrides });

type ReviewNode = NonNullable<NonNullable<NonNullable<GqlPullRequest["reviews"]>["nodes"]>[number]>;
type ReviewCommentNode = NonNullable<
  NonNullable<NonNullable<ReviewNode["comments"]>["nodes"]>[number]
>;

function pull(reviews: ReviewNode[], overrides: Partial<GqlPullRequest> = {}): GqlPullRequest {
  return {
    __typename: "PullRequest",
    id: "PR_node34",
    number: 34,
    title: "Fix watermark persistence",
    body: "Closes #12",
    state: "OPEN",
    createdAt: "2026-03-14T09:00:00Z",
    updatedAt: "2026-03-14T12:00:00Z",
    url: `https://github.com/${REPO}/pull/34`,
    author: maya,
    comments: { totalCount: 0, nodes: [] },
    reviews: { nodes: reviews },
    ...overrides,
  };
}

const thread = (node: GqlIssue | GqlPullRequest, selfLogin?: string): DocumentInput =>
  threadToDocument(node, REPO, providerId, sourceId, undefined, { selfLogin }).doc;

/** The items of a document, after checking the declaration describes the body. */
function itemsOf(doc: DocumentInput): DocumentItem[] {
  expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  return doc.items!.items;
}

const wordsOf = (doc: DocumentInput): (string | undefined)[] =>
  itemsOf(doc).map((item) =>
    item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd),
  );

const shownOf = (doc: DocumentInput): string[] =>
  itemsOf(doc).map((item) => doc.content.slice(item.start, item.end));

const byId = (doc: DocumentInput, id: string): DocumentItem =>
  itemsOf(doc).find((item) => item.id === id)!;

describe("thread items", () => {
  it("declares the opening post and each comment, at the place the body shows them", () => {
    const doc = thread(
      withComments([
        comment("IC_1", { body: "Repro'd. The cursor write races the page commit." }),
        comment("IC_2", { author: bot, body: "Deployed to staging." }),
      ]),
    );

    const opening =
      "**@maya-reeves** (2026-03-12T18:40Z)\nAfter a 502 mid-page the next run restarts.";
    const reply =
      "**@jlopez-dev** (2026-03-13T08:15Z)\nRepro'd. The cursor write races the page commit.";
    const lead = "# Sync cursor drops watermark on retry · acme/widgets#12\n\nState: open\n\n";
    expect(doc.content).toBe(`${lead}${opening}\n\n${reply}\n`);
    expect(doc.items).toEqual({
      version: 1,
      items: [
        {
          id: "I_node12",
          at: "2026-03-12T18:40:00Z",
          author: { name: "Maya Reeves", identifiers: [lid("maya-reeves")] },
          start: lead.length,
          end: lead.length + opening.length,
          textStart: lead.length + opening.indexOf("After"),
          textEnd: lead.length + opening.length,
          fingerprint: itemFingerprint("After a 502 mid-page the next run restarts."),
        },
        {
          id: "IC_1",
          at: "2026-03-13T08:15:00Z",
          author: { name: "Jamie Lopez", identifiers: [lid("jlopez-dev")] },
          start: lead.length + opening.length + 2,
          end: doc.content.length - 1,
          textStart: lead.length + opening.length + 2 + reply.indexOf("Repro'd"),
          textEnd: doc.content.length - 1,
          fingerprint: itemFingerprint("Repro'd. The cursor write races the page commit."),
        },
      ],
    });
    expect(shownOf(doc)).toEqual([opening, reply]);
  });

  it("names an author by the alias their people entry carries", () => {
    const doc = thread(withComments([comment("IC_1", { author: david })]));

    const aliases = (doc.metadata.people ?? []).flatMap((person) => person.lids ?? []);
    for (const item of itemsOf(doc)) {
      const [identifier] = item.author!.identifiers!;
      expect(identifier!.kind).toBe("lid");
      expect(aliases).toContain(identifier!.value);
    }
    // An account with no display name is named by its login.
    expect(byId(doc, "IC_1").author).toEqual({ name: "dlin-eng", identifiers: [lid("dlin-eng")] });
  });

  it("gives every item only the flags the profile declares", () => {
    const doc = thread(
      withComments(
        [
          comment("IC_1", {
            author: maya,
            body: "ping @MAYA-reeves",
            lastEditedAt: "2026-03-13T09:00:00Z",
          }),
        ],
        { author: bot, body: "Opened by automation." },
      ),
      "Maya-Reeves",
    );

    const flags = itemsOf(doc).flatMap((item) => item.flags ?? []);
    expect(new Set(flags)).toEqual(new Set(["automated", "fromSelf", "mentionsSelf", "edited"]));
    for (const flag of flags) expect(githubThreadsDocumentProfile.items!.flags).toContain(flag);
  });

  it("flags the owner's own posts and posts that mention them, case-insensitively", () => {
    const doc = thread(
      withComments([
        comment("IC_1", { body: "cc @Maya-Reeves, can you look?" }),
        comment("IC_2", { author: maya, body: "On it." }),
        comment("IC_3", { body: "The decorator is `@maya-reeves` in code, not a mention." }),
        comment("IC_4", { body: "```\n@maya-reeves\n```" }),
      ]),
      "MAYA-reeves",
    );

    expect(itemsOf(doc).map((item) => [item.id, item.flags])).toEqual([
      ["I_node12", ["fromSelf"]],
      ["IC_1", ["mentionsSelf"]],
      ["IC_2", ["fromSelf"]],
      ["IC_3", undefined],
      ["IC_4", undefined],
    ]);
    expect(byId(doc, "I_node12").author).toEqual({
      name: "Maya Reeves",
      identifiers: [lid("maya-reeves")],
      isSelf: true,
    });
    expect(byId(doc, "IC_1").author?.isSelf).toBeUndefined();
    // The document's own flag and its items agree.
    expect(doc.metadata.extra).toMatchObject({ authorIsSelf: true, mentionsSelf: true });
  });

  it("sets no self flag when the account's login is unknown", () => {
    const doc = thread(withComments([comment("IC_1", { author: maya, body: "@maya-reeves" })]));

    for (const item of itemsOf(doc)) {
      expect(item.flags).toBeUndefined();
      expect(item.author?.isSelf).toBeUndefined();
    }
  });

  it("flags a post whose text was edited, and not one GitHub says never was", () => {
    const doc = thread(
      withComments(
        [
          comment("IC_1", { lastEditedAt: "2026-03-13T09:00:00Z" }),
          comment("IC_2", { lastEditedAt: null }),
          comment("IC_3", { updatedAt: "2026-03-13T09:00:00Z" }),
        ],
        { lastEditedAt: "2026-03-12T19:00:00Z" },
      ),
    );

    expect(itemsOf(doc).map((item) => item.flags)).toEqual([
      ["edited"],
      ["edited"],
      undefined,
      undefined,
    ]);
  });

  it("declares a bot's opening post as automated software, and leaves bot comments out", () => {
    const doc = thread(
      withComments([comment("IC_1", { author: bot, body: "Deployed." })], {
        author: { login: "release-bot", __typename: "Bot" },
        body: "Release 4.2 is ready.",
      }),
    );

    expect(wordsOf(doc)).toEqual(["Release 4.2 is ready."]);
    const [opening] = itemsOf(doc);
    // Software carries no alias: a bot never becomes a person.
    expect(opening!.author).toEqual({ name: "release-bot", kind: "agent" });
    expect(opening!.flags).toEqual(["automated"]);
    expect(doc.metadata.people).toEqual([]);
    expect(doc.content).not.toContain("Deployed.");
  });

  it("declares a deleted account's post with no author", () => {
    const doc = thread(issue({ author: null, body: "Left behind by a removed account." }));

    const [opening] = itemsOf(doc);
    expect(doc.content).toContain("**@ghost** (2026-03-12T18:40Z)\nLeft behind");
    expect(opening!.author).toBeUndefined();
    expect(opening!.flags).toBeUndefined();
  });

  it("declares nothing for a thread that renders no post", () => {
    const doc = thread(issue({ author: bot, body: "" }));

    expect(doc.content).toBe(
      "# Sync cursor drops watermark on retry · acme/widgets#12\n\nState: open\n\n\n",
    );
    expect(doc.items).toEqual({ version: 1, items: [] });
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  });

  it("points at the trimmed words, and at none for a post without text", () => {
    const doc = thread(
      withComments(
        [
          comment("IC_1", { body: "" }),
          comment("IC_2", { body: " \n\t " }),
          comment("IC_3", { body: "\n\n  padded on both sides  \n" }),
          comment("IC_4", { body: "_(no text)_" }),
        ],
        { body: null },
      ),
    );

    expect(wordsOf(doc)).toEqual([
      undefined,
      undefined,
      undefined,
      "padded on both sides",
      "_(no text)_",
    ]);
    expect(shownOf(doc)[1]).toBe("**@jlopez-dev** (2026-03-13T08:15Z)\n_(no text)_");
    expect(itemsOf(doc)[1]!.fingerprint).toBe(itemFingerprint(""));
    // A post that says the placeholder in its own words is not a post without text.
    expect(itemsOf(doc)[4]!.fingerprint).not.toBe(itemFingerprint(""));
  });

  it("points at the exact words through emoji, CJK, right-to-left text and markdown", () => {
    const bodies = [
      "👩‍👩‍👧‍👦 shipped 🎉",
      "明天见，带上地图",
      "مرحبا، أراك غدا",
      "\u{1F600}",
      "line one\n\n**@jlopez-dev** (2026-03-13T08:15Z)\nnot a post",
      "# A heading\n\n```ts\nconst a = 1;\n```",
    ];
    const doc = thread(
      withComments(
        bodies.map((body, index) =>
          comment(`IC_${index}`, {
            body,
            author: { login: "mira-sato", __typename: "User", name: "ミラ 🌸 佐藤" },
            createdAt: `2026-03-13T08:${10 + index}:00Z`,
          }),
        ),
        { title: "Emoji 🎉 in the title 明", body: "שלום" },
      ),
    );

    expect(doc.title).toBe("Emoji 🎉 in the title 明 · acme/widgets#12");
    expect(wordsOf(doc)).toEqual(["שלום", ...bodies]);
    expect(itemsOf(doc).map((item) => item.fingerprint)).toEqual(
      ["שלום", ...bodies].map((body) => itemFingerprint(body)),
    );
    expect(byId(doc, "IC_0").author?.name).toBe("ミラ 🌸 佐藤");
  });

  it("orders items as the body does when comments arrive out of order", () => {
    const doc = thread(
      withComments([
        comment("IC_late", { createdAt: "2026-03-15T10:00:00Z" }),
        comment("IC_early", { createdAt: "2026-03-13T07:00:00Z" }),
        comment("IC_before_opening", { createdAt: "2026-03-01T00:00:00Z" }),
        comment("IC_same_minute_b", { createdAt: "2026-03-14T10:00:30Z" }),
        comment("IC_same_minute_a", { createdAt: "2026-03-14T10:00:10Z" }),
      ]),
    );

    expect(itemsOf(doc).map((item) => item.id)).toEqual([
      "IC_before_opening",
      "I_node12",
      "IC_early",
      "IC_same_minute_a",
      "IC_same_minute_b",
      "IC_late",
    ]);
    expect(wordsOf(doc)[0]).toBe("Words of IC_before_opening.");
    expect(doc.content.endsWith("Words of IC_late.\n")).toBe(true);
  });

  it("keeps ids and fingerprints when a title change shifts every offset", () => {
    const nodes = [comment("IC_1"), comment("IC_2", { body: "second" })];
    const before = thread(withComments(nodes));
    const after = thread(withComments(nodes, { title: "Renamed 🎉" }));

    const stable = (doc: DocumentInput) =>
      itemsOf(doc).map(({ id, at, fingerprint, author }) => ({ id, at, fingerprint, author }));
    expect(stable(after)).toEqual(stable(before));
    expect(after.items!.items[0]!.start).not.toBe(before.items!.items[0]!.start);
    expect(wordsOf(after)).toEqual(wordsOf(before));
  });

  it("changes a fingerprint when the words change, and only then", () => {
    const print = (overrides: Partial<GqlComment>) =>
      byId(thread(withComments([comment("IC_1", { body: "first draft", ...overrides })])), "IC_1")
        .fingerprint;

    expect(print({})).toBe(itemFingerprint("first draft"));
    expect(print({ body: "  first draft\n" })).toBe(print({}));
    expect(print({ lastEditedAt: "2026-03-13T09:00:00Z" })).toBe(print({}));
    expect(print({ author: david })).toBe(print({}));
    expect(print({ body: "second draft" })).not.toBe(print({}));
  });

  it("keeps the remaining ids when a comment is deleted", () => {
    const nodes = [1, 2, 3].map((n) =>
      comment(`IC_${n}`, { createdAt: `2026-03-13T08:1${n}:00Z` }),
    );
    const doc = thread(withComments(nodes.filter((node) => node.id !== "IC_2")));

    expect(itemsOf(doc).map((item) => item.id)).toEqual(["I_node12", "IC_1", "IC_3"]);
  });

  it("writes a post without an id, or with one already used, and declares it once or not at all", () => {
    const doc = thread(
      withComments(
        [
          comment(undefined, { createdAt: "2026-03-13T08:10:00Z" }),
          comment("IC_1", { body: "first copy", createdAt: "2026-03-13T08:11:00Z" }),
          comment("IC_1", { body: "second copy", createdAt: "2026-03-13T08:12:00Z" }),
          comment("", { body: "empty id", createdAt: "2026-03-13T08:13:00Z" }),
          comment("x".repeat(DOCUMENT_ITEM_LIMITS.idChars + 1), {
            body: "oversized id",
            createdAt: "2026-03-13T08:14:00Z",
          }),
          comment("IC_bad_time", { body: "unreadable time", createdAt: "not a time" }),
        ],
        { id: undefined },
      ),
    );

    for (const text of [
      "After a 502",
      "Words of a comment without an id.",
      "first copy",
      "second copy",
      "empty id",
      "oversized id",
      "unreadable time",
    ]) {
      expect(doc.content).toContain(text);
    }
    expect(itemsOf(doc).map((item) => item.id)).toEqual(["IC_1"]);
    expect(wordsOf(doc)).toEqual(["first copy"]);
  });

  it("declares a very long thread in full, and continues past what one document may declare", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        comment(`IC_${index}`, { body: `n${index}`, createdAt: "2026-03-13T08:15:00Z" }),
      );
    const full = thread(withComments(many(DOCUMENT_ITEM_LIMITS.items - 1)));
    expect(itemsOf(full)).toHaveLength(DOCUMENT_ITEM_LIMITS.items);
    // It fits one document, which says so: part 1 of 1.
    expect(full.continuation).toEqual({ of: full.externalId, part: 1, parts: 1 });

    // Post 20,001 — the opening post and 20,000 comments — is the only one
    // that says what a watch would look for.
    const comments = many(DOCUMENT_ITEM_LIMITS.items);
    const last = DOCUMENT_ITEM_LIMITS.items - 1;
    comments[last] = comment(`IC_${last}`, {
      author: david,
      body: "The zephyr flag rollout broke the importer.",
      createdAt: "2026-03-13T08:15:00Z",
    });
    const { doc, continuations } = threadToDocument(
      withComments(comments),
      REPO,
      providerId,
      sourceId,
    );
    const base = `${REPO}/issues/12`;
    expect(doc.externalId).toBe(base);
    expect(doc.continuation).toEqual({ of: base, part: 1, parts: 2 });
    expect(itemsOf(doc)).toHaveLength(DOCUMENT_ITEM_LIMITS.items);
    expect(doc.content).not.toContain("zephyr");

    expect(continuations).toHaveLength(1);
    const [second] = continuations;
    expect(second!.externalId).toBe(`${base}#part-2`);
    expect(second!.continuation).toEqual({ of: base, part: 2, parts: 2 });
    expect(second!.title).toBe(`${doc.title} (part 2 of 2)`);
    expect(second!.partitionKey).toBe(REPO);
    expect(itemsOf(second!).map((item) => item.id)).toEqual([`IC_${last}`]);
    expect(wordsOf(second!)).toEqual(["The zephyr flag rollout broke the importer."]);
    expect(second!.metadata.people).toEqual([{ role: "participant", lids: ["github:dlin-eng"] }]);
  });
});

describe("pull request items", () => {
  const review = (id: string, overrides: Partial<ReviewNode> = {}): ReviewNode => ({
    id,
    author: david,
    state: "CHANGES_REQUESTED",
    body: "The retry needs to re-read the stored watermark.",
    submittedAt: "2026-03-14T10:00:00Z",
    ...overrides,
  });
  const inline = (
    id: string,
    minute: number,
    overrides: Partial<ReviewCommentNode> = {},
  ): ReviewCommentNode => ({
    id,
    author: david,
    body: `Inline ${id}.`,
    path: "src/sync.ts",
    createdAt: `2026-03-14T10:${String(minute).padStart(2, "0")}:00Z`,
    ...overrides,
  });

  it("files a review comment under the comment it replies to, or else under its review", () => {
    const doc = thread(
      pull([
        review("PRR_1", {
          comments: {
            nodes: [
              inline("PRRC_1", 1),
              inline("PRRC_2", 2, { author: maya, replyTo: { id: "PRRC_1" } }),
              inline("PRRC_3", 3, { replyTo: { id: "PRRC_2" } }),
              inline("PRRC_4", 4, { replyTo: null }),
            ],
          },
        }),
      ]),
      "maya-reeves",
    );

    expect(itemsOf(doc).map((item) => [item.id, item.parent, item.flags])).toEqual([
      ["PR_node34", undefined, ["fromSelf"]],
      ["PRR_1", undefined, undefined],
      ["PRRC_1", { id: "PRR_1" }, undefined],
      ["PRRC_2", { id: "PRRC_1" }, ["fromSelf"]],
      ["PRRC_3", { id: "PRRC_2" }, ["repliesToSelf"]],
      ["PRRC_4", { id: "PRR_1" }, undefined],
    ]);
    expect(shownOf(doc)[2]).toBe(
      "**@dlin-eng · review comment on src/sync.ts** (2026-03-14T10:01Z)\nInline PRRC_1.",
    );
    expect(wordsOf(doc)).toEqual([
      "Closes #12",
      "The retry needs to re-read the stored watermark.",
      "Inline PRRC_1.",
      "Inline PRRC_2.",
      "Inline PRRC_3.",
      "Inline PRRC_4.",
    ]);
  });

  it("names a parent only when the document renders it", () => {
    const doc = thread(
      pull([
        // A comment-only review with no body is not rendered, so its inline
        // comments have no review to belong under.
        review("PRR_shell", {
          state: "COMMENTED",
          body: "",
          comments: {
            nodes: [
              inline("PRRC_1", 1),
              inline("PRRC_bot", 2, { author: bot }),
              inline("PRRC_3", 3, { replyTo: { id: "PRRC_bot" } }),
              inline("PRRC_4", 4, { replyTo: { id: "PRRC_elsewhere" } }),
              inline("PRRC_5", 5, { replyTo: { id: "PRRC_5" } }),
            ],
          },
        }),
        // A bot's review is not rendered either; a person's comments in it are.
        review("PRR_bot", {
          author: bot,
          comments: { nodes: [inline("PRRC_6", 6)] },
        }),
        // An unsubmitted review renders nothing at all.
        review("PRR_pending", {
          state: "PENDING",
          comments: { nodes: [inline("PRRC_pending", 7)] },
        }),
      ]),
    );

    expect(itemsOf(doc).map((item) => [item.id, item.parent])).toEqual([
      ["PR_node34", undefined],
      ["PRRC_1", undefined],
      ["PRRC_3", undefined],
      ["PRRC_4", undefined],
      ["PRRC_5", undefined],
      ["PRRC_6", undefined],
    ]);
  });

  it("falls back to the review when the comment replied to is not rendered", () => {
    const doc = thread(
      pull([
        review("PRR_1", {
          comments: {
            nodes: [
              inline("PRRC_bot", 1, { author: bot }),
              inline("PRRC_2", 2, { replyTo: { id: "PRRC_bot" } }),
            ],
          },
        }),
      ]),
    );

    expect(byId(doc, "PRRC_2").parent).toEqual({ id: "PRR_1" });
  });

  it("marks a reply to the owner's review comment, and a comment under the owner's review", () => {
    const doc = thread(
      pull(
        [
          review("PRR_mine", {
            author: maya,
            state: "COMMENTED",
            body: "A few notes.",
            comments: {
              nodes: [
                inline("PRRC_mine", 1, { author: maya }),
                inline("PRRC_theirs", 2, { replyTo: { id: "PRRC_mine" } }),
                inline("PRRC_under_review", 3),
              ],
            },
          }),
        ],
        { author: jamie },
      ),
      "maya-reeves",
    );

    expect(byId(doc, "PRRC_theirs").flags).toEqual(["repliesToSelf"]);
    expect(byId(doc, "PRRC_under_review").flags).toEqual(["repliesToSelf"]);
    expect(byId(doc, "PRRC_mine").flags).toEqual(["fromSelf", "repliesToSelf"]);
    expect(byId(doc, "PR_node34").flags).toBeUndefined();
  });

  it("declares a verdict with no text as an item without words", () => {
    const doc = thread(
      pull([
        review("PRR_1", { state: "APPROVED", body: "", lastEditedAt: "2026-03-14T11:00:00Z" }),
      ]),
    );

    const item = byId(doc, "PRR_1");
    expect(doc.content.slice(item.start, item.end)).toBe(
      "**Review · @dlin-eng · APPROVED** (2026-03-14T10:00Z)\n_(no text)_",
    );
    expect(item.textStart).toBeUndefined();
    expect(item.flags).toEqual(["edited"]);
    expect(item.at).toBe("2026-03-14T10:00:00Z");
  });

  it("dates a review GitHub gave no submission time by the thread's last update", () => {
    const doc = thread(pull([review("PRR_1", { submittedAt: null })]));

    expect(byId(doc, "PRR_1").at).toBe("2026-03-14T12:00:00Z");
  });

  it("keeps the files line and the header outside every item", () => {
    const doc = thread(
      pull([review("PRR_1")], {
        files: { nodes: [{ path: "src/sync.ts" }, { path: "src/sync.test.ts" }] },
        changedFiles: 2,
        additions: 4,
        deletions: 1,
        baseRefName: "main",
        headRefName: "fix",
      }),
    );

    const first = itemsOf(doc)[0]!;
    expect(doc.content.slice(0, first.start)).toBe(
      "# Fix watermark persistence · acme/widgets#34\n\nState: open · Branch: fix → main · +4 −1 in 2 files\n\nFiles: src/sync.ts, src/sync.test.ts\n\n",
    );
    expect(doc.content.slice(itemsOf(doc).at(-1)!.end)).toBe("\n");
  });
});

describe("discussion items", () => {
  const discussion = (overrides: Partial<GqlDiscussion> = {}): GqlDiscussion => ({
    id: "D_node7",
    number: 7,
    title: "Should sync be pull or push?",
    body: "Thinking out loud about the tradeoffs.",
    createdAt: "2026-04-01T10:00:00Z",
    updatedAt: "2026-04-02T11:00:00Z",
    url: `https://github.com/${REPO}/discussions/7`,
    author: maya,
    comments: {
      totalCount: 2,
      nodes: [
        {
          id: "DC_1",
          author: david,
          body: "Pull, with a push nudge.",
          createdAt: "2026-04-02T11:00:00Z",
          isAnswer: true,
          replies: {
            nodes: [
              {
                id: "DC_1_r1",
                author: jamie,
                body: "Agreed, @maya-reeves?",
                createdAt: "2026-04-02T11:30:00Z",
                lastEditedAt: "2026-04-02T11:31:00Z",
              },
              { id: "DC_1_bot", author: bot, body: "Indexed.", createdAt: "2026-04-02T11:40:00Z" },
            ],
          },
        },
        {
          id: "DC_bot",
          author: bot,
          body: "Stale?",
          createdAt: "2026-04-03T09:00:00Z",
          replies: {
            nodes: [
              {
                id: "DC_bot_r1",
                author: maya,
                body: "Not stale.",
                createdAt: "2026-04-03T09:05:00Z",
              },
            ],
          },
        },
      ],
    },
    ...overrides,
  });
  const build = (node: GqlDiscussion, selfLogin?: string) =>
    discussionToDocument(node, REPO, providerId, sourceId, undefined, { selfLogin }).doc;

  it("declares the opening post, comments and replies, each reply under its comment", () => {
    const doc = build(discussion(), "maya-reeves");

    expect(itemsOf(doc).map((item) => [item.id, item.parent, item.flags])).toEqual([
      ["D_node7", undefined, ["fromSelf"]],
      ["DC_1", undefined, undefined],
      ["DC_1_r1", { id: "DC_1" }, ["mentionsSelf", "edited"]],
      // The comment this reply answers is a bot's, which the document leaves out.
      ["DC_bot_r1", undefined, ["fromSelf"]],
    ]);
    expect(shownOf(doc)).toEqual([
      "**@maya-reeves** (2026-04-01T10:00Z)\nThinking out loud about the tradeoffs.",
      "**@dlin-eng · accepted answer** (2026-04-02T11:00Z)\nPull, with a push nudge.",
      "**@jlopez-dev · reply** (2026-04-02T11:30Z)\nAgreed, @maya-reeves?",
      "**@maya-reeves · reply** (2026-04-03T09:05Z)\nNot stale.",
    ]);
    expect(wordsOf(doc)).toEqual([
      "Thinking out loud about the tradeoffs.",
      "Pull, with a push nudge.",
      "Agreed, @maya-reeves?",
      "Not stale.",
    ]);
    expect(doc.content).toBe(
      `# Should sync be pull or push? · acme/widgets discussion #7\n\nUnanswered\n\n${shownOf(doc).join("\n\n")}\n`,
    );
  });

  it("marks a reply to the owner's comment", () => {
    const doc = build(
      discussion({
        author: jamie,
        comments: {
          nodes: [
            {
              id: "DC_1",
              author: maya,
              body: "Mine.",
              createdAt: "2026-04-02T11:00:00Z",
              replies: {
                nodes: [
                  {
                    id: "DC_1_r1",
                    author: david,
                    body: "Yours.",
                    createdAt: "2026-04-02T11:30:00Z",
                  },
                ],
              },
            },
          ],
        },
      }),
      "maya-reeves",
    );

    expect(byId(doc, "DC_1_r1")).toMatchObject({
      parent: { id: "DC_1" },
      flags: ["repliesToSelf"],
    });
  });

  it("sets no self flag without a login, and writes posts without ids undeclared", () => {
    const node = discussion({ id: undefined });
    delete node.comments!.nodes![0]!.id;
    const doc = build(node);

    expect(itemsOf(doc).map((item) => [item.id, item.parent, item.flags])).toEqual([
      // Its comment has no id, so the reply has nothing to name as its parent.
      ["DC_1_r1", undefined, ["edited"]],
      ["DC_bot_r1", undefined, undefined],
    ]);
    expect(doc.content).toContain("Pull, with a push nudge.");
  });
});

describe("the threads source", () => {
  it("declares items at output revision 3 and renders again for an older cursor", () => {
    const threads = githubProvider.sources.find((source) => source.id === "github")!;
    expect(threads.contract?.outputRevision).toBe(3);
    expect(THREADS_RENDER_VERSION).toBe(6);
    expect(githubThreadsDocumentProfile.items).toEqual({
      noun: "comment",
      authored: true,
      threaded: true,
      flags: ["fromSelf", "mentionsSelf", "repliesToSelf", "automated", "edited"],
    });
  });

  it("carries GitHub's ids, edits and replies from the API into every document's items", async () => {
    const fake = new FakeGithub();
    const mayaUser = { login: "maya-reeves", name: "Maya Reeves" };
    const jamieUser = { login: "jlopez-dev", name: "Jamie Lopez" };
    fake.addRepo(REPO, {
      threads: [
        {
          number: 1,
          kind: "issue",
          title: "Watermark bug",
          body: "It drops.",
          createdAt: "2026-04-01T10:00:00Z",
          updatedAt: "2026-04-02T10:00:00Z",
          author: mayaUser,
          // More comments than one batch page serves, so the overflow pages
          // have to hand out the same ids the first page would have.
          comments: Array.from({ length: 45 }, (_, index) => ({
            author: jamieUser,
            body: `Comment ${index}.`,
            createdAt: `2026-04-02T10:${String(index).padStart(2, "0")}:00Z`,
            ...(index === 3 ? { lastEditedAt: "2026-04-02T12:00:00Z" } : {}),
          })),
        },
        {
          number: 2,
          kind: "pull",
          title: "Fix watermark",
          body: "Closes #1",
          createdAt: "2026-04-03T10:00:00Z",
          updatedAt: "2026-04-03T12:00:00Z",
          author: mayaUser,
          lastEditedAt: "2026-04-03T10:30:00Z",
          reviews: [
            {
              id: "PRR_a",
              author: jamieUser,
              state: "CHANGES_REQUESTED",
              body: "One thing.",
              submittedAt: "2026-04-03T11:00:00Z",
              comments: [
                {
                  id: "PRRC_a",
                  author: jamieUser,
                  body: "Here.",
                  path: "a.ts",
                  createdAt: "2026-04-03T11:01:00Z",
                },
                {
                  id: "PRRC_b",
                  author: mayaUser,
                  body: "Fixed.",
                  path: "a.ts",
                  createdAt: "2026-04-03T11:05:00Z",
                  replyTo: "PRRC_a",
                },
              ],
            },
          ],
        },
      ],
      discussions: [
        {
          number: 3,
          title: "Pull or push?",
          body: "Thoughts?",
          createdAt: "2026-04-04T10:00:00Z",
          updatedAt: "2026-04-04T11:00:00Z",
          author: mayaUser,
          comments: [
            {
              author: jamieUser,
              body: "Pull.",
              createdAt: "2026-04-04T10:30:00Z",
              replies: [{ author: mayaUser, body: "Why?", createdAt: "2026-04-04T10:45:00Z" }],
            },
          ],
        },
      ],
      commits: [],
    });
    const now = () => new Date("2026-05-01T00:00:00Z").getTime();
    const source = new GithubThreadsSource({
      client: new GithubClient("github_pat_test", {
        fetchImpl: fake.fetchImpl,
        sleep: async () => {},
        now,
      }),
      providerId,
      sourceId,
      commitsSourceId: SourceId("github-commits:tester"),
      accountId: "tester",
      selfLogin: "maya-reeves",
      now,
    });

    const docs = new Map<string, DocumentInput>();
    let cursor: GithubThreadsCursor | null = null;
    for (let page = 0; page < 50; page += 1) {
      const result = await source.sync(cursor);
      for (const doc of result.documents) docs.set(doc.externalId, doc);
      cursor = result.cursor;
      if (!result.hasMore) break;
    }

    expect([...docs.keys()].sort()).toEqual([
      "acme/widgets/discussions/3",
      "acme/widgets/issues/1",
      "acme/widgets/pull/2",
    ]);
    const ids: string[] = [];
    for (const doc of docs.values()) {
      const items = itemsOf(doc);
      expect(items.length).toBeGreaterThan(0);
      ids.push(...items.map((item) => item.id));
      for (const item of items) {
        for (const flag of item.flags ?? []) {
          expect(githubThreadsDocumentProfile.items!.flags).toContain(flag);
        }
      }
    }
    // No id repeats across the source's documents.
    expect(new Set(ids).size).toBe(ids.length);

    const issueDoc = docs.get("acme/widgets/issues/1")!;
    expect(itemsOf(issueDoc)).toHaveLength(46);
    expect(wordsOf(issueDoc).slice(0, 2)).toEqual(["It drops.", "Comment 0."]);
    expect(wordsOf(issueDoc).at(-1)).toBe("Comment 44.");
    expect(itemsOf(issueDoc).filter((item) => item.flags?.includes("edited"))).toHaveLength(1);
    expect(issueDoc.metadata.extra?.nodeId).toBe(itemsOf(issueDoc)[0]!.id);

    const pullDoc = docs.get("acme/widgets/pull/2")!;
    expect(itemsOf(pullDoc).map((item) => [item.id, item.parent, item.flags])).toEqual([
      [pullDoc.metadata.extra?.nodeId, undefined, ["fromSelf", "edited"]],
      ["PRR_a", undefined, undefined],
      ["PRRC_a", { id: "PRR_a" }, undefined],
      ["PRRC_b", { id: "PRRC_a" }, ["fromSelf"]],
    ]);

    const discussionDoc = docs.get("acme/widgets/discussions/3")!;
    const [opening, top, reply] = itemsOf(discussionDoc);
    expect(opening!.flags).toEqual(["fromSelf"]);
    expect(top!.flags).toBeUndefined();
    expect(reply).toMatchObject({ parent: { id: top!.id }, flags: ["fromSelf"] });
    expect(wordsOf(discussionDoc)).toEqual(["Thoughts?", "Pull.", "Why?"]);
  });
});

describe("split discussion items", () => {
  it("names the part holding the comment a reply in a later part answers", () => {
    const replies: GqlComment[] = Array.from({ length: DOCUMENT_ITEM_LIMITS.items - 2 }, (_, i) =>
      comment(`DC_root_r${i}`, { body: `r${i}`, createdAt: "2026-04-02T12:00:00Z" }),
    );
    // Post 20,001 — the opening post, the comment and 19,998 replies before it.
    replies.push(
      comment("DC_root_last", {
        author: maya,
        body: "Only this reply mentions the zephyr flag.",
        createdAt: "2026-04-02T13:00:00Z",
      }),
    );
    const node: GqlDiscussion = {
      id: "D_node9",
      number: 9,
      title: "Rollout plan",
      body: "How should we stage it?",
      createdAt: "2026-04-01T10:00:00Z",
      updatedAt: "2026-04-02T13:00:00Z",
      url: `https://github.com/${REPO}/discussions/9`,
      author: jamie,
      comments: {
        totalCount: 1,
        nodes: [
          {
            id: "DC_root",
            author: david,
            body: "Behind a flag.",
            createdAt: "2026-04-02T11:00:00Z",
            replies: { nodes: replies },
          },
        ],
      },
    };
    const { doc, continuations } = discussionToDocument(
      node,
      REPO,
      providerId,
      sourceId,
      undefined,
      {
        selfLogin: "jlopez-dev",
      },
    );
    const base = `${REPO}/discussions/9`;
    expect(doc.continuation).toEqual({ of: base, part: 1, parts: 2 });
    expect(byId(doc, "DC_root_r0").parent).toEqual({ id: "DC_root" });

    expect(continuations.map((part) => part.externalId)).toEqual([`${base}#part-2`]);
    const [only] = itemsOf(continuations[0]!);
    expect(only).toMatchObject({
      id: "DC_root_last",
      parent: { id: "DC_root", externalId: base },
    });
    expect(wordsOf(continuations[0]!)).toEqual(["Only this reply mentions the zephyr flag."]);
  });
});
