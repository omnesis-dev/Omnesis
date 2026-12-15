// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Universe fixtures for the synthetic GitHub twin.
 *
 * The fixture files hold GitHub's own payload shapes — GraphQL issue /
 * pull-request / discussion nodes in `github/threads.json`, REST commit
 * details in `github-commits/commits.json` — so the twin can hand them
 * straight to the REAL provider's normalizer. Every rendered body, external
 * id, people mention and `metadata.extra.links` entry therefore comes out of
 * the same code the live source runs; the twin only reads fixtures and pages
 * them.
 *
 * A fixture file holds one repository, or several under `repositories`. Each
 * names the repository the way GitHub's listing does: its `owner/repo` name,
 * GitHub's numeric id for it, and the owner that holds it with the owner's
 * id. Documents are filed under the repository's id, as on the live source,
 * and a repository given no id is one whose documents sit in no known
 * repository.
 *
 * Identities are the universe cast's: each actor's `login` is that person's
 * `extra.githubLogin`, and commit git identities carry their cast email, so
 * the login↔email bridge that merges a GitHub identity with the same person's
 * mail identity is exercised end to end.
 */

import {
  commitToDocument,
  discussionToDocument,
  inRepository,
  threadToDocument,
} from "@omnesis/provider-github";
import { loadActiveUniverse, loadSourceFixtureJson } from "@omnesis/providers-synth-common";
import type { repositoryList } from "@omnesis/provider-github";
import type { EdgeDeclaration } from "@omnesis/core";
import type { DocumentInput, ProviderId, SourceId } from "@omnesis/types";

// The provider package exports its normalizer but not the GraphQL/REST
// payload interfaces those functions consume. Reading the shapes back off the
// real signatures keeps the fixtures typed against the live contract — a
// field the provider adds or renames reddens this package's build.
type ThreadNode = Parameters<typeof threadToDocument>[0];
type DiscussionNode = Parameters<typeof discussionToDocument>[0];
type CommitDetail = Parameters<typeof commitToDocument>[0];
type RefKinds = NonNullable<Parameters<typeof threadToDocument>[4]>;
type ThreadKind = RefKinds extends ReadonlyMap<number, infer K> ? K : never;

/** How GitHub's listing identifies a repository and whoever holds it. */
interface RepoIdentity {
  /** `owner/repo`. */
  repo: string;
  /** GitHub's id for the repository. */
  id?: number;
  /** The user or organization holding it, with GitHub's id for them. */
  owner?: { id: number; login: string };
}

interface ThreadsFixture extends RepoIdentity {
  threads: ThreadNode[];
  discussions: DiscussionNode[];
}

interface CommitsFixture extends RepoIdentity {
  commits: CommitDetail[];
}

type FixtureFile<T> = T | { repositories: T[] };
const repositoriesOf = <T>(file: FixtureFile<T>): T[] =>
  "repositories" in (file as object) ? (file as { repositories: T[] }).repositories : [file as T];

/** A repository as the account's listing names it. */
export type RepoRow = Parameters<typeof repositoryList>[0][number];
const repoRow = (fixture: RepoIdentity): RepoRow => ({
  full_name: fixture.repo,
  ...(fixture.id !== undefined ? { id: fixture.id } : {}),
  ...(fixture.owner ? { owner: fixture.owner } : {}),
});

/** Where an entry sits: the repository's name, and GitHub's id for it when it has one. */
interface InRepo {
  repo: string;
  repositoryId?: number;
}

/** One materializable unit of the threads source. */
export type ThreadEntry = InRepo &
  (
    | { kind: "thread"; node: ThreadNode; refKinds?: RefKinds }
    | { kind: "discussion"; node: DiscussionNode; refKinds?: RefKinds }
  );

/** One materializable unit of the commits source. */
export interface CommitEntry extends InRepo {
  detail: CommitDetail;
}

export interface DocContext {
  sourceId: SourceId;
  providerId: ProviderId;
  /** The account's own login, which the real normalizer reads the self flags from. */
  selfLogin?: string;
}

// ---------------------------------------------------------------------------
// Shorthand-reference resolution
// ---------------------------------------------------------------------------

/**
 * `#N` autolinks, as the numbers they name. Issues, PRs and discussions share
 * one number sequence, so the number alone does not say which kind it is —
 * `kindIndex` below supplies that, standing in for the live source's
 * existence-checking GraphQL lookup. Code fences and inline code are stripped
 * first: `#fff` in a CSS snippet is a colour, not a reference.
 */
