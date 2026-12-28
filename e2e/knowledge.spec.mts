// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "../packages/collector/src/e2e/synth-env.js";
import Database from "better-sqlite3";
import { test, expect, type Page } from "@playwright/test";
import { SyntheticE2EHarness } from "../packages/collector/src/e2e/synth-harness.js";
import {
  createOpenLoop,
  appendOpenLoopLedger,
} from "../packages/gateway/src/brain/storage/open-loops.js";
import { createObservation } from "../packages/gateway/src/brain/storage/observations.js";
import {
  recordSettledCognitionRun,
  enqueueCognitionRun,
} from "../packages/gateway/src/brain/storage/run-queue.js";
import { saveKnowledgeNode } from "../packages/gateway/src/brain/knowledge/storage.js";
import { readKnowledgeOwner } from "../packages/gateway/src/brain/knowledge/owner-adapters.js";
import {
  enqueueKnowledgeWork,
  createKnowledgeBatch,
  setKnowledgeFrontierOutcome,
  finishKnowledgeBatch,
} from "../packages/gateway/src/brain/knowledge/work.js";

// This spec owns its experimental gateway; the shared portal gateway stays stable.
let harness: SyntheticE2EHarness;
const route = "/portal/debug/brain/knowledge";
test.beforeEach(async () => {
  test.setTimeout(180_000);
  harness = new SyntheticE2EHarness({ gatewayMode: "synthetic-experimental" });
  await harness.start();
  for (const feature of ["brain", "tasks"] as const) {
    const response = await fetch(`${harness.gatewayUrl}/admin/lab/${feature}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${harness.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(response.ok).toBe(true);
  }
});
test.afterEach(async () => {
  await harness?.destroy();
});
const url = (path: string) => `${harness.gatewayUrl}${path}`;
const token = () => harness.apiKey;

async function openOutcomeActivity(page: Page) {
  await expect(page.locator(".kn-loop-activity")).toBeVisible();
}

test("knowledge library, readable page, evidence, history and mobile navigation", async ({
  page,
  request,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(url(`/portal/?token=${encodeURIComponent(token())}`));
  await expect(page.locator("nav.sidebar-nav")).toBeVisible();
  await page.goto(url(route));
  await expect(page.getByText("Your knowledge starts here", { exact: true })).toBeVisible();
  await page.screenshot({
    path: info.outputPath("knowledge-empty.png"),
    fullPage: true,
    animations: "disabled",
  });

  const descriptors = await request.get(url("/admin/source-descriptors"), {
    headers: { Authorization: `Bearer ${token()}` },
  });
  const registeredSource = (await descriptors.json()).items.find(
    (item: { icon?: { imageDataUri?: string } }) => item.icon?.imageDataUri,
  );
  expect(registeredSource).toBeTruthy();
  const response = await request.post(url("/documents"), {
    headers: { Authorization: `Bearer ${token()}` },
    data: {
      documents: [
        {
          providerId: "fixture",
          sourceId: `${registeredSource.id}:knowledge-browser`,
          externalId: "workshop-plan",
          title: "Workshop planning note",
          content: "The workshop begins at ten. Bring paper and pencils.",
          contentHash: "knowledge-browser-v1",
          // The source chosen above may be the browser's web source, whose
          // pages the gateway accepts only with an address.
          metadata: { sourceUrl: "https://workshop.example.org/plan" },
          sourceCreatedAt: "2026-01-01T00:00:00Z",
          sourceUpdatedAt: "2026-01-01T00:00:00Z",
        },
      ],
    },
  });
  expect(response.ok()).toBe(true);
  const db = new Database(harness.getDbPath());
  let documentId: string;
  try {
    db.pragma("foreign_keys=ON");
    db.transaction(() => {
      documentId = db
        .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id=?")
        .get("workshop-plan")!.id;
      const ref = `source:${documentId}`;
      saveKnowledgeNode(
        db,
        {
          id: "browser-supplies",
          kind: "wiki",
          title: "Workshop supplies",
          expectedRevision: 0,
          markdown: `<claim id="opening" refs="${ref}">Paper and pencils are workshop supplies.</claim>\n\n<img src="missing-fixture-image" onerror="window.knowledgeXss = true">`,
          inputVersions: { [ref]: "knowledge-browser-v1" },
        },
        Date.now(),
      );
      createOpenLoop(
        db,
        {
          id: "browser-materials",
          createdByRun: "browser-fixture",
          title: "Prepare workshop materials",
          description: "Gather paper and pencils for the workshop.",
          confidence: 0.9,
          importance: 0.5,
        },
        Date.now(),
      );
      saveKnowledgeNode(
        db,
        {
          id: "browser-materials",
          ownerId: "browser-materials",
          kind: "loop",
          title: "Prepare workshop materials",
          canonicalFields: readKnowledgeOwner(db, "loop", "browser-materials").canonicalFields,
          expectedRevision: 0,
          markdown: `<claim id="outcome" refs="${ref}">Gather paper and pencils for the workshop.</claim>`,
          inputVersions: { [ref]: "knowledge-browser-v1" },
        },
        Date.now(),
      );
      saveKnowledgeNode(
        db,
        {
          id: "browser-context",
          kind: "wiki",
          title: "Workshop context",
          expectedRevision: 0,
          markdown: "# Workshop context\n\nThis page has no retained claims.",
          inputVersions: {},
        },
        Date.now(),
      );
      const node = {
        id: "browser-workshop",
        kind: "wiki" as const,
        title: "Paper workshop",
        expectedRevision: 0,
        markdown: `# Paper workshop\n\n<claim id="time" refs="${ref}">The workshop begins at ten.</claim>`,
        inputVersions: { [ref]: "knowledge-browser-v1" },
      };
      saveKnowledgeNode(db, node, Date.now());
      saveKnowledgeNode(
        db,
        {
          ...node,
          expectedRevision: 1,
          markdown: `${node.markdown}\n\n## Preparation\n\n<claim id="materials" refs="${ref}">Bring paper and <claim id="pencils" refs="${ref}">pencils</claim>.</claim>\n\nRead [Opening time](wiki:browser-workshop#claim:time). See [Workshop supplies](wiki:browser-supplies), [Opening](wiki:browser-supplies#claim:opening), and [State](loop:browser-materials#field:state). Read the [Source note](${ref}).\n\n<claim id="planning" refs="wiki:browser-supplies loop:browser-materials">Workshop supplies provide context for preparing the materials.</claim>`,
          inputVersions: {
            ...node.inputVersions,
            "wiki:browser-supplies": 1,
            "loop:browser-materials": 1,
          },
          claims: [
            {
              id: "planning",
              relations: {
                "wiki:browser-supplies": "context",
                "loop:browser-materials": "depends_on",
              },
            },
          ],
        },
        Date.now() + 1,
      );
      saveKnowledgeNode(
        db,
        {
          id: "browser-root",
          kind: "root",
          title: "Current focus",
          expectedRevision: 0,
          markdown:
            '<claim id="focus" refs="wiki:browser-workshop">A paper workshop is being prepared.</claim>',
          inputVersions: { "wiki:browser-workshop": 2 },
        },
        Date.now() + 2,
      );
      const now = Date.now();
      const completed = enqueueKnowledgeWork(
        db,
        {
          id: "browser-source-work",
          subjectKind: "source",
          subjectId: documentId,
          reason: "change",
          inputRevision: "knowledge-browser-v1",
          tier: "immediate",
          dueAt: now,
        },
        now,
      );
      createKnowledgeBatch(
        db,
        {
          id: "browser-completed",
          runId: "browser-completed-run",
          tier: "immediate",
          work: [completed],
          regionNodeIds: [],
          frontier: [
            {
              nodeId: `source:${documentId}`,
              inputFingerprint: "browser-source-v1",
              inputVersions: { [`source:${documentId}`]: "knowledge-browser-v1" },
              depth: 0,
            },
          ],
        },
        now,
      );
      setKnowledgeFrontierOutcome(
        db,
        {
          batchId: "browser-completed",
          nodeId: `source:${documentId}`,
          inputFingerprint: "browser-source-v1",
          status: "skipped",
        },
        now,
      );
      finishKnowledgeBatch(db, "browser-completed", now);
      const pending = enqueueKnowledgeWork(
        db,
        {
          id: "browser-page-work",
          subjectKind: "node",
          subjectId: "browser-workshop",
          reason: "review",
          inputRevision: "2",
          tier: "soon",
          dueAt: now,
        },
        now,
      );
      createKnowledgeBatch(
        db,
        {
          id: "browser-pending",
          runId: "browser-pending-run",
          tier: "soon",
          work: [pending],
          regionNodeIds: ["browser-workshop"],
          frontier: [
            {
              nodeId: "browser-workshop",
              inputFingerprint: "browser-page-v2",
              inputVersions: { "node:browser-workshop": 2 },
              depth: 0,
            },
          ],
        },
        now,
      );
      enqueueKnowledgeWork(
        db,
        {
          id: "browser-upcoming",
          subjectKind: "node",
          subjectId: "browser-root",
          reason: "root",
          inputRevision: "1",
          tier: "routine",
          dueAt: now + 6 * 3600000,
        },
        now,
      );
    }).immediate();
  } finally {
    db.close();
  }
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Knowledge pages" })).toContainText(
    "Workshop supplies",
  );
  await expect(page.locator(".kn-home")).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("knowledge-desktop-library.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.goto(url("/portal/debug/brain/maintenance"));
  await expect(page.getByRole("region", { name: "Maintenance batches" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Maintenance batch list" })
    .locator('a[href$="/browser-pending"]')
    .click();
  await expect(page).toHaveURL(/maintenance\/browser-pending$/);
  await page.reload();
  await expect(page.locator(".kn-batch-detail")).toContainText("Paper workshop");
  await page.screenshot({
    path: info.outputPath("knowledge-maintenance.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByRole("navigation", { name: "Maintenance batch list" })
    .locator('a[href$="/browser-completed"]')
    .click();
  await page.screenshot({
    path: info.outputPath("knowledge-maintenance-completed.png"),
    fullPage: true,
    animations: "disabled",
  });
  await expect(page.locator(".km-batch-list")).toBeVisible();
  await expect(page.locator(".km-batch-row")).toHaveCount(2);
  await expect(page.locator(".km-live-summary")).toContainText("assigned to batches");
  await page.getByRole("button", { name: /^Pending inputs/ }).click();
  await expect(page.getByRole("region", { name: "Pending work" })).toBeVisible();
  await expect(page.locator(".km-queue")).toContainText("assigned to batches");
  await expect(page.locator(".kn-run-list")).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("knowledge-upcoming-work.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Batches", exact: true }).click();
  await page.getByRole("button", { name: /^History/ }).click();
  await expect(page.locator(".km-batch-row")).toHaveCount(1);
  await page.getByRole("button", { name: /^Active/ }).click();
  await expect(page.locator(".km-batch-row")).toHaveCount(1);
  await page.goto(url(route));
  const search = page.getByRole("searchbox", { name: "Search entries" });
  await search.fill("no-such-subject");
  await expect(page.getByText("No matching entries", { exact: true })).toBeVisible();
  await search.fill("workshop");
  await expect(page.locator(".kn-card-list")).toContainText("Prepare workshop materials");
  await page.evaluate(() => {
    (window as Window & { libraryNavigationSentinel?: string }).libraryNavigationSentinel =
      "preserved";
  });
  const libraryRequests: string[] = [];
  let loopReads = 0;
  const trackLibraryRequests = (request: import("@playwright/test").Request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/admin/brain/loops/browser-materials") loopReads++;
    if (path === "/admin/brain/knowledge/library" || path === "/admin/brain/knowledge/status")
      libraryRequests.push(request.url());
  };
  page.on("request", trackLibraryRequests);
  const library = page.getByRole("navigation", { name: "Knowledge pages" });
  await library.getByRole("link", { name: /Prepare workshop materials/ }).click();
  await expect(page).toHaveURL(
    (value) =>
      value.pathname.endsWith("/knowledge/browser-materials") &&
      value.searchParams.get("entryKind") === "loop" &&
      !value.searchParams.has("kind"),
  );
  await expect(page.getByRole("region", { name: "Loop details" })).toBeVisible();
  await expect(page.locator(".kn-reader .kn-loop-context")).toHaveCount(1);
  await expect(page.locator(".kn-reading-pane > .kn-loop-context")).toHaveCount(0);
  await openOutcomeActivity(page);
  await expect(page.locator(".kn-loop-activity")).toBeVisible();
  await expect(page.locator(".kn-loop-activity details")).toHaveCount(0);
  await expect(page.locator(".kn-loop-activity")).toContainText("Confidence");
  expect(loopReads).toBe(1);
  await page.getByRole("button", { name: "Raw", exact: true }).click();
  await expect(page.locator(".kn-raw-content")).toContainText('<claim id="outcome"');
  await openOutcomeActivity(page);
  await expect(page.locator(".kn-loop-activity")).toBeVisible();
  await page.getByRole("button", { name: "Markdown", exact: true }).click();

  await expect(page.locator('option[value="current"]')).toHaveText(
    "Up to date with linked evidence",
  );
  await expect(search).toHaveValue("workshop");
  await expect(page.getByRole("combobox", { name: "Knowledge type" })).toHaveValue("");
  await expect(library).toContainText("Workshop supplies");
  await library.locator('a[href="/portal/debug/brain/knowledge/browser-supplies"]').click();
  await expect(page.locator(".kn-reader")).toContainText(
    "Paper and pencils are workshop supplies.",
  );
  await page.goBack();
  await expect(page).toHaveURL(
    (value) =>
      value.pathname.endsWith("/knowledge/browser-materials") &&
      value.searchParams.get("entryKind") === "loop" &&
      !value.searchParams.has("kind"),
  );
  await expect(page.getByRole("region", { name: "Loop details" })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/knowledge\/browser-supplies$/);
  await expect(page.locator(".kn-reader")).toContainText(
    "Paper and pencils are workshop supplies.",
  );
  await expect(search).toHaveValue("workshop");
  expect(
    await page.evaluate(
      () => (window as Window & { libraryNavigationSentinel?: string }).libraryNavigationSentinel,
    ),
  ).toBe("preserved");
  expect(libraryRequests).toEqual([]);
  page.off("request", trackLibraryRequests);
  await search.fill("Paper workshop");
  await page
    .getByRole("link", { name: /Paper workshop/ })
    .first()
    .click();
  await expect(page).toHaveURL(/knowledge\/browser-workshop/);
  await expect(page.getByRole("heading", { name: "Preparation", exact: true })).toBeVisible();
  await expect(page.locator(".kn-reader")).toContainText("Bring paper and pencils.");
  await expect(page.getByRole("heading", { name: "Connected pages", exact: true })).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("knowledge-desktop-reader.png"),
    fullPage: true,
    animations: "disabled",
  });
  await expect(
    page.locator('.kn-prose a[href*="browser-supplies"] svg.kn-link-icon--wiki').first(),
  ).toBeVisible();
  await expect(
    page.locator('.kn-prose a[href*="browser-materials"] svg.kn-link-icon--loop'),
  ).toBeVisible();
  await expect(
    page.locator('.kn-prose a[href^="/portal/doc/"] img.kn-link-icon--source'),
  ).toBeVisible();

  await page.getByRole("button", { name: "Raw", exact: true }).click();
  await expect(page.locator(".kn-raw-content")).toContainText('<claim id="pencils"');
  await expect(page.locator(".kn-raw-content claim")).toHaveCount(0);
  await expect(page.locator(".kn-claim-span")).toHaveCount(0);
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  const nestedClaim = page.getByRole("button", { name: "Inspect claim 3", exact: true });
  await page.locator(".kn-claim-reader").evaluate((element) => {
    element.style.width = "180px";
  });
  for (const tail of await page.locator(".kn-claim-tail").all()) {
    expect(
      await tail.evaluate((element) => {
        const text = document.createRange();
        text.selectNodeContents(element.firstElementChild!);
        const lastLine = [...text.getClientRects()].at(-1)!;
        return [...element.querySelectorAll("button")].every(
          (button) => Math.abs(button.getBoundingClientRect().top - lastLine.top) < 16,
        );
      }),
    ).toBe(true);
  }
  await page.screenshot({ path: info.outputPath("claim-indicators-narrow.png"), fullPage: true });
  await page.locator(".kn-claim-reader").evaluate((element) => {
    element.style.width = "";
  });

  await expect(page.locator(".kn-claim-span--active")).toHaveCount(0);
  await page.locator(".kn-prose").getByText("pencils", { exact: true }).hover();
  await expect(page.getByRole("dialog", { name: "Claim details", exact: true })).toHaveCount(0);
  await expect(page.locator(".kn-claim-span--active")).toHaveCount(0);
  await nestedClaim.hover();
  const preview = page.getByRole("dialog", { name: "Claim details", exact: true });
  await expect(preview).toContainText("Claim pencils");
  await expect(page.locator(".kn-claim-span--active")).toHaveCount(1);
  await expect(preview).toContainText("Within claim");
  await expect(preview).toContainText("References from this claim (1)");
  await expect(preview).not.toContainText("source:");
  await expect(preview).toContainText("References to this page");
  await expect(preview).toContainText("Current focus");
  const previewSource = preview.getByRole("link", { name: "Workshop planning note", exact: true });
  await expect(previewSource).toHaveAttribute(
    "href",
    `/portal/doc/${encodeURIComponent(documentId!)}`,
  );
  await expect(previewSource.locator("img.kn-link-icon--source")).toBeVisible();
  await previewSource.hover();
  await expect(page.locator(".kn-claim-span--active")).toHaveCount(1);
  const previewConsumer = preview.getByRole("link", { name: "Current focus", exact: true });
  await expect(previewConsumer).toHaveAttribute(
    "href",
    "/portal/debug/brain/knowledge/browser-root?claim=focus",
  );
  await preview.hover();
  await expect(preview).toBeVisible();
  await page.screenshot({ path: info.outputPath("claim-preview.png"), fullPage: true });
  await previewSource.click();
  await expect(page).toHaveURL(new RegExp(`/portal/doc/${documentId}`));
  await page.goBack();
  await nestedClaim.hover();
  await previewConsumer.click();
  await expect(page).toHaveURL(/knowledge\/browser-root\?claim=focus$/);
  await expect(preview).toContainText("A paper workshop is being prepared.");
  await page.goBack();
  await nestedClaim.hover();
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await nestedClaim.focus();
  await page.mouse.move(0, 0);
  await expect(preview).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(previewSource).toBeFocused();
  await expect(preview).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(nestedClaim).toBeFocused();
  await page.getByRole("button", { name: "Inspect claim 3", exact: true }).click();
  await expect(preview).toContainText("Claim pencils");
  await expect(page.locator(".kn-prose")).toBeVisible();
  await expect(page.locator(".kn-connections")).toHaveCount(0);

  await page.screenshot({
    path: info.outputPath("knowledge-nested-claim.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Inspect claim 2", exact: true }).focus();
  await expect(preview).toContainText("Claim materials");
  await expect(preview).toContainText("Bring paper and pencils.");
  await page.keyboard.press("Escape");
  await page
    .locator(".kn-prose")
    .getByRole("link", { name: "Workshop supplies", exact: true })
    .click();
  await expect(page).toHaveURL(/knowledge\/browser-supplies$/);
  await expect(page.locator(".kn-reader")).toContainText(
    "Paper and pencils are workshop supplies.",
  );
  await expect(page.locator(".kn-reader [onerror]")).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as Window & { knowledgeXss?: boolean }).knowledgeXss),
  ).toBeUndefined();
  await page.goBack();
  await page.locator(".kn-prose").getByRole("link", { name: "Opening time", exact: true }).click();
  await expect(page).toHaveURL(/browser-workshop\?claim=time$/);
  await expect(preview).toContainText("The workshop begins at ten.");
  await expect(page.getByRole("button", { name: "Inspect claim 1", exact: true })).toBeFocused();
  await expect(page.locator(".kn-prose")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator(".kn-prose").getByRole("link", { name: "Opening", exact: true }).click();
  await expect(page).toHaveURL(/browser-supplies\?claim=opening$/);
  await expect(preview).toContainText("Paper and pencils are workshop supplies.");
  await expect(page.getByRole("button", { name: "Inspect claim 1", exact: true })).toBeFocused();
  await page.goBack();
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await page.locator(".kn-prose").getByRole("link", { name: "State", exact: true }).click();
  await expect(page).toHaveURL(/browser-materials\?kind=loop&field=state$/);
  await expect(page.getByRole("region", { name: "Referenced field" })).toContainText('"open"');
  await page.screenshot({
    path: info.outputPath("knowledge-field-reference.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.goBack();
  await page.getByRole("button", { name: "Connections", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Connections", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Filter connections by claim" })).toHaveCount(0);
  await expect(page.locator(".kn-selected-claim, .kn-connection-claims")).toHaveCount(0);
  const sourceReferences = page.locator('.kn-connection-reference:has(a[href^="/portal/doc/"])');
  await expect(sourceReferences).toHaveCount(1);
  await expect(sourceReferences.locator("a")).toHaveCount(1);
  await expect(sourceReferences.locator("p, details")).toHaveCount(0);
  await expect(page.locator(".kn-reader")).toContainText("Workshop supplies");
  await expect(page.locator(".kn-reader")).toContainText("Prepare workshop materials");
  await expect(page.locator(".kn-connections svg.kn-link-icon--loop").first()).toBeVisible();
  await expect(page.locator(".kn-connections svg.kn-link-icon--wiki").first()).toBeVisible();
  await page.screenshot({
    path: info.outputPath("knowledge-connections.png"),
    fullPage: true,
    animations: "disabled",
  });
  await expect(page.getByRole("button", { name: /^Evidence/ })).toHaveCount(0);
  const source = page.getByRole("link", { name: /Workshop planning note/ });
  await expect(source).toHaveCount(1);
  await expect(source.locator("img.kn-link-icon--source")).toBeVisible();
  await expect(source.locator("img.kn-link-icon--source")).toHaveJSProperty("complete", true);
  expect(
    await source
      .locator("img.kn-link-icon--source")
      .evaluate((image: HTMLImageElement) => image.naturalWidth),
  ).toBeGreaterThan(0);
  await expect(source).toHaveAttribute("href", `/portal/doc/${encodeURIComponent(documentId!)}`);
  await page.screenshot({
    path: info.outputPath("knowledge-relationships-sources.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.screenshot({
    path: info.outputPath("knowledge-relationships-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await source.click();
  await expect(page).toHaveURL(new RegExp(`/portal/doc/${documentId}`));
  await expect(
    page.getByRole("heading", { name: "Workshop planning note", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByText(/Edit 1|Version 1|Revision 1/).first()).toBeVisible();
  // Maintenance can append physical revisions; the authored versions retain their own diff.
  await expect(page.locator(".kn-timeline .kn-revision h4")).toContainText([
    "Version 2",
    "Version 1",
  ]);
  await expect(page.locator(".kn-timeline details")).toHaveCount(0);
  const authoredRevision = page.locator(".kn-revision").filter({
    has: page.getByRole("heading", { name: "Version 2", exact: true }),
  });
  await expect(authoredRevision.getByRole("table", { name: "Changes in version 2" })).toBeVisible();
  await expect(authoredRevision.locator(".privacy-policy-diff-row--add").first()).toBeVisible();
  await expect(authoredRevision.locator(".privacy-policy-diff-row--same").first()).toBeVisible();
  await expect(authoredRevision.getByRole("table", { name: "Changes in version 2" })).toContainText(
    "Bring paper and",
  );
  await expect(
    authoredRevision
      .locator(".privacy-policy-diff-row--same")
      .filter({
        hasText: "The workshop begins at ten.",
      })
      .first(),
  ).toBeVisible();
  await expect(page.locator(".kn-timeline details")).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("knowledge-history.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await expect(page.locator(".kn-reader-body details")).toHaveCount(0);
  await expect(page.locator(".kn-reader-body pre")).toHaveCount(2);
  await expect(page.getByText("Tagged Markdown", { exact: true })).toHaveCount(0);
  for (const block of await page.locator(".kn-reader-body pre").all())
    await expect(block).toBeVisible();
  await page.screenshot({
    path: info.outputPath("knowledge-advanced.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const navigation = page.getByRole("button", { name: "Open navigation", exact: true });
  await expect(navigation).toBeVisible();
  await navigation.click();
  await expect(page.getByRole("button", { name: "Close navigation", exact: true })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(navigation).toBeFocused();
  await expect(navigation).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("link", { name: "Close document" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({
    path: info.outputPath("knowledge-mobile-reader.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Inspect claim 3", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(preview).toContainText("Claim pencils");
  await expect(page.locator(".kn-prose")).toBeVisible();

  await page.screenshot({
    path: info.outputPath("knowledge-nested-claim-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Connections", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Filter connections by claim" })).toHaveCount(0);
  await expect(page.locator(".kn-connections")).toContainText("Workshop supplies");
  await expect(sourceReferences).toHaveCount(1);
  await expect(sourceReferences.locator("a")).toHaveCount(1);
  await expect(sourceReferences.locator("p, details")).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("knowledge-connections-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("link", { name: "Close document" }).click();
  await expect(page.getByRole("searchbox", { name: "Search entries" })).toBeVisible();
  await page.screenshot({
    path: info.outputPath("knowledge-mobile-library.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.goto(url(`${route}/browser-context?claim=removed`));
  await expect(page.locator(".kn-claim-missing")).toContainText(
    "The referenced claim is not present in this version of the page.",
  );
  await page.screenshot({
    path: info.outputPath("knowledge-missing-claim.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect(errors).toEqual([]);
});

test("knowledge network failure offers a working retry", async ({ page }, info) => {
  await page.goto(url(`/portal/?token=${encodeURIComponent(token())}`));
  await expect(page.locator("nav.sidebar-nav")).toBeVisible();
  await page.route("**/admin/brain/knowledge/library?*", (request) => request.abort());
  await page.goto(url(route));
  await expect(page.getByText("Knowledge could not be loaded", { exact: true })).toBeVisible();
  await page.screenshot({
    path: info.outputPath("knowledge-error.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.unroute("**/admin/brain/knowledge/library?*");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("searchbox", { name: "Search entries" })).toBeVisible();
  await expect(page.getByText("Knowledge could not be loaded", { exact: true })).toHaveCount(0);
});

test("brain navigation remains usable across its existing sections", async ({ page }, info) => {
  const watchOptIn = await fetch(`${harness.gatewayUrl}/admin/lab/watches`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${harness.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  expect(watchOptIn.ok).toBe(true);
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(url(`/portal/?token=${encodeURIComponent(token())}`));
  await expect(page.locator("nav.sidebar-nav")).toBeVisible();
  for (const section of ["overview", "runs", "notes", "memory", "calibration", "bootstrap"]) {
    await page.goto(url(`/portal/debug/brain/${section}`));
    await expect(page.locator(".cognition-content")).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Debug areas" }).getByRole("link"),
    ).toHaveText(["Health", "Metrics", "Jobs", "Watch runtime", "Tables", "SQL", "Graph", "Brain"]);
    await expect(
      page
        .getByRole("navigation", { name: "Debug areas" })
        .getByRole("link", { name: "Brain", exact: true }),
    ).toHaveCount(1);
    await expect(
      page
        .getByRole("navigation", { name: "Debug areas" })
        .getByRole("link", { name: "Knowledge", exact: true }),
    ).toHaveCount(0);
    if (section === "overview") {
      await expect(page).toHaveURL(/brain\/overview$/);
      await expect(
        page.getByRole("heading", { name: "Brain overview", exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("status", { name: "Live Brain status" })).toBeVisible();
    }
    if (section === "runs") {
      await expect(page).toHaveURL(/brain\/runs$/);
      await expect(page.getByRole("region", { name: "Agent health and spend" })).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Token breakdown", exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Brain views" })).toBeHidden();
    }
    if (section === "memory" || section === "notes") {
      await expect(
        page.getByRole("heading", { name: "Behavioral notes", exact: true }),
      ).toBeVisible();
      await page.getByText("Browse Brain", { exact: true }).click();
      await expect(
        page
          .getByRole("navigation", { name: "Brain views" })
          .getByRole("link", { name: "Behavioral notes", exact: true }),
      ).toHaveAttribute("aria-current", "page");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("navigation", { name: "Brain views" })).toBeHidden();
      await expect(page.getByText("Consolidation store", { exact: true })).toHaveCount(0);
    }

    await expect
      .poll(() => page.locator(".debug-workspace").evaluate((el) => getComputedStyle(el).width))
      .not.toBe("auto");
    await expect
      .poll(() => page.locator("body").evaluate((el) => getComputedStyle(el).fontFamily))
      .not.toContain("Times New Roman");
    await expect
      .soft(
        page.locator(".cognition-content").getByText(/^Loading/),
        `${section} should finish loading`,
      )
      .toHaveCount(0);
    await page.screenshot({
      path: info.outputPath(`brain-${section}-desktop.png`),
      fullPage: true,
      animations: "disabled",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    expect
      .soft(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `${section} should fit the mobile viewport`,
      )
      .toBe(true);
    await page.screenshot({
      path: info.outputPath(`brain-${section}-mobile.png`),
      fullPage: true,
      animations: "disabled",
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  await page.goto(url(`${route}?kind=loop&view=retired`));
  await expect(page.getByRole("combobox", { name: "Loop status" })).toHaveValue("retired");
  await expect(page.getByRole("navigation", { name: "Outcome views" })).toHaveCount(0);
  await page.goto(url(`${route}?kind=observation`));
  await expect(page.getByRole("combobox", { name: "Observation status" })).toHaveValue("all");
  for (const section of [
    "data",
    "sql",
    "graph",
    "metrics",
    "background-jobs",
    "calendar",
    "watch",
    "doctor",
  ]) {
    await page.goto(url(`/portal/debug/${section}`));
    await expect(page.locator(".debug-workspace")).toBeVisible();
    await expect(page.locator(".debug-workspace").getByText(/^Loading/)).toHaveCount(0);
    if (section === "data") await expect(page.locator(".data-detail table").first()).toBeVisible();
    if (section === "doctor")
      await expect(page.getByRole("button", { name: "Run again", exact: true })).toBeEnabled({
        timeout: 30000,
      });
    await page.screenshot({
      path: info.outputPath(`debug-${section}-desktop.png`),
      fullPage: true,
      animations: "disabled",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    expect
      .soft(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `${section} should fit the mobile viewport`,
      )
      .toBe(true);
    await page.screenshot({
      path: info.outputPath(`debug-${section}-mobile.png`),
      fullPage: true,
      animations: "disabled",
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  expect(errors).toEqual([]);
});

test("populated operational readers preserve mobile navigation", async ({ page }, info) => {
  const db = new Database(harness.getDbPath());
  try {
    db.transaction(() => {
      const now = Date.now();
      recordSettledCognitionRun(db, {
        runId: "browser-review-run",
        kind: "synthesis",
        payload: { focus: "knowledge-maintenance", batchId: "browser-review" },
        startedAt: now - 12000,
        now,
        day: new Date(now).toISOString().slice(0, 10),
        mechanism: "knowledge-maintenance",
        modelId: "scripted-fixture",
        usage: null,
        outcome: { kind: "completed" },
      });
      createOpenLoop(
        db,
        {
          id: "browser-materials-loop",
          createdByRun: "browser-review-run",
          title: "Prepare workshop materials",
          description: "Gather paper and pencils before the workshop.",
          deadline: { kind: "by", date: "2027-01-15" },
          confidence: 0.9,
          importance: 0.6,
        },
        now,
      );
      saveKnowledgeNode(
        db,
        {
          id: "browser-materials-loop",
          ownerId: "browser-materials-loop",
          kind: "loop",
          title: "Prepare workshop materials",
          expectedRevision: 0,
          markdown: "Gather paper and pencils before the workshop.",
          inputVersions: {},
          canonicalFields: { state: "open" },
        },
        now,
      );
      createOpenLoop(
        db,
        {
          id: "browser-finished-loop",
          createdByRun: "browser-review-run",
          title: "Reserve workshop room",
          description: "The room reservation is complete.",
          state: "done",
          confidence: 0.9,
          importance: 0.5,
        },
        now,
      );
      saveKnowledgeNode(
        db,
        {
          id: "browser-finished-loop",
          ownerId: "browser-finished-loop",
          kind: "loop",
          title: "Reserve workshop room",
          expectedRevision: 0,
          markdown: "The room reservation is complete.",
          inputVersions: {},
          canonicalFields: { state: "done" },
        },
        now,
      );
      appendOpenLoopLedger(
        db,
        "browser-materials-loop",
        { runId: "browser-review-run", note: "Materials remain to be gathered." },
        now,
      );
      enqueueCognitionRun(
        db,
        {
          id: "browser-scheduled-check",
          kind: "time_based",
          payload: { loopId: "browser-materials-loop", instruction: "Check preparation progress." },
          notBefore: now + 3600000,
        },
        now,
      );
      createOpenLoop(
        db,
        {
          id: "browser-legacy-loop",
          createdByRun: "browser-review-run",
          title: "Prepare name cards",
          description: "Write the workshop name cards.",
          confidence: 0.8,
          importance: 0.4,
        },
        now,
      );
      createObservation(
        db,
        {
          id: "browser-workshop-observation",
          createdByRun: "browser-review-run",
          summary: "Workshop preparation: gather paper and pencils.",
          why: "Materials are the remaining preparation step.",
          relatedLoopIds: ["browser-materials-loop"],
        },
        now,
      );
    }).immediate();
  } finally {
    db.close();
  }
  await page.goto(url(`/portal/?token=${encodeURIComponent(token())}`));
  await expect(page.locator("nav.sidebar-nav")).toBeVisible();
  await page.goto(url("/portal/debug/brain/knowledge"));
  const allEntries = page.getByRole("navigation", { name: "Knowledge pages" });
  await allEntries.getByRole("link", { name: /Workshop preparation/ }).click();
  await expect(page.getByRole("combobox", { name: "Knowledge type" })).toHaveValue("");
  await expect(page).toHaveURL(
    (value) =>
      value.searchParams.get("entryKind") === "observation" && !value.searchParams.has("kind"),
  );
  await expect(page.locator(".kn-reading-pane")).toContainText("gather paper and pencils");
  await allEntries.getByRole("link", { name: /Prepare name cards/ }).click();
  await expect(page.getByRole("combobox", { name: "Knowledge type" })).toHaveValue("");
  await expect(page.getByRole("region", { name: "Loop details" })).toBeVisible();
  for (const [section, id] of [
    ["loops", "browser-materials-loop"],
    ["observations", "browser-workshop-observation"],
    ["runs", "browser-review-run"],
  ]) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(url(`/portal/debug/brain/${section}/${id}`));
    await expect(page.locator(".cognition-content")).toBeVisible();
    await expect
      .poll(() => page.locator(".debug-workspace").evaluate((el) => getComputedStyle(el).width))
      .not.toBe("auto");
    await expect
      .poll(() => page.locator("body").evaluate((el) => getComputedStyle(el).fontFamily))
      .not.toContain("Times New Roman");
    await expect(page.locator(".cognition-content").getByText(/^Loading/)).toHaveCount(0);
    await expect(page.locator(".debug-context-bar [aria-label='Live Brain status']")).toHaveCount(
      1,
    );
    await expect(page.getByRole("button", { name: "Refresh status", exact: true })).toHaveCount(0);
    await expect(page.getByText("Activity refreshes every 15s", { exact: true })).toHaveCount(0);
    if (section === "loops") {
      await expect(page).toHaveURL(/knowledge\/browser-materials-loop\?kind=loop$/);
      await expect(page.getByRole("region", { name: "Loop details" })).toContainText("2027-01-15");
      await expect(
        page
          .getByRole("region", { name: "Loop details" })
          .getByRole("heading", { name: "Prepare workshop materials", exact: true }),
      ).toBeVisible();
      await expect(page.locator(".kn-reader h2")).toHaveCount(1);
      await openOutcomeActivity(page);
      await expect(page.locator(".kn-loop-activity")).toContainText(
        "Materials remain to be gathered.",
      );
      await openOutcomeActivity(page);
      await expect(page.locator(".kn-loop-activity")).toContainText("Workshop preparation");
      await openOutcomeActivity(page);
      await expect(page.locator(".kn-loop-activity")).toContainText("Scheduled checks (1)");
    }
    if (section === "observations")
      await expect(page.locator(".cognition-content")).toContainText(
        "Materials are the remaining preparation step.",
      );
    if (section === "runs")
      await expect(page.locator(".cognition-content")).toContainText("synthesis run");
    await page.screenshot({
      path: info.outputPath(`brain-${section}-populated-desktop.png`),
      fullPage: true,
      animations: "disabled",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    if (section === "runs") {
      await expect(page.locator(".brain-run-health")).toBeHidden();
      await expect(page.locator(".cognition-filters")).toBeHidden();
      await expect(page.locator(".cognition-detail-title")).toBeVisible();
      expect(
        await page
          .locator(".cognition-detail-title")
          .evaluate((element) => element.getBoundingClientRect().top),
      ).toBeLessThan(600);
    }
    await expect(
      page.getByRole("link", {
        name:
          section === "loops"
            ? "Close document"
            : section === "runs"
              ? "Close run"
              : "Close details",
      }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: info.outputPath(`brain-${section}-populated-mobile.png`),
      fullPage: true,
      animations: "disabled",
    });
    await page
      .getByRole("link", {
        name:
          section === "loops"
            ? "Close document"
            : section === "runs"
              ? "Close run"
              : "Close details",
      })
      .click();
    await expect(page).toHaveURL(
      section === "loops"
        ? /\/brain\/knowledge(?:\?kind=loop)?$/
        : new RegExp(`/brain/${section}$`),
    );
    if (section === "runs")
      await expect(page.getByRole("combobox", { name: "Run type" })).toBeVisible();
    if (section === "loops") {
      await page.getByRole("combobox", { name: "Knowledge type" }).selectOption("loop");
      await page.getByRole("combobox", { name: "Loop status" }).selectOption("active");
      await expect(page.locator(".kn-card-list")).toContainText("Prepare workshop materials");
      await expect(page.locator(".kn-card-list")).not.toContainText("Reserve workshop room");
      await page.getByRole("combobox", { name: "Loop status" }).selectOption("resolved");
      await expect(page.locator(".kn-card-list")).toContainText("Reserve workshop room");
      await expect(page.locator(".kn-card-list")).not.toContainText("Prepare workshop materials");
      await page.getByRole("combobox", { name: "Sort loops" }).selectOption("importance");
      await page.goto(url("/portal/debug/brain/loops/browser-legacy-loop"));
      await expect(page).toHaveURL(/knowledge\/browser-legacy-loop\?kind=loop$/);
      await expect(page.getByRole("region", { name: "Loop details" })).toContainText(
        "Prepare name cards",
      );
      await expect(page.getByRole("heading", { name: "No synthesis available" })).toBeVisible();
      await expect(
        page
          .getByRole("region", { name: "Loop details" })
          .getByRole("heading", { name: "Prepare name cards", exact: true }),
      ).toBeVisible();
      await openOutcomeActivity(page);
      await expect(page.locator(".kn-loop-activity")).toContainText(
        "Write the workshop name cards.",
      );
      await page.screenshot({
        path: info.outputPath("library-legacy-loop-mobile.png"),
        fullPage: true,
        animations: "disabled",
      });

      await page.screenshot({
        path: info.outputPath("library-loop-filters-mobile.png"),
        fullPage: true,
        animations: "disabled",
      });
    }
  }
});

test("mixed catalogue rows keep multi-line loop metadata inside their own clickable bounds", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const items = Array.from({ length: 18 }, (_, index) => ({
    id: `catalogue-fixture-${index}`,
    kind: index % 2 ? "loop" : "wiki",
    title: index % 2 ? `Prepare fictional workshop ${index}` : `Fictional planning notes ${index}`,
    plainText: "An invented project record with supporting notes.",
    updatedAt: "2026-01-02T10:00:00.000Z",
    validity: index % 3 ? "current" : "stale",
    revision: 1,
    meaningRevision: 1,
    claims: [],
    dependencies: [],
    links: [],
    metadata: {},
    canonicalFields:
      index % 2
        ? {
            state: "snoozed",
            importance: 0.7,
            deadline: {
              type: "by",
              date: "2027-02-10",
              note: "After the equipment checklist is reviewed by the planning team",
            },
          }
        : {},
  }));
  await page.route("**/admin/brain/knowledge/library?*", (request) =>
    request.fulfill({ json: { items, pageInfo: { nextCursor: null } } }),
  );
  await page.route("**/admin/brain/knowledge/catalogue-fixture-0", (request) =>
    request.fulfill({ json: items[0] }),
  );
  await page.route("**/admin/brain/knowledge/catalogue-fixture-0/history", (request) =>
    request.fulfill({ json: { items: [] } }),
  );
  await page.goto(url(`/portal/?token=${encodeURIComponent(token())}`));
  await expect(page.locator("nav.sidebar-nav")).toBeVisible();
  await page.goto(url(`${route}/catalogue-fixture-0`));
  await expect(page.locator(".kn-catalog-row")).toHaveCount(items.length);
  const geometry = await page.locator(".kn-card-list").evaluate((list) => {
    const rows = [...list.querySelectorAll<HTMLElement>(".kn-catalog-row")];
    const overflow = rows.flatMap((row, index) => {
      const bounds = row.getBoundingClientRect();
      const next = rows[index + 1]?.getBoundingClientRect();
      const childrenOutside = [...row.children].filter((child) => {
        const childBounds = child.getBoundingClientRect();
        return (
          childBounds.height > 0 &&
          (childBounds.top < bounds.top - 1 || childBounds.bottom > bounds.bottom + 1)
        );
      });
      return childrenOutside.length || (next && bounds.bottom > next.top + 1)
        ? [row.textContent]
        : [];
    });
    return { overflow, needsScroll: list.scrollHeight > list.clientHeight };
  });
  expect(geometry.needsScroll).toBe(true);
  expect(geometry.overflow).toEqual([]);
  await page.screenshot({
    path: info.outputPath("knowledge-mixed-catalogue-bounds.png"),
    fullPage: true,
    animations: "disabled",
  });
});

test("Brain overview settles slow live reads and the parent breadcrumb returns home", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let pulseRequests = 0;
  await page.route("**/admin/brain/pulse?view=activity", async (route) => {
    pulseRequests++;
    const response = await route.fetch();
    // Keep the real gateway response, but deliver it after the 15s poll tick.
    await new Promise((resolve) => setTimeout(resolve, 18_000));
    await route.fulfill({ response });
  });
  await page.goto(url(`/portal/?token=${encodeURIComponent(token())}`));
  await expect(page.locator("nav.sidebar-nav")).toBeVisible();
  await page.goto(url("/portal/debug/brain/runs"));
  await page.locator(".debug-location a").click();
  await expect(page).toHaveURL(/\/portal\/debug\/brain\/overview$/);
  await expect(page.locator(".brain-work-counts dd").first()).not.toHaveText("—", {
    timeout: 30_000,
  });
  await expect(page.locator(".brain-overview-aside [role=status]")).toHaveCount(0);
  expect(pulseRequests).toBe(1);
  expect(errors).toEqual([]);
  await page.screenshot({ path: info.outputPath("brain-overview-loaded.png"), fullPage: true });
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
  });
  await page.locator('.brain-index a[href="/portal/debug/brain/runs"]').click();
  await expect(page.locator(".brain-run-health")).toBeVisible();
  expect(documents).toEqual([]);
});
