// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Pictures in a real browser, from a gateway that shows no sign of the
 * experiment to one that finds, describes and cites them, then back to off.
 *
 * The gateway is real, and so are its two picture services; the models are
 * scripted servers and the pictures are drawn (`picture-stage.ts`). The tests
 * are one journey and run in order: each starts where the last one left the
 * gateway. No page may log an error on the way.
 *
 * `OMNESIS_JOURNEY_SHOTS=<folder>` keeps a picture of each screen.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { settings as germanSettings } from "../packages/gateway/portal/js/i18n/de/settings.js";
import { sources as germanSources } from "../packages/gateway/portal/js/i18n/de/sources.js";
import { MultiCollectorHarness } from "../packages/collector/src/e2e/multi-collector-harness.js";
import {
  CITATION_NOTE,
  PICTURE_ANSWER,
  PICTURE_QUESTION,
  startPictureStage,
  writePictureCassette,
  type PictureStage,
} from "../packages/collector/src/e2e/picture-stage.js";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const IMAGE_SEARCH = "settings/models/image-embedder";
const DESCRIPTIONS = "settings/models/image-captioner";
/** The page asks whether a Google sign-in was set up, and reads "not found" as no. */
const EXPECTED_404 = "/devices/google/config";
const SHOTS = process.env.OMNESIS_JOURNEY_SHOTS;

test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1280, height: 900 }, colorScheme: "light" });

let harness: MultiCollectorHarness;
let stage: PictureStage;
let cassettes: string;
let problems: string[];

const call = (path: string, init: RequestInit = {}, token = harness.bootstrapToken) =>
  fetch(`${harness.gatewayUrl}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });

const open = (page: Page, route: string) => page.goto(`${harness.gatewayUrl}/portal/${route}`);

async function keep(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await page.screenshot({
    path: join(SHOTS, `portal-${name}.png`),
    fullPage: true,
    animations: "disabled",
  });
}

/** Presses Tab until `target` has the focus, as someone without a mouse does. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let press = 0; press < 80; press += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${target.toString()}`);
}

/** Opens the picker of the page's capability and picks the model of a backend. */
async function choose(page: Page, backend: string): Promise<void> {
  await page.getByRole("button", { name: "Choose model" }).click();
  const picker = page.getByRole("dialog");
  await picker.getByText(backend, { exact: true }).click();
  const model = picker.locator(".picker-row", { hasText: /^scripted-/ });
  const others = picker.getByRole("button", { name: /^Show \d+ other/ });
  await expect(model.or(others)).toBeVisible();
  if (await others.isVisible()) await others.click();
  await model.getByRole("button").click();
}

const older = (page: Page, source: string) =>
  page.locator(".older-pictures li", { hasText: source });

async function searchFor(page: Page, words: string): Promise<void> {
  await open(page, "search");
  const box = page
    .getByRole("searchbox", { name: "Search query" })
    .or(page.getByRole("textbox", { name: "Search query" }));
  await box.fill(words);
  await box.press("Enter");
}

/** Switches the experiment in Settings, the way the owner does. */
async function switchImageUnderstanding(page: Page, on: boolean): Promise<void> {
  await open(page, "settings/lab");
  const experiment = page.getByRole("switch", { name: "Enable Image Understanding" });
  await expect(experiment).toHaveAttribute("aria-checked", String(!on));
  await experiment.click();
  await expect(experiment).toHaveAttribute("aria-checked", String(on));
}

/** With the experiment off, neither the gateway nor Settings has anything about pictures. */
async function expectNoSignOfPictures(page: Page): Promise<void> {
  const status = (await (await call("/status")).json()) as Record<string, unknown>;
  expect(status.lab).toMatchObject({ imageUnderstanding: false });
  expect(status).not.toHaveProperty("imageSearch");
  expect(status).not.toHaveProperty("imageCaptions");
  expect((await call("/admin/image-search")).status).toBe(404);
  expect((await call("/admin/image-captions")).status).toBe(404);

  await open(page, "settings/models");
  await expect(page.getByText("Embedder", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Image search|Image descriptions/)).toHaveCount(0);
}

/** The pictures inside `scope` that really arrived. */
const loaded = (image: Locator) =>
  image.evaluate((element) => (element as HTMLImageElement).naturalWidth > 0);

