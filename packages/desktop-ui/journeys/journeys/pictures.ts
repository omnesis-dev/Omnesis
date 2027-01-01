// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { request } from "node:https";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import type { Journey } from "../journey.js";
import type { Stage } from "../stage.js";

const SEARCH = "image-embedder";
const DESCRIPTIONS = "image-captioner";
/** The scripted model is given a refused picture several times before the library gives up on it. */
const GIVING_UP_MS = 60_000;
/** The application asks its library what it offers at least this often. */
const NOTICED_MS = 130_000;

const places = z.object({
  albumSourceId: z.string(),
  scansSourceId: z.string(),
  /** The machine the models of `far-*` run on, as the application names it. */
  recipient: z.string(),
  controlPort: z.number(),
});

/** The folder `scripts/picture-gateway.sh` was given. */
function pictureFolder(): string {
  const folder = process.env.OMNESIS_PICTURES;
  if (!folder) throw new Error("OMNESIS_PICTURES does not name the folder of the pictures.");
  return folder;
}

/** Reads what `scripts/picture-gateway.sh` exports about its library. */
async function environment(): Promise<(name: string) => string> {
  const exports = await readFile(join(pictureFolder(), "env"), "utf8");
  return (name) => {
    const quoted = new RegExp(`^export ${name}=(.*)$`, "mu").exec(exports)?.[1];
    if (!quoted) throw new Error(`The library of the pictures has no ${name}.`);
    return quoted.replaceAll(/\\(.)/gu, "$1");
  };
}

/**
 * Runs a stage of `packages/collector/src/e2e` against the library: `source-dates-stage` adds a
 * computer that stopped with a watch waiting on it and a phone nobody has used for weeks,
 * `conversation-files-stage` a computer with chats that hold files.
 */
async function play(name: "source-dates-stage" | "conversation-files-stage"): Promise<void> {
  const value = await environment();
  const certificate = value("NODE_EXTRA_CA_CERTS");
  const program = new URL(`../../../collector/src/e2e/${name}.ts`, import.meta.url);
  await promisify(execFile)(
    process.execPath,
    [
      "--import",
      "tsx",
      fileURLToPath(program),
      value("OMNESIS_GATEWAY_URL"),
      dirname(dirname(certificate)),
    ],
    { env: { ...process.env, NODE_EXTRA_CA_CERTS: certificate } },
  );
}

/** Turns Image Understanding on or off in Omnesis Lab, which these applications have no page for. */
async function understandImages(enabled: boolean): Promise<void> {
  const value = await environment();
  const ca = await readFile(value("NODE_EXTRA_CA_CERTS"));
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const asked = request(
      new URL("/admin/lab/imageUnderstanding", value("OMNESIS_GATEWAY_URL")),
      {
        method: "PUT",
        ca,
        headers: {
          authorization: `Bearer ${value("OMNESIS_TOKEN")}`,
          "content-type": "application/json",
        },
      },
      (answer) => {
        answer.resume().on("end", () => resolve(answer.statusCode));
      },
    );
    asked.on("error", reject).end(JSON.stringify({ enabled }));
  });
  if (status !== 200) throw new Error(`Image Understanding could not be switched: ${status}.`);
}

/** What `scripts/picture-gateway.sh` put in place. */
async function pictures() {
  const read = places.parse(
    JSON.parse(await readFile(join(pictureFolder(), "stage.json"), "utf8")),
  );
  const direct = async (path: string): Promise<void> => {
    const answer = await fetch(`http://127.0.0.1:${read.controlPort}${path}`, { method: "POST" });
    if (!answer.ok) throw new Error(`The picture stage answered ${path} with ${answer.status}.`);
  };
  return {
    ...read,
    /** Describe this many more pictures and then wait; without a number, never wait. */
    describe: (answers?: number) =>
      direct(answers === undefined ? "/describe" : `/describe?answers=${answers}`),
    /** Whether image search waits before each picture. */
    holdEmbedding: (held: boolean) => direct(`/embed?held=${held}`),
  };
}

async function openModel(stage: Stage, role: string): Promise<void> {
  await stage.click("sidebar-place-settings");
  await stage.click("settings-tabs", { part: "ai" });
  await stage.click(`model-capability-${role}`);
}

