// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { GithubClient } from "./client.js";
import { FakeGithub } from "./fake-github.js";
import { GithubCommitsSource } from "./commits.js";
import { SNAPSHOT_INTERVAL_MS } from "./threads.js";
import type { DocumentInput } from "@omnesis/types";
import type { SourceConfig } from "@omnesis/core";
import type { SnapshotClaim } from "@omnesis/source-sdk";
import type { GithubCommitsCursor } from "./types.js";

const REPO = "acme/widgets";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_OLD = "d".repeat(40);

function build(
  fake: FakeGithub,
  nowIso = "2026-05-01T00:00:00Z",
  extra: { dataCutoff?: string; selfLogin?: string; sourceConfig?: Partial<SourceConfig> } = {},
) {
  const client = new GithubClient("github_pat_test", {
    fetchImpl: fake.fetchImpl,
    sleep: async () => {},
    now: () => new Date(nowIso).getTime(),
  });
  return new GithubCommitsSource({
    client,
    providerId: ProviderId("github:tester"),
    sourceId: SourceId("github-commits:tester"),
    now: () => new Date(nowIso).getTime(),
    dataCutoff: extra.dataCutoff,
    selfLogin: extra.selfLogin,
    sourceConfig: extra.sourceConfig && { enabled: true, ...extra.sourceConfig },
  });
}

async function runToCompletion(source: GithubCommitsSource, cursor: GithubCommitsCursor | null) {
  const docs: DocumentInput[] = [];
  let presentExternalIds: string[] | undefined;
  let presentClaims: SnapshotClaim[] | undefined;
  let current = cursor;
  for (let i = 0; i < 300; i++) {
    const result = await source.sync(current);
    docs.push(...result.documents);
    if (result.presentExternalIds) presentExternalIds = result.presentExternalIds;
    if (result.presentClaims) presentClaims = result.presentClaims;
    current = result.cursor;
    if (!result.hasMore)
      return {
        docs,
        presentExternalIds,
        presentClaims,
        cursor: current,
        frontier: result.frontier,
        watermark: result.watermark,
      };
  }
  throw new Error("sync did not converge in 300 iterations");
}

function seed(fake: FakeGithub) {
  fake.addRepo(REPO, {
    commits: [
      {
        sha: SHA_A,
        message: "feat(sync): add watermark",
        authorName: "Maya Reeves",
        authorEmail: "maya@example.org",
        authorLogin: "maya-reeves",
        date: "2026-04-01T10:00:00Z",
        files: [{ filename: "src/sync.ts", additions: 10, deletions: 2 }],
        additions: 10,
        deletions: 2,
      },
      {
        sha: SHA_B,
        message: "fix(sync): persist before commit",
        authorName: "Jamie Lopez",
        authorEmail: "jamie@example.org",
        authorLogin: "jlopez-dev",
        date: "2026-04-02T10:00:00Z",
      },
    ],
  });
}

it("dates a full walk from its start, not from the page that ended it", async () => {
  const fake = new FakeGithub();
  seed(fake);
  let clock = Date.parse("2026-05-01T00:00:00Z");
  const now = () => (clock += 60_000);
  const source = new GithubCommitsSource({
    client: new GithubClient("github_pat_test", {
      fetchImpl: fake.fetchImpl,
      sleep: async () => {},
      now,
    }),
    providerId: ProviderId("github:tester"),
    sourceId: SourceId("github-commits:tester"),
    now,
  });
  const first = await source.sync(null);
  const startedAt = first.cursor.cycleStartedAt;
  expect(startedAt).toEqual(expect.any(String));
  const { watermark, cursor } = await runToCompletion(source, first.cursor);
  expect(watermark?.observedAt).toBe(startedAt);
  expect(cursor.cycleStartedAt).toBeUndefined();
});

