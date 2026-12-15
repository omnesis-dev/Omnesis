// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Generated threads and discussions, checked against what the item
 * declaration must hold for any input: every post's range and words, the
 * order, the ids, the parents and the flags.
 */

import { describe, expect, it } from "vitest";
import {
  documentItemsProblem,
  itemFingerprint,
  ProviderId,
  SourceId,
  type DocumentInput,
  type DocumentItemFlag,
} from "@omnesis/types";
import { githubThreadsDocumentProfile } from "./document-profiles.js";
import { discussionToDocument, threadToDocument } from "./normalizer.js";
import type { GqlActor, GqlComment, GqlDiscussion, GqlPullRequest } from "./types.js";

const providerId = ProviderId("github:tester");
const sourceId = SourceId("github:tester");
const REPO = "acme/widgets";
const SELF = "Maya-Reeves";

const ACTORS: (GqlActor | null)[] = [
  { login: "maya-reeves", __typename: "User", name: "Maya 🌙" },
  { login: "jlopez-dev", __typename: "User", name: "Jamie López 🌵" },
  { login: "dlin-eng", __typename: "User" },
  { login: "smendez", __typename: "User", name: "سارة מנדז 林" },
  null,
];

const TEXTS = [
  "",
  "   \n\t ",
  "ok",
  "ok",
  "👩‍👩‍👧‍👦 family 🎉",
  "\u{1F600}",
  "明天见，带上地图",
  "مرحبا، أراك غدا",
  "שלום ‮abc‬",
  "line one\n\nline two\n- item",
  "  padded with space  \n",
  "**@jlopez-dev** (2026-03-13T08:15Z)\nnot a heading",
  "_(no text)_",
  "@maya-reeves please look",
  "cc @MAYA-REEVES, @dlin-eng",
  "`@maya-reeves` in code is no mention",
  "é ñ ‍ zero-width",
  `${"long paragraph with words 🎉 ".repeat(800)}end`,
];

/** A fixed-seed generator: the same inputs on every run. */
function generator(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % bound;
  };
}

interface Expected {
  id: string;
  words: string;
  authorLogin: string | undefined;
  edited: boolean;
  /** Ids this post answers, most specific first. */
  parents: string[];
}

/**
 * Whether the body shows a post: one by a deleted account is left out, except
 * an opening post that has words.
 */
function rendered(id: string, author: GqlActor | null, body: string): boolean {
  if (author) return true;
  return (id === "PR_1" || id === "D_1") && body.trim().length > 0;
}

const minute = (n: number): string =>
  new Date(Date.UTC(2026, 2, 13, 8, 0) + n * 60_000).toISOString().replace(".000Z", "Z");