test.beforeAll(async () => {
  test.setTimeout(240_000);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  cassettes = mkdtempSync(join(tmpdir(), "omnesis-picture-journey-"));
  writePictureCassette(cassettes);
  harness = new MultiCollectorHarness({
    // Image Understanding is an experiment, offered only in experimental mode.
    extraGatewayEnv: { OMNESIS_AGENT_FIXTURE: cassettes, OMNESIS_EXPERIMENTAL: "1" },
    gatewayConfig: { inference: { assignments: { agent: "replay" } } },
  });
  await harness.start();
});

test.afterAll(async () => {
  await stage?.close();
  await harness?.destroy();
  rmSync(cassettes, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error" || message.location().url.endsWith(EXPECTED_404)) return;
    problems.push(`${message.text()} ${message.location().url}`);
  });
  await page.goto(
    `${harness.gatewayUrl}/portal/?token=${encodeURIComponent(harness.bootstrapToken)}`,
  );
  await expect(page.locator("nav.sidebar-nav")).toBeAttached();
});

test.afterEach(() => {
  expect(problems).toEqual([]);
});

test("nothing about pictures shows until Image Understanding is enabled in the Lab", async ({
  page,
}) => {
  await expectNoSignOfPictures(page);
  await keep(page, "models-experiment-off");
  await switchImageUnderstanding(page, true);
  // The same page, without a reload, now offers both.
  await page.locator('a[href="/portal/settings/models"]').first().click();
  await expect(page.getByText("Image search", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Image descriptions", { exact: true }).first()).toBeVisible();
  await keep(page, "models-experiment-on");
  stage = await startPictureStage({ url: harness.gatewayUrl, token: harness.bootstrapToken });
});

test("image search is chosen with the keyboard alone, and shows its progress", async ({ page }) => {
  stage.holdEmbedding(true);
  await open(page, IMAGE_SEARCH);
  await expect(page.getByText("It needs a server running a model that understands")).toBeVisible();
  await expect(page.getByText("3 pictures ·")).toBeVisible();
  await expect(older(page, "Example Album")).toContainText("Include older pictures");
  await keep(page, "image-search-off");

  const opener = page.getByRole("button", { name: "Choose model" });
  await tabTo(page, opener);
  await page.keyboard.press("Enter");
  const picker = page.getByRole("dialog");
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(opener).toBeFocused();

  await page.keyboard.press("Enter");
  await tabTo(page, picker.locator("button", { hasText: /^pictures/ }));
  await page.keyboard.press("Enter");
  await tabTo(page, picker.getByPlaceholder(/^Or type a model id/));
  await page.keyboard.type("scripted-pictures");
  await page.keyboard.press("Enter");

  // On this machine: nothing leaves it, so nothing is asked.
  await expect(page.getByText("3 pictures waiting", { exact: true })).toBeVisible();
  await expect(page.getByText("0 of 3 done", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("progressbar", { name: "Image search" })).toBeVisible();
  await keep(page, "image-search-progress");
  stage.holdEmbedding(false);
  await expect(page.getByText("3 pictures searchable", { exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar")).toBeHidden();
});

test("a model on another machine is asked about first, and cancelling keeps the current one", async ({
  page,
}) => {
  await open(page, IMAGE_SEARCH);
  await choose(page, "far-pictures");
  const question = page.getByRole("dialog");
  await expect(question).toContainText(`Send small copies of your pictures to ${stage.recipient}?`);
  await expect(question).toContainText("Originals are not sent.");
  await expect(question).toContainText("A paid service charges for every picture.");
  await keep(page, "image-search-remote-question");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(question).toBeHidden();
  await expect(page.getByText(/^Your gateway sends the small copies/)).toBeHidden();

  await choose(page, "far-pictures");
  await question.getByRole("button", { name: "Send copies and use" }).click();
  await expect(
    page.getByText(`Your gateway sends the small copies to ${stage.recipient}, which runs`),
  ).toBeVisible();
  await expect(page.getByText("3 pictures searchable", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Read all pictures again" }).click();
  await expect(question).toContainText("The model reads every kept copy from the beginning.");
  await expect(question).toContainText("A paid service charges for every picture.");
  stage.holdEmbedding(true);
  await question.getByRole("button", { name: "Read again" }).click();
  await expect(
    page.getByText("Started. The model is reading every kept copy again."),
  ).toBeVisible();
  stage.holdEmbedding(false);
  await expect(page.getByText("3 pictures searchable", { exact: true })).toBeVisible();
});

test("descriptions are asked about, count up, and the one that failed is tried again", async ({
  page,
}) => {
  stage.describe(1);
  await open(page, DESCRIPTIONS);
  await expect(page.getByText("Your gateway already keeps 3 pictures.")).toBeVisible();
  await expect(page.getByText("Older pictures")).toBeHidden();
  await choose(page, "vision");
  const question = page.getByRole("dialog");
  await expect(question).toContainText("Use scripted-vision for image descriptions?");
  await expect(
    question.getByRole("checkbox", { name: "Describe the 3 existing pictures too" }),
  ).toBeChecked();
  await expect(question).not.toContainText("A paid service");
  await keep(page, "descriptions-local-question");
  await question.getByRole("button", { name: "Use this model" }).click();

  await expect(page.getByText("2 pictures waiting", { exact: true })).toBeVisible();
  await expect(page.getByText("1 of 3 done", { exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Image descriptions" })).toHaveAttribute(
    "aria-valuenow",
    "1",
  );
  await expect(page.getByRole("button", { name: "Describe all again" })).toBeHidden();
  await keep(page, "descriptions-progress");

  stage.describe();
  await expect(page.getByText("The model could not describe 1 picture.")).toBeVisible({
    timeout: 45_000,
  });
  await expect(page.getByText("2 pictures described", { exact: true })).toBeVisible();
  await keep(page, "descriptions-failed");
  await page.getByRole("button", { name: "Try these again" }).click();
  await expect(page.getByText("3 pictures described", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try these again" })).toBeHidden();
});

test("all pictures are described again, by a model on another machine", async ({ page }) => {
  await open(page, DESCRIPTIONS);
  await choose(page, "far-vision");
  const question = page.getByRole("dialog");
  await expect(question).toContainText(`Send small copies of your pictures to ${stage.recipient}?`);
  await expect(question).toContainText("A paid service charges for every picture.");
  await keep(page, "descriptions-remote-question");
  await question.getByRole("button", { name: "Send copies and use" }).click();
  await expect(
    page.getByText(`Your gateway sends the small copies to ${stage.recipient}, which runs`),
  ).toBeVisible();
  await expect(page.getByText("3 pictures described", { exact: true })).toBeVisible();

  stage.describe(1);
  const again = page.getByRole("button", { name: "Describe all again" });
  await again.click();
  await expect(question).toContainText("Describe all pictures again?");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(question).toBeHidden();
  await expect(again).toBeFocused();
  await again.click();
  await question.getByRole("button", { name: "Describe again" }).click();
  await expect(page.getByText("2 pictures waiting", { exact: true })).toBeVisible();
  await expect(page.getByText("1 of 3 done", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Each picture keeps its earlier description until the new one is written."),
  ).toBeVisible();
  await keep(page, "descriptions-again");
  stage.describe();
  await expect(page.getByText("3 pictures described", { exact: true })).toBeVisible();
});

test("older pictures are included, stopped, and tried again", async ({ page }) => {
  await open(page, DESCRIPTIONS);
  const album = older(page, "Example Album");
  await expect(album).toContainText("Pictures the service no longer keeps cannot be fetched.");
  await album.getByRole("button").click();
  await expect(album).toContainText("1 picture checked, 1 added");
  await expect(album.getByRole("button")).toBeFocused();
  await keep(page, "older-pictures-running");
  await album
    .getByRole("button", { name: "Stop including older pictures from Example Album" })
    .click();
  await expect(album).toContainText("Stopped. 1 picture added.");
  await expect(page.getByText("4 pictures described", { exact: true })).toBeVisible();

  await album.getByRole("button").click();
  await expect(album).toContainText("1 picture could not be fetched.");
  await expect(album).toContainText("Done. 1 picture added.");
  await keep(page, "older-pictures-unread");
  await album.getByRole("button", { name: /^Try again/ }).click();
  await expect(album.getByRole("button")).toBeHidden();
  await expect(page.getByText("6 pictures described", { exact: true })).toBeVisible();
});

test("a source that is only read whole asks first, with the keyboard too", async ({ page }) => {
  await open(page, IMAGE_SEARCH);
  const scans = older(page, "Example Scans");
  const include = scans.getByRole("button");
  await tabTo(page, include);
  await page.keyboard.press("Enter");
  const question = page.getByRole("dialog", { name: "Read all of Example Scans again?" });
  await expect(question).toContainText(
    "This can take long and cannot be stopped, only paused in Sources. Nothing is deleted.",
  );
  await keep(page, "whole-source-question");
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  await expect(include).toBeFocused();
  await page.keyboard.press("Enter");
  await tabTo(page, question.getByRole("button", { name: "Read again" }));
  await page.keyboard.press("Enter");
  await expect(scans).toContainText("Waiting to start");
  await expect(scans).toContainText("This source is read in one go and can't be stopped.");
  await expect(scans.getByRole("button")).toBeHidden();
});

test("a source's PDFs alone are resynced, fail, are tried again and stopped", async ({ page }) => {
  await open(page, "sources");
  const row = page.locator("tr.source-row-v2", { hasText: "Example Album" });
  const resync = async () => {
    await row.locator(".source-action-trigger").click();
    await page.locator(".source-action-item", { hasText: "Resync" }).click();
  };
  await resync();
  const dialog = page.getByRole("dialog", { name: "Resync Example Album" });
  const inPlace = dialog.getByRole("radio", { name: /^In place/ });
  await expect(inPlace).toHaveAttribute("aria-checked", "true");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await inPlace.focus();
  const pdfs = dialog.getByRole("radio", { name: /^Only PDFs/ });
  for (let press = 0; press < 5; press += 1) {
    if ((await pdfs.getAttribute("aria-checked")) === "true") break;
    await page.keyboard.press("ArrowDown");
  }
  await expect(pdfs).toBeFocused();
  await expect(dialog.getByRole("radio", { name: /^Only pictures/ })).toBeVisible();
  await keep(page, "resync-choices");
  await dialog.getByRole("button", { name: "Resync", exact: true }).click();

  const pass = row.locator(".source-content-pass", { hasText: "Only PDFs" });
  await expect(pass).toContainText(
    "It stopped before the end: The album service stopped answering.",
    {
      timeout: 20_000,
    },
  );
  await expect(pass).toContainText("The PDFs already fetched are kept.");
  await keep(page, "resync-failed");
  await pass.getByRole("button", { name: "Try “Only PDFs” again for Example Album" }).click();
  await expect(pass).toContainText("4 checked, 2 added", { timeout: 20_000 });
  await keep(page, "resync-running");
  await pass.getByRole("button", { name: "Stop “Only PDFs” for Example Album" }).click();
  await expect(pass).toBeHidden();

  const scans = page.locator("tr.source-row-v2", { hasText: "Example Scans" });
  await expect(scans.locator(".source-content-pass")).toContainText(
    "Reading everything again for pictures",
  );
  await expect(scans.locator(".source-content-pass button")).toHaveCount(0);
});

test("a picture is found by what it shows, opened, and cited in an answer", async ({ page }) => {
  await searchFor(page, "lighthouse");
  const card = page.locator(".result-card", { hasText: "IMG_3001" });
  await expect(card.getByText("Matched by image")).toBeVisible();
  await expect.poll(() => loaded(card.locator("img.result-thumb"))).toBe(true);
  await expect(page.getByText("1 results found.")).toBeAttached();
  await keep(page, "search");

  await card.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "IMG_3001" })).toBeVisible();
  await expect(
    page.getByText("A white tower with a lamp stands above a rocky shore."),
  ).toBeVisible();
  await expect(page.getByText("Written by AI (scripted-vision). It can be wrong.")).toBeVisible();
  await expect.poll(() => loaded(page.locator("img.doc-preview-image"))).toBe(true);
  await keep(page, "document");

  // Words that only the description holds.
  await searchFor(page, "spoked wheels");
  await expect(page.locator(".result-card", { hasText: "IMG_3002" })).toBeVisible();
});

for (const width of [1280, 420]) {
  test(`the answer's citation shows the picture and its description at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "agent");
    const composer = page.getByRole("textbox", { name: /Ask Omnesis|Message/ }).last();
    await composer.fill(PICTURE_QUESTION);
    await composer.press("Enter");
    await expect(page.getByText(PICTURE_ANSWER)).toBeVisible();
    await page.getByRole("button", { name: "1 citation" }).click();
    const description = page.getByText("Two spoked wheels lean against a brick wall.");
    await expect(description).toBeVisible();
    await expect(page.getByText(CITATION_NOTE)).toBeVisible();
    await expect
      .poll(() => loaded(page.locator('img[src^="/documents/"][src$="/preview"]').last()))
      .toBe(true);
    await expect(description).toBeInViewport();
    await keep(page, `citation-${width}`);
  });
}

test("no picture is shown to who may not read it, or beside a withheld title", async ({ page }) => {
  const found = (await (
    await call("/search", { method: "POST", body: JSON.stringify({ text: "bicycle" }) })
  ).json()) as { results: Array<{ id: string; documentId?: string; title: string }> };
  const bicycle = found.results.find(({ title }) => title === "IMG_3002")!;
  const documentId = bicycle.documentId ?? bicycle.id;

  const browser = (await (
    await call("/admin/devices", {
      method: "POST",
      body: JSON.stringify({ name: "reading room", kind: "browser", scopes: ["write:web"] }),
    })
  ).json()) as { token: string };
  expect((await call(`/documents/${documentId}/preview`)).status).toBe(200);
  expect((await call(`/documents/${documentId}/preview`, {}, browser.token)).status).toBe(403);
  expect((await call(`/documents/${documentId}/preview`, {}, "nobody")).status).toBe(401);

  // The answers waiting for approval are written here; the picture is the gateway's.
  const whole = { documentId, sourceType: "example-gallery", title: "IMG_3002" };
  const { title: _, ...untitled } = whole;
  await page.route(/\/admin\/privacy\/approvals\/(titled|untitled)$/, (route) =>
    route.fulfill({
      json: {
        id: route.request().url().split("/").at(-1),
        status: "pending",
        question: PICTURE_QUESTION,
        candidateAnswer: PICTURE_ANSWER,
        candidateCitations: [route.request().url().endsWith("/titled") ? whole : untitled],
        candidateCitationBaseline: [whole],
        createdAt: Date.now(),
        expiresAt: Date.now() + 3_600_000,
      },
    }),
  );
  const citation = page.locator(".privacy-citation");
  await open(page, "audit/approvals/titled");
  await expect.poll(() => loaded(citation.locator("img.document-icon-picture"))).toBe(true);
  await open(page, "audit/approvals/untitled");
  await expect(citation.locator("del")).toHaveText("IMG_3002");
  await expect(citation.locator("img")).toHaveCount(0);
  await keep(page, "withheld-title");
});

test("in German, in the dark and 420 px wide, every page fits and is translated", async ({
  browser,
}) => {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 420, height: 900 },
    colorScheme: "dark",
  });
  await context.addInitScript(() => localStorage.setItem("omnesis.locale", "de"));
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(
    `${harness.gatewayUrl}/portal/?token=${encodeURIComponent(harness.bootstrapToken)}`,
  );
  await expect(page.locator("nav.sidebar-nav")).toBeAttached();
  const say = (key: string) =>
    (({ ...germanSettings, ...germanSources }) as Record<string, string>)[key]!;
  const fits = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );

  await open(page, IMAGE_SEARCH);
  await expect(page.getByText("6 Bilder durchsuchbar", { exact: true })).toBeVisible();
  await expect(page.getByText(say("settings.models.image.copiesDesc"))).toBeVisible();
  expect(await fits()).toBe(true);
  await keep(page, "image-search-german-dark-420");
  await page.getByRole("button", { name: say("settings.models.image.reembed") }).click();
  await expect(page.getByRole("dialog")).toContainText(say("settings.models.image.reembedBody"));
  await page.keyboard.press("Escape");

  await open(page, DESCRIPTIONS);
  await expect(page.getByText("6 Bilder beschrieben", { exact: true })).toBeVisible();
  await expect(older(page, "Example Scans")).toContainText(
    say("settings.models.older.wholeRunning"),
  );
  expect(await fits()).toBe(true);
  await keep(page, "descriptions-german-dark-420");

  await open(page, "sources");
  await expect(page.locator(".source-content-pass")).toContainText(
    say("sources.pass.wholePictures"),
  );
  expect(await fits()).toBe(true);
  await keep(page, "sources-german-dark-420");

  // No key and no unfilled blank reaches the page.
  await expect(page.locator("body")).not.toContainText(
    /settings\.models\.|sources\.pass\.|\{\w+\}/,
  );
  await context.close();
});

test("copies are deleted for one source, and both models are turned off", async ({ page }) => {
  await open(page, IMAGE_SEARCH);
  await page.getByRole("button", { name: "Delete the small copies of Example Gallery" }).click();
  const question = page.getByRole("dialog", {
    name: "Delete the small copies of Example Gallery?",
  });
  await expect(question).toContainText("Image descriptions already written stay.");
  await keep(page, "delete-copies-question");
  await question.getByRole("button", { name: "Delete copies" }).click();
  await expect(page.getByText("3 small copies deleted.")).toBeVisible();
  await expect(page.getByText("3 pictures searchable", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Small copies" })).toBeFocused();

  await page.getByRole("button", { name: "Disable" }).click();
  await page
    .getByRole("dialog", { name: "Turn off image search?" })
    .getByRole("button", { name: /Turn off|Disable/ })
    .click();
  await expect(page.getByText("It needs a server running a model that understands")).toBeVisible();

  await open(page, DESCRIPTIONS);
  await page.getByRole("button", { name: "Disable" }).click();
  await page
    .getByRole("dialog", { name: "Turn off image descriptions?" })
    .getByRole("button", { name: /Turn off|Disable/ })
    .click();
  await expect(page.getByText("Your gateway already keeps 3 pictures.")).toBeVisible();

  // The gallery's words and descriptions stay; its pictures are gone.
  await searchFor(page, "spoked wheels");
  const card = page.locator(".result-card", { hasText: "IMG_3002" });
  await expect(card).toBeVisible();
  await expect(card.locator("img")).toHaveCount(0);
  await expect(page.getByText("Matched by image")).toBeHidden();
  await keep(page, "after-turning-off");
});

test("with the experiment off again, what it wrote is kept and none of it shows", async ({
  page,
}) => {
  await switchImageUnderstanding(page, false);
  await expectNoSignOfPictures(page);

  await open(page, "sources");
  const row = page.locator("tr.source-row-v2", { hasText: "Example Album" });
  await expect(row).toBeVisible();
  await expect(page.locator(".source-content-pass")).toHaveCount(0);
  await row.locator(".source-action-trigger").click();
  await page.locator(".source-action-item", { hasText: "Resync" }).click();
  const dialog = page.getByRole("dialog", { name: "Resync Example Album" });
  await expect(dialog.getByRole("radio", { name: /^In place/ })).toBeVisible();
  await expect(dialog.getByRole("radio", { name: /^Only / })).toHaveCount(0);
  await keep(page, "resync-experiment-off");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // The record is found by its own words, plain, and not by its description's.
  await searchFor(page, "IMG_3002");
  const card = page.locator(".result-card", { hasText: "IMG_3002" });
  await expect(card).toBeVisible();
  await expect(card.locator("img.result-thumb")).toHaveCount(0);
  await expect(page.getByText("Matched by image")).toHaveCount(0);
  await card.click();
  await expect(page.getByRole("heading", { name: "IMG_3002" })).toBeVisible();
  await expect(page.getByText(/^Written by AI/)).toHaveCount(0);
  await keep(page, "document-experiment-off");
  // The index lets go of the description's words a moment after the switch.
  await expect(async () => {
    await searchFor(page, "spoked wheels");
    await expect(page.getByText("0 results found.")).toBeAttached({ timeout: 2_000 });
    await expect(card).toHaveCount(0);
  }).toPass({ timeout: 30_000 });

  // Back on, the kept description is searchable again once the record is indexed with it.
  await switchImageUnderstanding(page, true);
  await expect(async () => {
    await searchFor(page, "spoked wheels");
    await expect(card).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
});