function collectRefs(texts: readonly string[]): number[] {
  const found = new Set<number>();
  for (const text of texts) {
    const stripped = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
    for (const m of stripped.matchAll(/(?:^|[\s([{])#(\d{1,7})(?![\d\w])/g)) {
      found.add(Number(m[1]));
    }
  }
  return [...found].sort((a, b) => a - b);
}

function threadRefTexts(node: ThreadNode): string[] {
  const texts: string[] = [];
  if (node.body) texts.push(node.body);
  for (const c of node.comments?.nodes ?? []) if (c?.body) texts.push(c.body);
  if (node.__typename === "PullRequest") {
    for (const r of node.reviews?.nodes ?? []) {
      if (!r) continue;
      if (r.body) texts.push(r.body);
      for (const c of r.comments?.nodes ?? []) if (c?.body) texts.push(c.body);
    }
  }
  return texts;
}

function discussionRefTexts(node: DiscussionNode): string[] {
  const texts: string[] = [];
  if (node.body) texts.push(node.body);
  for (const c of node.comments?.nodes ?? []) {
    if (!c) continue;
    if (c.body) texts.push(c.body);
    for (const r of c.replies?.nodes ?? []) if (r?.body) texts.push(r.body);
  }
  return texts;
}

/** Every thread number in the fixture, with the kind its document is filed as. */
function buildKindIndex(fixture: ThreadsFixture): Map<number, ThreadKind> {
  const index = new Map<number, ThreadKind>();
  for (const t of fixture.threads) {
    index.set(t.number, (t.__typename === "PullRequest" ? "pull" : "issues") as ThreadKind);
  }
  for (const d of fixture.discussions) index.set(d.number, "discussions" as ThreadKind);
  return index;
}

/**
 * The subset of `kindIndex` this entry actually references. Passing the whole
 * index would link every thread to every other one — `shorthandLinks` emits
 * every entry of the map it is handed.
 */
function refKindsFor(
  texts: readonly string[],
  ownNumber: number,
  kindIndex: ReadonlyMap<number, ThreadKind>,
): RefKinds | undefined {
  const kinds = new Map<number, ThreadKind>();
  for (const n of collectRefs(texts)) {
    if (n === ownNumber) continue;
    const kind = kindIndex.get(n);
    if (kind) kinds.set(n, kind);
  }
  return kinds.size > 0 ? kinds : undefined;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

let threadCache: { entries: ThreadEntry[]; repos: RepoRow[] } | null = null;
let commitCache: { entries: CommitEntry[]; repos: RepoRow[] } | null = null;

function loadThreads(): { entries: ThreadEntry[]; repos: RepoRow[] } {
  if (threadCache) return threadCache;
  const fixtures = repositoriesOf(
    loadSourceFixtureJson<FixtureFile<ThreadsFixture>>(
      loadActiveUniverse(),
      "github",
      "threads.json",
    ),
  );
  threadCache = {
    repos: fixtures.map(repoRow),
    // Issue, pull-request and discussion numbers are a repository's own, so
    // each repository resolves its `#N` references against itself.
    entries: fixtures.flatMap((fixture) => {
      const kindIndex = buildKindIndex(fixture);
      const where: InRepo = { repo: fixture.repo, repositoryId: fixture.id };
      return [
        ...fixture.threads.map((node): ThreadEntry => ({
          kind: "thread",
          ...where,
          node,
          refKinds: refKindsFor(threadRefTexts(node), node.number, kindIndex),
        })),
        ...fixture.discussions.map((node): ThreadEntry => ({
          kind: "discussion",
          ...where,
          node,
          refKinds: refKindsFor(discussionRefTexts(node), node.number, kindIndex),
        })),
      ];
    }),
  };
  return threadCache;
}

function loadCommits(): { entries: CommitEntry[]; repos: RepoRow[] } {
  if (commitCache) return commitCache;
  const fixtures = repositoriesOf(
    loadSourceFixtureJson<FixtureFile<CommitsFixture>>(
      loadActiveUniverse(),
      "github-commits",
      "commits.json",
    ),
  );
  commitCache = {
    repos: fixtures.map(repoRow),
    entries: fixtures.flatMap((fixture) =>
      fixture.commits.map((detail) => ({
        repo: fixture.repo,
        repositoryId: fixture.id,
        detail,
      })),
    ),
  };
  return commitCache;
}

/**
 * Each repository's threads then its discussions, in fixture order — a stable,
 * deterministic page sequence.
 */
export const loadThreadEntries = (): ThreadEntry[] => loadThreads().entries;
export const loadCommitEntries = (): CommitEntry[] => loadCommits().entries;
/** The repositories each source's fixture holds, as the account's listing names them. */
export const loadThreadRepos = (): RepoRow[] => loadThreads().repos;
export const loadCommitRepos = (): RepoRow[] => loadCommits().repos;

/** Drop the parsed fixtures — testing aid for a universe switch. */
export function resetFixtureCache(): void {
  threadCache = null;
  commitCache = null;
}

// ---------------------------------------------------------------------------
// Document + edge mapping
// ---------------------------------------------------------------------------

export function mapThread(entry: ThreadEntry, ctx: DocContext): DocumentInput {
  const self = { selfLogin: ctx.selfLogin };
  const doc =
    entry.kind === "thread"
      ? threadToDocument(entry.node, entry.repo, ctx.providerId, ctx.sourceId, entry.refKinds, self)
          .doc
      : discussionToDocument(
          entry.node,
          entry.repo,
          ctx.providerId,
          ctx.sourceId,
          entry.refKinds,
          self,
        ).doc;
  return inRepository(doc, entry.repositoryId);
}

export function mapCommit(entry: CommitEntry, ctx: DocContext): DocumentInput {
  return inRepository(
    commitToDocument(entry.detail, entry.repo, ctx.providerId, ctx.sourceId),
    entry.repositoryId,
  );
}

/**
 * A merged PR and the commit it landed as, declared the way the real threads
 * source declares it: an `accompanies` edge into the sibling commits source,
 * which survives link re-extraction (a `references` edge would be wiped by
 * it, so the "Closes #N" refs ride `metadata.extra.links` instead).
 */
export function mapThreadEdges(
  entry: ThreadEntry,
  ctx: DocContext & { commitsSourceId: string },
): EdgeDeclaration[] {
  if (entry.kind !== "thread") return [];
  const normalized = threadToDocument(
    entry.node,
    entry.repo,
    ctx.providerId,
    ctx.sourceId,
    entry.refKinds,
  );
  if (!normalized.mergeCommitSha) return [];
  return [
    {
      from: { kind: "internal", sourceDocumentId: normalized.doc.externalId },
      to: {
        kind: "external",
        sourceId: ctx.commitsSourceId,
        sourceDocumentId: `${entry.repo}/commit/${normalized.mergeCommitSha}`,
      },
      type: "accompanies",
      metadata: { relation: "merge-commit" },
    },
  ];
}