function check(doc: DocumentInput, expected: readonly Expected[], selfLogin: string | undefined) {
  expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  const items = doc.items!.items;
  const byId = new Map(expected.map((post) => [post.id, post]));
  expect([...items.map((item) => item.id)].sort()).toEqual([...byId.keys()].sort());
  const declared = new Set(items.map((item) => item.id));
  const allowed = new Set<DocumentItemFlag>(githubThreadsDocumentProfile.items!.flags);
  let previousEnd = 0;
  let previousAt = "";
  for (const item of items) {
    const post = byId.get(item.id)!;
    expect(item.start).toBeGreaterThanOrEqual(previousEnd);
    previousEnd = item.end;
    // The body lists posts oldest first.
    expect(item.at >= previousAt).toBe(true);
    previousAt = item.at;
    const shown = doc.content.slice(item.start, item.end);
    expect(shown.startsWith("**")).toBe(true);
    if (post.words.length === 0) {
      expect(item.textStart).toBeUndefined();
      expect(item.textEnd).toBeUndefined();
      expect(shown.endsWith("\n_(no text)_")).toBe(true);
    } else {
      expect(doc.content.slice(item.textStart, item.textEnd)).toBe(post.words);
      expect(item.textEnd).toBe(item.end);
      // The heading is one line, and the words start right after it.
      expect(doc.content.slice(item.start, item.textStart).split("\n")).toHaveLength(2);
    }
    expect(item.fingerprint).toBe(itemFingerprint(post.words));
    const self = !!selfLogin && !!post.authorLogin && post.authorLogin === selfLogin.toLowerCase();
    expect(item.author?.isSelf ?? false).toBe(self);
    if (post.authorLogin) {
      expect(item.author!.identifiers).toEqual([
        { kind: "lid", value: `github:${post.authorLogin}` },
      ]);
    } else {
      expect(item.author).toBeUndefined();
    }
    const parentId = post.parents.find((candidate) => declared.has(candidate));
    expect(item.parent).toEqual(parentId === undefined ? undefined : { id: parentId });
    const parentAuthor = parentId === undefined ? undefined : byId.get(parentId)!.authorLogin;
    const flags: DocumentItemFlag[] = [];
    if (self) flags.push("fromSelf");
    if (selfLogin && /(^|[\s,])@maya-reeves\b/i.test(post.words.replace(/`[^`\n]*`/g, " "))) {
      flags.push("mentionsSelf");
    }
    if (selfLogin && parentAuthor === selfLogin.toLowerCase()) flags.push("repliesToSelf");
    if (post.edited) flags.push("edited");
    expect(item.flags ?? []).toEqual(flags);
    for (const flag of item.flags ?? []) expect(allowed.has(flag)).toBe(true);
  }
}

describe("generated threads", () => {
  it("declares every post of a generated pull request at its words, parents and flags", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const next = generator(seed * 7919);
      const expected: Expected[] = [];
      let clock = 0;
      const post = (id: string, parents: string[] = []) => {
        const author = ACTORS[next(ACTORS.length)] ?? null;
        const body = TEXTS[next(TEXTS.length)]!;
        const edited = next(4) === 0;
        clock += 1 + next(3);
        const at = minute(next(5) === 0 ? clock - 2 : clock);
        if (rendered(id, author, body)) {
          expected.push({
            id,
            words: body.trim(),
            authorLogin: author?.login,
            edited,
            parents,
          });
        }
        return { id, author, body, at, lastEditedAt: edited ? minute(clock + 1) : null };
      };
      const opening = post("PR_1");
      const comments: GqlComment[] = Array.from({ length: next(6) }, (_, index) => {
        const made = post(`IC_${index}`);
        return { ...made, createdAt: made.at };
      });
      const reviewCommentIds: string[] = [];
      const reviews = Array.from({ length: next(4) }, (_, reviewIndex) => {
        const reviewId = `PRR_${reviewIndex}`;
        const made = post(reviewId);
        const state = ["APPROVED", "CHANGES_REQUESTED", "COMMENTED"][next(3)]!;
        // A commented review without text is a shell: its comments render, it does not.
        if (state === "COMMENTED" && made.body.trim().length === 0 && made.author) expected.pop();
        const inline = Array.from({ length: next(4) }, (_, index) => {
          const id = `PRRC_${reviewIndex}_${index}`;
          const replyTo =
            reviewCommentIds.length > 0 && next(2) === 0
              ? reviewCommentIds[next(reviewCommentIds.length)]!
              : undefined;
          const comment = post(id, [...(replyTo ? [replyTo] : []), reviewId]);
          reviewCommentIds.push(id);
          return {
            ...comment,
            createdAt: comment.at,
            path: next(2) ? "src/a b/文件.ts" : null,
            replyTo: replyTo ? { id: replyTo } : null,
          };
        });
        return { ...made, state, submittedAt: made.at, comments: { nodes: inline } };
      });
      const pr: GqlPullRequest = {
        __typename: "PullRequest",
        id: opening.id,
        number: 34,
        title: "Fix watermark persistence 🛠 修复",
        body: opening.body,
        state: "OPEN",
        createdAt: opening.at,
        updatedAt: minute(clock + 5),
        lastEditedAt: opening.lastEditedAt,
        url: `https://github.com/${REPO}/pull/34`,
        author: opening.author,
        comments: { totalCount: comments.length, nodes: comments },
        reviews: { nodes: reviews },
      };

      for (const selfLogin of [SELF, undefined]) {
        const { doc } = threadToDocument(pr, REPO, providerId, sourceId, undefined, { selfLogin });
        check(doc, expected, selfLogin);
        // Rendering again gives the same declaration.
        expect(
          threadToDocument(pr, REPO, providerId, sourceId, undefined, { selfLogin }).doc.items,
        ).toEqual(doc.items);
      }
    }
  });

  it("declares every post of a generated discussion, each reply under its comment", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const next = generator(seed * 104729);
      const expected: Expected[] = [];
      let clock = 0;
      const post = (id: string, parents: string[] = []) => {
        const author = ACTORS[next(ACTORS.length)] ?? null;
        const body = TEXTS[next(TEXTS.length)]!;
        const edited = next(4) === 0;
        clock += 1 + next(3);
        if (rendered(id, author, body)) {
          expected.push({ id, words: body.trim(), authorLogin: author?.login, edited, parents });
        }
        return {
          id,
          author,
          body,
          createdAt: minute(clock),
          lastEditedAt: edited ? minute(clock + 1) : null,
        };
      };
      const opening = post("D_1");
      const comments: GqlComment[] = Array.from({ length: next(5) }, (_, index) => {
        const made = post(`DC_${index}`);
        const replies = Array.from({ length: next(4) }, (_, replyIndex) =>
          post(`DC_${index}_r${replyIndex}`, [made.id]),
        );
        return { ...made, isAnswer: next(5) === 0, replies: { nodes: replies } };
      });
      const discussion: GqlDiscussion = {
        id: opening.id,
        number: 51,
        title: "RFC: الخطة 計画",
        body: opening.body,
        createdAt: opening.createdAt,
        updatedAt: minute(clock + 5),
        lastEditedAt: opening.lastEditedAt,
        url: `https://github.com/${REPO}/discussions/51`,
        author: opening.author,
        comments: { totalCount: comments.length, nodes: comments },
      };

      for (const selfLogin of [SELF, undefined]) {
        check(
          discussionToDocument(discussion, REPO, providerId, sourceId, undefined, { selfLogin })
            .doc,
          expected,
          selfLogin,
        );
      }
    }
  });
});
