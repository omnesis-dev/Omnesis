// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { answer, note, record, type Elsewhere } from "../elsewhere.js";
import type { AccountJourney } from "../journey.js";
import type { Stage } from "../stage.js";

/** Starting the library, its certificate and its connection take longer than a control to appear. */
const WORK_MS = 3 * 60_000;

/** The library lets this computer in after its owner compared the code on both. */
async function compare(stage: Stage, elsewhere: Elsewhere): Promise<void> {
  const { props } = await stage.see("comparison-code", WORK_MS);
  const code = String(props?.["text"]);
  await elsewhere.approve(code);
  await stage.picture("code");
  await stage.click("runtime-prompt-approve");
}

/** From a computer that never ran Omnesis to the open library of another one. */
async function join(stage: Stage, elsewhere: Elsewhere, how: "collect" | "use"): Promise<void> {
  await elsewhere.keepLibrary();
  await stage.see("setup-welcome", 60_000);
  await stage.click("find-library");
  await stage.see("join-choice");
  if (how === "use") await stage.click("join-choice", { part: "use" });
  await stage.picture("choice");
  await stage.click("join-sign-in");
  await elsewhere.signIn();
  await stage.click(await stage.first("runtime-prompt-choice-", WORK_MS));
  await elsewhere.signIn();
  await compare(stage, elsewhere);
  if (how === "collect") {
    await elsewhere.signIn();
    await stage.read(/^Step 2 of 2 · Check/u, WORK_MS);
    await compare(stage, elsewhere);
  }
  await stage.see("sidebar-place-search", WORK_MS);
}

/** Creates a library on this computer, for an owner who has no account yet. */
async function create(stage: Stage, elsewhere: Elsewhere): Promise<void> {
  await stage.see("setup-welcome", 60_000);
  await stage.click("create-library");
  await stage.click("use-this-computer");
  await stage.see("account-terms", WORK_MS);
  await stage.click("account-terms");
  await stage.click("connect-account");
  await elsewhere.createAccount();
  await stage.picture("connecting");
  await stage.see("sidebar-place-search", WORK_MS);
}

async function find(stage: Stage, wanted: { title: string; word: string }): Promise<void> {
  await stage.click("sidebar-place-search");
  await stage.fill("library-search-input", wanted.word);
  await stage.press("Return");
  await stage.titled("search-document-", wanted.title);
}

/** Adds the folder of notes and waits for its note to be in the library. */
async function addNotes(stage: Stage, elsewhere: Elsewhere): Promise<void> {
  const folder = await elsewhere.notes();
  await stage.click("sidebar-place-sources");
  await stage.click(await stage.first("add-source"));
  await stage.fill("add-source-search", "obsidian");
  await stage.click("add-source-obsidian-notes");
  await stage.fill("source-param-vaultPath", folder);
  await stage.picture("folder");
  await stage.click("source-setup-continue");
  await stage.see("source-setup-added", WORK_MS);
  await stage.picture("added");
  await stage.click("source-setup-done");
  await stage.click("sidebar-place-sources");
  await stage.part("sources-table", "Obsidian Notes");
}

async function openCollecting(stage: Stage): Promise<void> {
  await stage.click("sidebar-place-settings");
  await stage.click("settings-collecting");
  await stage.see("collecting");
}