describe("GithubCommitsSource", () => {
  it("bootstraps every commit with details and a snapshot", async () => {
    const fake = new FakeGithub();
    seed(fake);
    const { docs, presentExternalIds, cursor } = await runToCompletion(build(fake), null);
    expect(docs.map((d) => d.externalId).sort()).toEqual([
      `acme/widgets/commit/${SHA_A}`,
      `acme/widgets/commit/${SHA_B}`,
    ]);
    expect(presentExternalIds).toHaveLength(2);
    const first = docs.find((d) => d.externalId.endsWith(SHA_A))!;
    expect(first.content).toContain("- src/sync.ts (+10 −2)");
    expect(first.metadata.people?.[0].emails).toEqual(["maya@example.org"]);
    expect(first.metadata.people?.[0].lids).toEqual(["github:maya-reeves"]);
    expect(cursor?.repos?.[REPO]?.wm).toBe("2026-04-02T10:00:00Z");
  });

  it("a bootstrap fetches commits before every repository is listed", async () => {
    const fake = new FakeGithub();
    const busy = Array.from({ length: 520 }, (_, i) => ({
      sha: `${i.toString(16).padStart(12, "0")}${"e".repeat(28)}`,
      message: `chore: step ${i}`,
      authorLogin: "maya-reeves",
      authorEmail: "maya@example.org",
      date: new Date(Date.UTC(2026, 2, 1) + i * 60_000).toISOString().replace(".000Z", "Z"),
    }));
    fake.addRepo("acme/alpha", { commits: busy });
    fake.addRepo("acme/beta", {
      commits: [
        {
          sha: SHA_B,
          message: "docs: readme",
          authorLogin: "jlopez-dev",
          date: "2026-04-02T10:00:00Z",
        },
      ],
    });
    const source = build(fake);
    let cursor: GithubCommitsCursor | null = null;
    let docsWhileBetaQueued = 0;
    const docs: DocumentInput[] = [];
    let presentExternalIds: string[] | undefined;
    for (let i = 0; i < 300; i++) {
      const result = await source.sync(cursor);
      docs.push(...result.documents);
      if (result.cursor.discoveryQueue?.includes("acme/beta"))
        docsWhileBetaQueued += result.documents.length;
      if (result.presentExternalIds) presentExternalIds = result.presentExternalIds;
      cursor = result.cursor;
      if (!result.hasMore) break;
    }
    expect(docsWhileBetaQueued).toBeGreaterThan(0);
    expect(new Set(docs.map((d) => d.externalId)).size).toBe(521);
    expect(presentExternalIds).toHaveLength(521);
  });

  it("an unchanged upstream is a no-op", async () => {
    const fake = new FakeGithub();
    seed(fake);
    const { cursor } = await runToCompletion(build(fake), null);
    const second = await runToCompletion(build(fake, "2026-05-01T01:00:00Z"), cursor);
    expect(second.docs).toHaveLength(0);
  });

  it("a new commit arrives incrementally without refetching known ones", async () => {
    const fake = new FakeGithub();
    seed(fake);
    const { cursor } = await runToCompletion(build(fake), null);
    fake.repo(REPO).commits.push({
      sha: "e".repeat(40),
      message: "docs: update readme",
      authorLogin: "maya-reeves",
      authorEmail: "maya@example.org",
      date: "2026-05-01T02:00:00Z",
    });
    fake.requests = [];
    const second = await runToCompletion(build(fake, "2026-05-01T03:00:00Z"), cursor);
    expect(second.docs.map((d) => d.externalId)).toEqual([`acme/widgets/commit/${"e".repeat(40)}`]);
    const detailFetches = fake.requests.filter((r) => /\/commits\/[0-9a-f]+$/.test(r));
    expect(detailFetches).toHaveLength(1);
  });

  it("the snapshot notices a force-pushed commit with an old date and sweeps gone ones", async () => {
    const fake = new FakeGithub();
    seed(fake);
    const { cursor } = await runToCompletion(build(fake), null);

    // A rebase re-parented history: SHA_B disappears, an old-dated commit appears.
    fake.repo(REPO).commits = fake.repo(REPO).commits.filter((c) => c.sha !== SHA_B);
    fake.repo(REPO).commits.push({
      sha: SHA_OLD,
      message: "fix(sync): persist before commit (rebased)",
      authorLogin: "jlopez-dev",
      authorEmail: "jamie@example.org",
      date: "2026-03-30T10:00:00Z", // predates the watermark
    });

    const afterADay = new Date(
      new Date("2026-05-01T00:00:00Z").getTime() + SNAPSHOT_INTERVAL_MS + 1000,
    ).toISOString();
    const second = await runToCompletion(build(fake, afterADay), cursor);
    expect(second.docs.map((d) => d.externalId)).toEqual([`acme/widgets/commit/${SHA_OLD}`]);
    expect(second.presentExternalIds?.sort()).toEqual([
      `acme/widgets/commit/${SHA_A}`,
      `acme/widgets/commit/${SHA_OLD}`,
    ]);
  });

  it("an empty repository answering 409 does not wedge sibling repos", async () => {
    const fake = new FakeGithub();
    seed(fake);
    fake.addRepo("acme/docs", { commitsEmpty409: true });
    const { docs, presentExternalIds } = await runToCompletion(build(fake), null);
    expect(docs.map((d) => d.externalId).sort()).toEqual([
      `acme/widgets/commit/${SHA_A}`,
      `acme/widgets/commit/${SHA_B}`,
    ]);
    // 409 is an empty listing, not an enumeration failure — the snapshot
    // reconcile still runs over the sibling's commits.
    expect(presentExternalIds).toHaveLength(2);
  });

  it("reconciles to zero when a repository's commits are genuinely all gone", async () => {
    const fake = new FakeGithub();
    seed(fake);
    const { presentExternalIds, cursor } = await runToCompletion(build(fake), null);
    expect(presentExternalIds).toHaveLength(2);

    // History rewritten away entirely. A magnitude test would refuse this
    // snapshot forever, and refusing is not a delay: the gateway is told
    // nothing, so it marks nothing and no deadline runs. The walk covered every
    // repository, so it publishes what it found.
    fake.repo(REPO).commits = [];
    const afterADay = new Date(
      new Date("2026-05-01T00:00:00Z").getTime() + SNAPSHOT_INTERVAL_MS + 1000,
    ).toISOString();
    const second = await runToCompletion(build(fake, afterADay), cursor);
    expect(second.presentExternalIds).toEqual([]);
  });

  it("a repository that could not be listed withholds the account snapshot, not its sibling's claim", async () => {
    const fake = new FakeGithub();
    seed(fake);
    fake.addRepo("acme/docs", {
      commits: [
        {
          sha: "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00",
          message: "docs: initial import",
          authorName: "Maya Reeves",
          authorEmail: "maya@example.org",
          date: "2026-04-03T10:00:00Z",
        },
      ],
    });
    const { docs, presentExternalIds, cursor } = await runToCompletion(build(fake), null);
    expect(presentExternalIds).toHaveLength(3);

    // The second repository's grant is revoked mid-cycle. This walk did not
    // look everywhere, and it knows it — the other half of the contract, and
    // the half that stays.
    fake.repo("acme/docs").gone404 = true;
    const afterADay = new Date(
      new Date("2026-05-01T00:00:00Z").getTime() + SNAPSHOT_INTERVAL_MS + 1000,
    ).toISOString();
    const second = await runToCompletion(build(fake, afterADay), cursor);
    expect(second.presentExternalIds).toBeUndefined();
    // The repository that WAS read is still vouched for by name. Without this
    // the revoked grant would suspend deletion detection for every other
    // repository too, for as long as the grant stays revoked.
    expect(second.frontier).toEqual({ gaps: ["acme/docs"] });
    expect(second.cursor.unreadRepos).toBeUndefined();
    expect(second.presentClaims?.map((c) => c.partition)).toEqual([REPO]);
    expect(second.presentClaims?.[0]?.ids.slice().sort()).toEqual(
      [`${REPO}/commit/${SHA_A}`, `${REPO}/commit/${SHA_B}`].sort(),
    );
    // And every document says which repository it is in, or the claim above
    // would name a partition holding nothing.
    expect(new Set(docs.map((d) => d.partitionKey))).toEqual(new Set([REPO, "acme/docs"]));
  });

  it("a repository missing from the listing is not swept on its first absence, and is on its second", async () => {
    // At the listing level a revoked grant looks exactly like a deleted
    // repository, so the first absence withholds the account-wide form — the
    // repository is missing from the list that says what "everything" is, and
    // no per-repository record can carry that. The sibling that was read is
    // still claimed.
    const fake = new FakeGithub();
    seed(fake);
    fake.addRepo("acme/docs", {
      commits: [
        {
          sha: "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00",
          message: "docs: initial import",
          authorName: "Jamie Lopez",
          authorEmail: "jamie@example.org",
          date: "2026-04-03T10:00:00Z",
        },
      ],
    });
    const first = await runToCompletion(build(fake), null);
    expect(first.presentExternalIds).toHaveLength(3);

    // Gone from `/user/repos` entirely — the account listing no longer names
    // it, which is where a revoked grant and a deletion look the same.
    fake.repos.delete("acme/docs");
    const day = (n: number) =>
      new Date(
        new Date("2026-05-01T00:00:00Z").getTime() + n * (SNAPSHOT_INTERVAL_MS + 1000),
      ).toISOString();

    const second = await runToCompletion(build(fake, day(1)), first.cursor);
    expect(second.presentExternalIds, "a first absence may not order a deletion").toBeUndefined();
    expect(second.presentClaims?.map((c) => c.partition)).toEqual([REPO]);

    // Still absent. The two-strike rule has decided it is gone, and says so in
    // the form the cycle is using: an empty claim for a repository that now
    // holds nothing. A cycle that only omitted it from a whole-account snapshot
    // would sweep nothing here, because there is no whole-account snapshot.
    const third = await runToCompletion(build(fake, day(2)), second.cursor);
    expect(third.presentExternalIds).toHaveLength(2);
    expect(third.presentExternalIds).not.toContain(
      "acme/docs/commit/c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00",
    );
  });

  it("a failed listing is recorded as that repository's gap, with the reason", async () => {
    // Leaving the repository merely uncovered would withhold the same way — an
    // unaccounted partition is a gap. What the explicit record adds is why,
    // which is the difference between an operator reading "acme/docs was not
    // read this cycle" and reading the 404 that stopped it. Asserted on the
    // cursor mid-cycle, because the ledger is cleared when the cycle closes.
    const fake = new FakeGithub();
    seed(fake);
    fake.addRepo("acme/docs", { gone404: true });

    const source = build(fake);
    let cursor: GithubCommitsCursor | null = null;
    let gaps: Record<string, string> | undefined;
    for (let i = 0; i < 300; i++) {
      const result = await source.sync(cursor);
      cursor = result.cursor;
      if (cursor.snapshot?.gaps) gaps = cursor.snapshot.gaps;
      if (!result.hasMore) break;
    }

    expect(Object.keys(gaps ?? {})).toEqual(["acme/docs"]);
    expect(gaps?.["acme/docs"]).toContain("acme/docs");
  });

  it("dataCutoff bounds the bootstrap listing and suppresses older commits", async () => {
    const fake = new FakeGithub();
    fake.addRepo(REPO, {
      commits: [
        {
          sha: SHA_OLD,
          message: "chore: ancient history",
          authorLogin: "maya-reeves",
          authorEmail: "maya@example.org",
          date: "2026-01-15T10:00:00Z",
        },
        {
          sha: SHA_A,
          message: "feat(sync): add watermark",
          authorLogin: "maya-reeves",
          authorEmail: "maya@example.org",
          date: "2026-04-01T10:00:00Z",
        },
      ],
    });
    const cutoff = "2026-03-01T00:00:00Z";
    const { docs } = await runToCompletion(
      build(fake, "2026-05-01T00:00:00Z", { dataCutoff: cutoff }),
      null,
    );
    expect(docs.map((d) => d.externalId)).toEqual([`acme/widgets/commit/${SHA_A}`]);
    // The bootstrap (snapshot) listing lane passes since=dataCutoff.
    const listings = fake.requests.filter((r) => r.startsWith("GET /repos/acme/widgets/commits?"));
    expect(listings.length).toBeGreaterThan(0);
    for (const r of listings) expect(decodeURIComponent(r)).toContain(`since=${cutoff}`);
  });
});