async function openSource(stage: Stage, name: string): Promise<void> {
  await stage.click("sidebar-place-sources");
  await stage.click("sources-table", { part: await stage.part("sources-table", name) });
  await stage.see("source-settings-read-again");
}

/** Fails when the page offers something it must not. */
async function without(stage: Stage, name: string): Promise<void> {
  const { nodes } = await stage.look();
  if (nodes.some((node) => node.name === name && node.visible)) {
    throw new Error(`"${name}" is offered.`);
  }
}

/** Shows the models of one service on the page of a kind of work. */
async function chooseService(stage: Stage, role: string, service: string): Promise<void> {
  await stage.click(`model-backend-${role}`);
  await stage.click(`model-backend-${role}`, { part: service });
}

export const picturesJourneys: readonly Journey[] = [
  {
    id: "pictures-in-lab",
    title: "See nothing of pictures until Image Understanding is turned on in Omnesis Lab",
    areas: ["models", "sources"],
    starts: "pictures",
    async run(stage) {
      await understandImages(false);
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "ai" });
      await stage.see("model-capability-agent");
      await stage.gone(`model-capability-${SEARCH}`, NOTICED_MS);
      await without(stage, `model-capability-${DESCRIPTIONS}`);
      await stage.picture("models-off");
      await openSource(stage, "Example Album");
      await stage.click("source-settings-read-again");
      await stage.see("source-read-again");
      await without(stage, "source-read-again-choice");
      await stage.picture("source-off");
      await stage.click("source-read-again", { part: "cancel" });

      await understandImages(true);
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "ai" });
      await stage.see(`model-capability-${SEARCH}`, NOTICED_MS);
      await stage.see(`model-capability-${DESCRIPTIONS}`);
      await stage.picture("models-on");
    },
  },
  {
    id: "image-search-on",
    title: "Choose a model elsewhere for image search, change your mind, then agree and watch",
    areas: ["models"],
    starts: "pictures",
    async run(stage) {
      const { recipient, holdEmbedding } = await pictures();
      const model = `model-choice-${SEARCH}-far-pictures/scripted-pictures`;
      const question = `model-role-confirm-${SEARCH}`;
      await holdEmbedding(true);
      await openModel(stage, SEARCH);
      await stage.read(/^Your pictures are found by their text only$/u);
      await chooseService(stage, SEARCH, "far-pictures");
      // Omnesis has not heard of the scripted model, so it is not among the ones it suggests.
      await stage.click(`model-others-toggle-${SEARCH}`);
      await stage.click(model);
      await stage.see(question);
      await stage.read(new RegExp(`^Send small copies of your pictures to ${recipient}\\?$`, "u"));
      await stage.picture("question");
      await stage.click(question, { part: "cancel" });
      await stage.gone(question);
      await stage.read(/^Your pictures are found by their text only$/u);
      await stage.click(model);
      await stage.click(question, { part: "confirm" });
      await stage.read(/^3 pictures waiting$/u);
      await stage.picture("reading");
      await holdEmbedding(false);
      await stage.read(/^3 pictures searchable$/u);
      await stage.picture("ready");
    },
  },
  {
    id: "image-descriptions-on",
    title: "Have pictures described, try again the one that failed, then describe all again",
    areas: ["models"],
    starts: "pictures",
    async run(stage) {
      const { describe } = await pictures();
      await describe(1);
      await openModel(stage, DESCRIPTIONS);
      await stage.read(/^Image descriptions are off$/u);
      await chooseService(stage, DESCRIPTIONS, "vision");
      await stage.click(`model-choice-${DESCRIPTIONS}-vision/scripted-vision`);
      await stage.read(/^Describe the 3 existing pictures too$/u);
      await stage.picture("question");
      await stage.click("image-descriptions-use");
      await stage.read(/^2 pictures waiting$/u);
      await stage.picture("describing");
      await describe();
      await stage.read(/The model could not describe 1 picture\./u, GIVING_UP_MS);
      await stage.read(/^2 pictures described$/u);
      await stage.picture("failed");
      await stage.click("image-descriptions-retry-failed");
      await stage.read(/^3 pictures described$/u);
      await without(stage, "image-descriptions-retry-failed");

      await describe(1);
      const question = "image-descriptions-again-confirm";
      await stage.click("image-descriptions-again");
      await stage.picture("again");
      await stage.click(question, { part: "cancel" });
      await stage.gone(question);
      await stage.read(/^3 pictures described$/u);
      await stage.click("image-descriptions-again");
      await stage.click(question, { part: "confirm" });
      await stage.read(/^2 pictures waiting$/u);
      await stage.read(
        /Each picture keeps its earlier description until the new one is written\./u,
      );
      await stage.picture("describing-again");
      await describe();
      await stage.read(/^3 pictures described$/u);
    },
  },
  {
    id: "older-pictures",
    title: "Include older pictures, stop, try again, and agree to read a whole source",
    areas: ["models"],
    starts: "pictures",
    async run(stage) {
      const { albumSourceId: album, scansSourceId: scans } = await pictures();
      await openModel(stage, DESCRIPTIONS);
      await stage.click(`older-pictures-start-${album}`);
      await stage.read(/^1 picture checked, 1 added$/mu);
      await stage.picture("reading");
      await stage.click(`older-pictures-stop-${album}`);
      await stage.see(`older-pictures-start-${album}`);
      await stage.read(/^4 pictures described$/u);
      await stage.click(`older-pictures-start-${album}`);
      await stage.read(/^1 picture could not be fetched\.$/mu);
      await stage.read(/^Done\. 1 picture added\.$/mu);
      await stage.picture("one-missing");
      await stage.click(`older-pictures-start-${album}`);
      await stage.read(/^6 pictures described$/u);
      await stage.gone(`older-pictures-start-${album}`);

      const question = "older-pictures-whole-confirm";
      await stage.click(`older-pictures-start-${scans}`);
      await stage.read(/^Read all of Example Scans again\?$/u);
      await stage.picture("whole-question");
      await stage.click(question, { part: "cancel" });
      await stage.gone(question);
      await stage.click(`older-pictures-start-${scans}`);
      await stage.click(question, { part: "confirm" });
      await stage.read(/^This source is read in one go and can’t be stopped\.$/mu);
      await without(stage, `older-pictures-stop-${scans}`);
      await stage.picture("whole");
    },
  },
  {
    id: "source-pdfs-again",
    title: "Read only the PDFs of a source again, see it fail, try again and stop",
    areas: ["sources"],
    starts: "pictures",
    async run(stage) {
      const reading = "source-settings-reading-pdfs";
      await openSource(stage, "Example Album");
      await stage.click("source-settings-read-again");
      await stage.click("source-read-again-choice", { part: "pdfs" });
      await stage.picture("choice");
      await stage.click("source-read-again-start");
      await stage.read(/^It stopped before the end: The album service stopped answering\.$/mu);
      await stage.read(/^The PDFs already fetched are kept\.$/mu);
      await stage.picture("failed");
      await stage.click(`${reading}-retry`);
      await stage.read(/^4 checked, 2 added$/u);
      await stage.picture("reading");
      await stage.click(`${reading}-stop`);
      await stage.gone(reading);
      await stage.picture("stopped");
    },
  },
  {
    id: "source-read-whole",
    title: "See on its page that a source is read in one go",
    areas: ["sources"],
    starts: "pictures",
    async run(stage) {
      await openSource(stage, "Example Scans");
      await stage.read(/^Reading everything again for pictures$/u);
      await stage.read(/^This source is read in one go and can’t be stopped\.$/mu);
      await without(stage, "source-settings-reading-pictures-stop");
      await stage.picture("whole");
    },
  },
  {
    id: "picture-found",
    title: "Find a picture by what it shows, then open it",
    areas: ["library"],
    starts: "pictures",
    async run(stage) {
      await stage.click("sidebar-place-search");
      await stage.fill("library-search-input", "spoked wheels");
      await stage.press("Return");
      const result = await stage.titled("search-document-", "IMG_3002");
      await stage.picture("found");
      await stage.click(result);
      await stage.read(/Two spoked wheels lean against a brick wall\./u);
      await stage.read(/^Written by AI \(scripted-vision\)\. It can be wrong\.$/u);
      await stage.picture("document");
    },
  },
  {
    id: "picture-cited",
    title: "Ask about a picture and see it with its description among the sources",
    areas: ["ask"],
    starts: "pictures",
    async run(stage) {
      await stage.click("sidebar-place-ask");
      await stage.fill("chat-input", "Is there a photo of a bicycle?");
      await stage.press("Return");
      await stage.click(await stage.first("chat-citations-", GIVING_UP_MS));
      await stage.first("chat-document-");
      await stage.read(/Two spoked wheels lean against a brick wall\./u);
      await stage.picture("cited");
    },
  },
  {
    id: "pictures-off",
    title: "Delete the small copies of a source, then use no model for pictures any more",
    areas: ["models"],
    starts: "pictures",
    async run(stage) {
      const { albumSourceId: album } = await pictures();
      await openModel(stage, DESCRIPTIONS);
      await stage.click(`model-choice-${DESCRIPTIONS}-none`);
      await stage.read(/^Image descriptions are off$/u);
      await stage.picture("descriptions-off");
      await stage.back();
      await stage.click(`model-capability-${SEARCH}`);
      const question = "image-copies-delete-confirm";
      await stage.click(`image-copies-delete-${album}`);
      await stage.picture("delete");
      await stage.click(question, { part: "cancel" });
      await stage.gone(question);
      await stage.click(`image-copies-delete-${album}`);
      await stage.click(question, { part: "confirm" });
      await stage.read(/^3 pictures searchable$/u);
      await stage.gone(`image-copies-delete-${album}`);
      await stage.click(`model-choice-${SEARCH}-none`);
      await stage.read(/^Your pictures are found by their text only$/u);
      await stage.picture("off");
    },
  },
  {
    id: "silent-devices",
    title: "See which source fell silent and what it holds up, then answer for a phone nobody uses",
    areas: ["sources"],
    starts: "pictures",
    async run(stage) {
      await play("source-dates-stage");
      const open = async (source: string): Promise<void> => {
        await stage.click("sidebar-place-sources");
        await stage.click("sources-table", { part: `${source}:local` });
      };
      const wait = "source-settings-keep-waiting-";
      const stop = "source-settings-stop-waiting-";

      await open("example-mail");
      await stage.read(/^It has stopped reporting$/u);
      await stage.read(/^Holding up 1 watch$/u);
      await stage.read(/^Everything through /u);
      await stage.picture("stopped");

      await open("android-call-log");
      const kept = await stage.first(wait);
      await stage.read(/^On .*: Is this device still in use\?$/u);
      await stage.picture("asked");
      await stage.click(kept);
      await stage.read(/^On .*: It has stopped reporting$/u);
      await stage.gone(kept);

      await open("android-app-usage");
      const stopped = await stage.first(stop);
      await stage.click(stopped);
      await stage.read(/^On .*: Not waiting for this device$/u);
      await stage.gone(stopped);
      await stage.picture("set-aside");
      const again = await stage.first(wait);
      await stage.click(again);
      await stage.read(/^On .*: It has stopped reporting$/u);
      await stage.gone(again);
      await stage.picture("waited-for-again");
    },
  },
  {
    id: "recent-files",
    title: "See the files of a chat inside its row, open one, then open the chat for the rest",
    areas: ["sources"],
    starts: "pictures",
    async run(stage) {
      await play("conversation-files-stage");
      await stage.click("sidebar-place-sources");
      await stage.click("sources-table", {
        part: await stage.part("sources-table", "Example Chat"),
      });
      await stage.read(/^Rowing club$/u);
      await stage.read(/^Harvest supper$/u);
      const filesOf = async (chat: string) =>
        (await stage.titled("source-recent-", chat)).replace(
          "source-recent-",
          "source-recent-files-",
        );
      const club = await filesOf("Rowing club");
      const plan = await stage.part(club, "Saturday plan.pdf");
      await stage.picture("files");
      await stage.click(club, { part: plan });
      await stage.read(/^Saturday plan\.pdf$/u);
      await stage.picture("file");
      await stage.back();
      const supper = await filesOf("Harvest supper");
      await stage.click(supper, { part: await stage.part(supper, "25 more attachments") });
      await stage.read(/Here is everything from last night/u);
      await stage.picture("chat");
    },
  },
];