export const rolesJourneys: readonly AccountJourney[] = [
  {
    id: "role-alone",
    title: "Create a library on this computer with a passkey, collect a folder and find its note",
    areas: ["setup", "sources/add", "library", "settings"],
    starts: "account",
    async run(stage, elsewhere) {
      await create(stage, elsewhere);
      await stage.picture("library");
      await addNotes(stage, elsewhere);
      await find(stage, note);
      await stage.picture("found");
      await stage.click("sidebar-place-settings");
      await stage.see("settings-connection");
      await stage.see("settings-room");
      await stage.see("settings-recovery-key");
      await stage.gone("settings-collecting");
      // The account and the certificate are real, so the library is reached from elsewhere.
      await stage.read(/^Your phone and other computers can reach your library\.$/u, WORK_MS);
      await stage.picture("settings");
    },
  },
  {
    id: "role-keep",
    title: "Let another computer into the library kept here and see it in Devices",
    areas: ["devices", "assistants"],
    starts: "account",
    async run(stage, elsewhere) {
      await create(stage, elsewhere);
      const newcomer = await elsewhere.arrive();
      // It asks twice: to use the library, then to collect for it.
      for (const purpose of ["use", "collect"]) {
        const code = await newcomer.code();
        await stage.click("sidebar-approvals");
        const { props } = await stage.see("device-code");
        if (props?.["text"] !== code)
          throw new Error(`The other computer shows ${code}, not ${String(props?.["text"])}.`);
        await stage.picture(`asks-to-${purpose}`);
        await stage.click("device-request-approve");
        await stage.gone("device-code");
      }
      await newcomer.joined();
      await stage.click("sidebar-place-devices");
      await stage.titled("device-row-", newcomer.name);
      await stage.picture("devices");
    },
  },
  {
    id: "role-collect",
    title: "Join the library of another computer, collect a folder for it, then stop collecting",
    areas: ["setup", "sources/add", "library", "devices"],
    starts: "account",
    async run(stage, elsewhere) {
      await join(stage, elsewhere, "collect");
      await stage.read(/^Remote library · /u);
      await stage.picture("library");
      await addNotes(stage, elsewhere);
      await stage.picture("sources");
      await find(stage, note);
      await stage.picture("found");
      // What other computers collected is there too.
      await find(stage, record);
      await openCollecting(stage);
      await stage.see("collecting-on");
      await stage.click("collecting-stop");
      await stage.see("collecting-data");
      await stage.picture("stopping");
      await stage.click("collecting-confirm-stop");
      await stage.gone("collecting-stop", WORK_MS);
      await stage.click("sidebar-place-sources");
      await stage.see("sources-uses-library-only");
      await stage.picture("stopped");
      await find(stage, note);
    },
  },
  {
    id: "role-use",
    title: "Join the library of another computer only to search and ask, then collect after all",
    areas: ["setup", "library", "ask", "settings", "devices"],
    starts: "account",
    async run(stage, elsewhere) {
      await join(stage, elsewhere, "use");
      await stage.picture("library");
      await find(stage, record);
      await stage.picture("found");
      await stage.click("sidebar-place-ask");
      await stage.fill("chat-input", "When is the regatta?");
      await stage.press("Return");
      await stage.read(new RegExp(answer, "u"), 60_000);
      await stage.picture("answer");

      await stage.click("sidebar-place-sources");
      await stage.see("sources-uses-library-only");
      await stage.gone("add-source");
      await stage.picture("sources");

      await stage.click("sidebar-place-settings");
      await stage.see("settings-collecting");
      // These are about the computer that keeps the library.
      for (const name of ["connection", "room", "awake", "recovery-key"])
        await stage.gone(`settings-${name}`);
      await stage.picture("settings");
      await stage.click("settings-tabs", { part: "backups" });
      await stage.see("backup-export");
      await stage.gone("backup-move");
      await stage.picture("backups");

      await openCollecting(stage);
      await stage.click("collecting-start");
      await elsewhere.signIn();
      await compare(stage, elsewhere);
      await stage.see("collecting-on", WORK_MS);
      await stage.picture("collecting");
      await addNotes(stage, elsewhere);
      await find(stage, note);
    },
  },
  {
    id: "role-leave",
    title: "Remove Omnesis from a joined computer, which leaves the library as it was",
    areas: ["lifecycle"],
    starts: "account",
    async run(stage, elsewhere) {
      await join(stage, elsewhere, "use");
      await stage.click("sidebar-place-settings");
      await stage.click("settings-remove");
      await stage.click("removal-choice", { part: "erase" });
      await stage.click("removal-confirm");
      await stage.read(/Your library on the other computer and your original files stay intact/u);
      await stage.picture("question");
      await stage.click("removal-question", { part: "confirm" });
      await stage.see("removal-quit", WORK_MS);
      await stage.picture("removed");
      if (!(await elsewhere.holds(record.word)))
        throw new Error("The library on the other computer lost its document.");
    },
  },
];