describe("GithubCommitsSource commit selection", () => {
  const FORK = "maya-reeves/upstream-tool";
  const MINE = "1".repeat(40);
  const MINE_ON_FEATURE = "2".repeat(40);
  const UPSTREAM = Array.from(
    { length: 30 },
    (_, i) => `${i.toString(16).padStart(2, "0")}${"f".repeat(38)}`,
  );

  /** A fork whose default branch is the upstream project's history plus one of mine. */
  function seedFork(fake: FakeGithub) {
    fake.addRepo(FORK, {
      fork: true,
      commits: [
        ...UPSTREAM.map((sha, i) => ({
          sha,
          message: `upstream change ${i}`,
          authorLogin: "upstream-dev",
          authorEmail: "dev@example.com",
          date: `2026-02-${String((i % 27) + 1).padStart(2, "0")}T10:00:00Z`,
        })),
        {
          sha: MINE,
          message: "fix: carry a local patch",
          authorLogin: "maya-reeves",
          authorEmail: "maya@example.org",
          date: "2026-04-03T10:00:00Z",
        },
        {
          sha: MINE_ON_FEATURE,
          message: "feat: proposal for upstream",
          authorEmail: "maya@example.org",
          date: "2026-04-04T10:00:00Z",
          branches: ["feature/proposal"],
        },
      ],
    });
  }

  const detailFetches = (fake: FakeGithub) =>
    fake.requests.filter((r) => /\/commits\/[0-9a-f]{40}$/.test(r));

  it("an author filter reads only that author's commits, and `me` is this account", async () => {
    const fake = new FakeGithub();
    seedFork(fake);
    const { docs, presentExternalIds } = await runToCompletion(
      build(fake, undefined, {
        selfLogin: "Maya-Reeves",
        sourceConfig: { params: { authors: "me" } },
      }),
      null,
    );
    expect(docs.map((d) => d.externalId)).toEqual([`${FORK}/commit/${MINE}`]);
    expect(presentExternalIds).toEqual([`${FORK}/commit/${MINE}`]);
    // Upstream history is filtered by GitHub, not fetched and dropped here.
    expect(detailFetches(fake)).toHaveLength(1);
    const listings = fake.requests.filter((r) => r.includes(`/repos/${FORK}/commits?`));
    for (const r of listings) expect(r).toContain("author=maya-reeves");
  });

  it("several authors are read one listing each, and a commit matching two is indexed once", async () => {
    const fake = new FakeGithub();
    seedFork(fake);
    const { docs } = await runToCompletion(
      build(fake, undefined, {
        sourceConfig: { params: { authors: "maya-reeves, MAYA@example.org" } },
      }),
      null,
    );
    expect(docs.map((d) => d.externalId)).toEqual([`${FORK}/commit/${MINE}`]);
    expect(detailFetches(fake)).toHaveLength(1);
  });

  it("every branch with an author filter finds my work on a feature branch", async () => {
    const fake = new FakeGithub();
    seedFork(fake);
    const { docs, presentExternalIds, cursor } = await runToCompletion(
      build(fake, undefined, {
        selfLogin: "maya-reeves",
        sourceConfig: { params: { authors: "me, maya@example.org", branches: "all" } },
      }),
      null,
    );
    expect(docs.map((d) => d.externalId).sort()).toEqual([
      `${FORK}/commit/${MINE}`,
      `${FORK}/commit/${MINE_ON_FEATURE}`,
    ]);
    expect(presentExternalIds?.sort()).toEqual([
      `${FORK}/commit/${MINE}`,
      `${FORK}/commit/${MINE_ON_FEATURE}`,
    ]);
    expect(fake.requests).toContain(`GET /repos/${FORK}/branches?per_page=100&page=1`);
    expect(
      fake.requests.some((r) => r.includes("sha=feature%2Fproposal") && r.includes("author=")),
    ).toBe(true);
    // The watermark folds only once every listing of the repository is in.
    expect(cursor?.repos?.[FORK]?.wm).toBe("2026-04-04T10:00:00Z");
    expect(cursor?.lane).toBeUndefined();
  });

  it("a new commit on a feature branch arrives incrementally", async () => {
    const fake = new FakeGithub();
    seedFork(fake);
    const config = { params: { authors: "maya@example.org", branches: "all" } };
    const { cursor } = await runToCompletion(
      build(fake, undefined, { sourceConfig: config }),
      null,
    );
    const NEXT = "3".repeat(40);
    fake.repo(FORK).commits.push({
      sha: NEXT,
      message: "feat: address review",
      authorEmail: "maya@example.org",
      date: "2026-05-01T02:00:00Z",
      branches: ["feature/proposal"],
    });
    const second = await runToCompletion(
      build(fake, "2026-05-01T03:00:00Z", { sourceConfig: config }),
      cursor,
    );
    expect(second.docs.map((d) => d.externalId)).toEqual([`${FORK}/commit/${NEXT}`]);
    expect(second.presentExternalIds).toBeUndefined();
  });

  it("a branch pushed late is listed from its own watermark, not another branch's", async () => {
    const fake = new FakeGithub();
    seedFork(fake);
    const config = { params: { authors: "maya@example.org", branches: "all" } };
    const { cursor } = await runToCompletion(
      build(fake, undefined, { sourceConfig: config }),
      null,
    );
    // Committed on one branch, pushed after a newer commit on another one landed.
    const NEWER = "4".repeat(40);
    const LATE = "5".repeat(40);
    fake.repo(FORK).commits.push({
      sha: NEWER,
      message: "feat: newer work",
      authorEmail: "maya@example.org",
      date: "2026-05-01T10:00:00Z",
      branches: ["feature/proposal"],
    });
    const first = await runToCompletion(
      build(fake, "2026-05-01T11:00:00Z", { sourceConfig: config }),
      cursor,
    );
    expect(first.docs.map((d) => d.externalId)).toEqual([`${FORK}/commit/${NEWER}`]);
    fake.repo(FORK).commits.push({
      sha: LATE,
      message: "feat: committed earlier, pushed later",
      authorEmail: "maya@example.org",
      date: "2026-04-20T09:30:00Z",
      branches: ["feature/late"],
    });
    const second = await runToCompletion(
      build(fake, "2026-05-01T12:00:00Z", { sourceConfig: config }),
      first.cursor,
    );
    expect(second.docs.map((d) => d.externalId)).toEqual([`${FORK}/commit/${LATE}`]);
    expect(second.presentExternalIds).toBeUndefined();
    expect(second.cursor?.repos?.[FORK]?.branchWm).toEqual({
      "feature/late": "2026-04-20T09:30:00Z",
      "feature/proposal": "2026-05-01T10:00:00Z",
      main: "2026-04-03T10:00:00Z",
    });
  });

  it("a branch deleted mid-walk is an empty listing, not an unread repository", async () => {
    const fake = new FakeGithub();
    seedFork(fake);
    const DOOMED = "6".repeat(40);
    fake.repo(FORK).commits.push({
      sha: DOOMED,
      message: "wip: abandoned",
      authorEmail: "maya@example.org",
      date: "2026-04-05T10:00:00Z",
      branches: ["wip/abandoned"],
    });
    const config = { params: { authors: "maya@example.org", branches: "all" } };
    const source = build(fake, undefined, { sourceConfig: config });
    let current: GithubCommitsCursor | null = null;
    // Step until the lane has resolved its listings (and read the first),
    // then delete a branch it has not reached yet.
    for (let i = 0; i < 20 && !current?.lane?.queries; i++) {
      current = (await source.sync(current)).cursor;
    }
    expect(current?.lane?.queries?.map((q) => q.branch)).toEqual([
      "feature/proposal",
      "main",
      "wip/abandoned",
    ]);
    fake.repo(FORK).commits = fake.repo(FORK).commits.filter((c) => c.sha !== DOOMED);
    const rest = await runToCompletion(source, current);
    expect(rest.presentClaims).toBeUndefined();
    expect(rest.presentExternalIds?.sort()).toEqual([
      `${FORK}/commit/${MINE}`,
      `${FORK}/commit/${MINE_ON_FEATURE}`,
    ]);
  });

  it("a legacy render lane re-reads from the first listing without changing identities", async () => {
    const fake = new FakeGithub();
    const many = Array.from({ length: 150 }, (_, i) => ({
      sha: `${i.toString(16).padStart(4, "0")}${"9".repeat(36)}`,
      message: `change ${i}`,
      authorEmail: "maya@example.org",
      date: `2026-03-${String((i % 28) + 1).padStart(2, "0")}T10:00:00Z`,
    }));
    fake.addRepo(REPO, { commits: many });
    const legacy: GithubCommitsCursor = {
      snapshotMode: true,
      snapshotRepos: [REPO],
      discoveryQueue: [],
      lane: { repo: REPO, page: 2 },
    };
    const { cursor } = await runToCompletion(build(fake), legacy);
    expect(cursor?.lane).toBeUndefined();
    const listings = fake.requests.filter((r) => r.startsWith(`GET /repos/${REPO}/commits?`));
    expect(listings).toEqual([
      `GET /repos/${REPO}/commits?per_page=100&page=1`,
      `GET /repos/${REPO}/commits?per_page=100&page=2`,
    ]);
  });

  it("narrowing the selection sweeps at once, and widening it finds older history at once", async () => {
    const fake = new FakeGithub();
    seed(fake);
    const { cursor } = await runToCompletion(build(fake), null);

    // Well inside the snapshot interval: only the selection change makes it a snapshot.
    const narrowed = await runToCompletion(
      build(fake, "2026-05-01T01:00:00Z", { sourceConfig: { params: { authors: "jlopez-dev" } } }),
      cursor,
    );
    // A changed selection re-reads what it keeps, once.
    expect(narrowed.docs.map((d) => d.externalId)).toEqual([`acme/widgets/commit/${SHA_B}`]);
    expect(narrowed.presentExternalIds).toEqual([`acme/widgets/commit/${SHA_B}`]);
    expect(narrowed.cursor?.selection).toEqual({ authors: ["jlopez-dev"] });

    // The same selection again is an ordinary incremental cycle.
    const steady = await runToCompletion(
      build(fake, "2026-05-01T02:00:00Z", { sourceConfig: { params: { authors: "jlopez-dev" } } }),
      narrowed.cursor,
    );
    expect(steady.presentExternalIds).toBeUndefined();
    expect(steady.docs).toHaveLength(0);

    // Back to every author: a snapshot that fetches SHA_A again, because the
    // sweep removed it, and finds SHA_C, which predates every watermark.
    const SHA_C = "c".repeat(40);
    fake.repo(REPO).commits.push({
      sha: SHA_C,
      message: "chore: older work",
      authorLogin: "maya-reeves",
      authorEmail: "maya@example.org",
      date: "2026-03-01T10:00:00Z",
    });
    const widened = await runToCompletion(build(fake, "2026-05-01T03:00:00Z"), steady.cursor);
    expect(widened.docs.map((d) => d.externalId).sort()).toEqual([
      `acme/widgets/commit/${SHA_A}`,
      `acme/widgets/commit/${SHA_B}`,
      `acme/widgets/commit/${SHA_C}`,
    ]);
    expect(widened.presentExternalIds).toHaveLength(3);
    expect(widened.cursor?.selection).toBeUndefined();
  });

  it("a cursor written before commit selection existed starts no extra snapshot", async () => {
    const fake = new FakeGithub();
    seed(fake);
    const { cursor } = await runToCompletion(build(fake), null);
    expect(cursor?.selection).toBeUndefined();
    const next = await runToCompletion(
      build(fake, "2026-05-01T01:00:00Z", { sourceConfig: { params: { branches: "default" } } }),
      cursor,
    );
    expect(next.presentExternalIds).toBeUndefined();
  });

  it("an author filter with no valid entry fails the sync instead of reading everyone", async () => {
    const fake = new FakeGithub();
    seed(fake);
    await expect(
      build(fake, undefined, { sourceConfig: { params: { authors: "not a login!" } } }).sync(null),
    ).rejects.toThrow(/no valid login or email/);
  });
});
