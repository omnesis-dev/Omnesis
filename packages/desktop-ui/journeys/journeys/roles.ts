// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { answer, laterNote, note, record, type Elsewhere } from "../elsewhere.js";
import type { AccountJourney } from "../journey.js";
import type { Stage } from "../stage.js";

/** Starting the library, its certificate and its connection take longer than a control to appear. */
const WORK_MS = 3 * 60_000;
const OBSIDIAN = "Obsidian Notes";
const NEEDS_ACCESS = `Omnesis needs permission to read ${OBSIDIAN}`;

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
  // One sign-in and one code, also for a computer that collects.
  await compare(stage, elsewhere);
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

/** A search answers from what the library has read so far, so one without the item is made again. */
async function find(stage: Stage, wanted: { title: string; word: string }): Promise<void> {
  const deadline = Date.now() + WORK_MS;
  await stage.click("sidebar-place-search");
  for (;;) {
    await stage.fill("library-search-input", wanted.word);
    await stage.press("Return");
    try {
      await stage.titled("search-document-", wanted.title, 5_000);
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
  }
}

/** Names the folder of notes on the page that adds it. */
async function chooseNotes(stage: Stage, elsewhere: Elsewhere): Promise<void> {
  const folder = await elsewhere.notes();
  await stage.click("sidebar-place-sources");
  await stage.click(await stage.first("add-source"));
  await stage.fill("add-source-search", "obsidian");
  // The computer's collector says what it can read once it has started.
  await stage.see("add-source-obsidian-notes", WORK_MS);
  await stage.click("add-source-obsidian-notes");
  await stage.fill("source-param-vaultPath", folder);
  await stage.picture("folder");
}

/** Adds the folder of notes and waits for it to be among the sources. */
async function addNotes(stage: Stage, elsewhere: Elsewhere): Promise<void> {
  await chooseNotes(stage, elsewhere);
  await stage.click("source-setup-continue");
  await notesAdded(stage);
}

async function notesAdded(stage: Stage): Promise<void> {
  await stage.see("source-setup-added", WORK_MS);
  await stage.picture("added");
  await stage.click("source-setup-done");
  await stage.click("sidebar-place-sources");
  await stage.part("sources-table", OBSIDIAN);
}

/** Opens the page of the folder of notes. */
async function openNotes(stage: Stage): Promise<void> {
  await stage.click("sidebar-place-sources");
  await stage.click("sources-table", { part: await stage.part("sources-table", OBSIDIAN) });
}

async function openCollecting(stage: Stage): Promise<void> {
  await stage.click("sidebar-place-settings");
  await stage.click("settings-collecting");
  await stage.see("collecting");
}

/** The library takes a new privacy policy from this computer, and the change of one of its rules. */
async function writePolicy(stage: Stage, elsewhere: Elsewhere): Promise<void> {
  const name = "Boat club";
  const openPolicies = async (): Promise<void> => {
    await stage.click("sidebar-place-assistants");
    await stage.click("assistant-policies");
  };
  await openPolicies();
  await stage.click("policies-new");
  await stage.fill("policy-create-name", name);
  await stage.click("policy-template-balanced");
  await stage.click("policy-create");
  await stage.gone("policy-create");
  await stage.click("policy-rule-0");
  await stage.click("policy-rule-existence", { part: "deny" });
  await stage.back();
  await stage.front(name);
  await stage.click("policy-review");
  await stage.see("policy-diff");
  await stage.picture("policy-changes");
  await stage.click("policy-save");
  await stage.gone("policy-save");
  await openPolicies();
  await stage.titled("policy-row-", name);
  await stage.read(/(?:^| · )version 2(?: · |$)/u);
  await stage.picture("policies");
  const version = await elsewhere.policyVersion(name);
  if (version !== 2)
    throw new Error(`The library on the other computer has "${name}" at version ${version}.`);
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
    areas: ["devices", "devices/waiting", "assistants"],
    starts: "account",
    async run(stage, elsewhere) {
      await create(stage, elsewhere);
      const newcomer = await elsewhere.arrive();
      // It asks once: to use the library and to collect for it.
      const code = await newcomer.code();
      await stage.click("sidebar-approvals");
      const { props } = await stage.see("device-code");
      if (props?.["text"] !== code)
        throw new Error(`The other computer shows ${code}, not ${String(props?.["text"])}.`);
      await stage.picture("asks-to-join");
      await stage.click("device-request-approve");
      await stage.gone("device-code");
      await newcomer.joined();
      await stage.click("sidebar-place-devices");
      await stage.titled("device-row-", newcomer.name);
      await stage.picture("devices");
    },
  },
  {
    id: "role-collect",
    title: "Join the library of another computer, collect a folder for it, stop, then start again",
    areas: ["setup", "sources/add", "library", "devices", "assistants/policies"],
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
      await writePolicy(stage, elsewhere);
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
      // An owner who changes their mind again signs in for it once more.
      await stage.click("sidebar-place-sources");
      await stage.click("sources-start-collecting");
      await stage.click("collecting-start");
      await elsewhere.signIn();
      await compare(stage, elsewhere);
      await stage.see("collecting-on", WORK_MS);
      await stage.picture("again");
      await find(stage, note);
    },
  },
  {
    id: "role-use",
    title: "Join the library of another computer only to search and ask, then collect after all",
    areas: ["setup", "library", "ask", "settings", "devices", "assistants/policies"],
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
      await writePolicy(stage, elsewhere);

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
  {
    id: "folder-denied",
    title: "Give Omnesis access to a folder when it is added, and again after it was taken away",
    areas: ["sources/permission", "sources/add"],
    starts: "account",
    async run(stage, elsewhere) {
      await create(stage, elsewhere);
      await chooseNotes(stage, elsewhere);
      await elsewhere.allowNotes(false);
      await stage.click("source-setup-continue");
      await stage.read(/^Vault path (?:cannot be read|does not exist): /u);
      await stage.gone("source-setup-added");
      await stage.picture("refused");
      await elsewhere.allowNotes(true);
      await stage.click("source-setup-continue");
      await notesAdded(stage);
      await find(stage, note);

      await elsewhere.allowNotes(false);
      await openNotes(stage);
      await stage.click("source-settings-collect");
      await stage.reads(NEEDS_ACCESS, WORK_MS);
      await stage.picture("lost");
      // Every other page says so too.
      await stage.click("sidebar-place-ask");
      await stage.reads("Omnesis needs your permission", WORK_MS);
      await stage.picture("reminded");
      await openNotes(stage);
      await stage.reads(NEEDS_ACCESS);
      await elsewhere.allowNotes(true);
      await elsewhere.writeNote();
      await stage.click("source-settings-fix");
      await stage.gone("source-settings-fix", WORK_MS);
      await stage.picture("again");
      await find(stage, laterNote);
      // What was collected before is still there.
      await find(stage, note);
    },
  },
  {
    id: "library-away",
    title: "Lose the library of another computer for a while, and go on where one was",
    areas: ["connection", "settings", "settings/nearby", "library"],
    starts: "account",
    async run(stage, elsewhere) {
      const draft = "When is the regatta?";
      await join(stage, elsewhere, "use");
      await stage.click("sidebar-place-ask");
      await stage.fill("chat-input", draft);
      await stage.click("sidebar-place-settings");
      await stage.read(/^Your library is connected$/u, WORK_MS);
      await elsewhere.interrupt(async () => {
        await stage.read(/^Omnesis couldn’t check your library$/u, WORK_MS);
        await stage.read(/^This (?:computer|PC) only uses your library\.$/u);
        // The library's own network is another way to it, so this page says how that stands.
        await stage.see("settings-nearby", WORK_MS);
        await stage.picture("away");
        await stage.click("sidebar-place-ask");
        await stage.reads(draft);
        await stage.click("sidebar-place-settings");
      });
      await stage.read(/^Your library is connected$/u, WORK_MS);
      await stage.picture("back");
      await stage.click("sidebar-place-ask");
      await stage.reads(draft);
      await stage.focused("chat-input");
      await stage.press("Return");
      await stage.read(new RegExp(answer, "u"), WORK_MS);
      await find(stage, record);
    },
  },
  {
    id: "answers-fail",
    title:
      "Ask while the AI service refuses, then breaks off, and get the answer once it works again",
    areas: ["ask"],
    starts: "account",
    async run(stage, elsewhere) {
      await join(stage, elsewhere, "use");
      await stage.click("sidebar-place-ask");
      await elsewhere.assistant("refuses its key");
      await stage.fill("chat-input", "When is the regatta?");
      await stage.press("Return");
      await stage.see("chat-failure-remedy", WORK_MS);
      await stage.picture("refused");
      await elsewhere.assistant("breaks off");
      await stage.click("chat-ask-again");
      await stage.read(/was cut off/u, WORK_MS);
      await stage.picture("broken-off");
      await elsewhere.assistant("answers");
      await stage.click("chat-ask-again");
      await stage.read(new RegExp(answer, "u"), WORK_MS);
      await stage.gone("chat-ask-again");
      await stage.picture("answered");
    },
  },
  {
    id: "removed-elsewhere",
    title: "Be removed from the library on another device, reconnect, then choose another library",
    areas: ["devices", "connection", "checklist", "lifecycle"],
    starts: "account",
    async run(stage, elsewhere) {
      await join(stage, elsewhere, "collect");
      await openCollecting(stage);
      await stage.see("collecting-stop", WORK_MS);
      await elsewhere.remove("collection");
      await stage.click("sidebar-place-setup");
      await stage.see("setup-reconnect", WORK_MS);
      await stage.picture("collection-removed");
      await stage.click("setup-reconnect");
      await stage.click("collecting-reconnect");
      await elsewhere.signIn();
      await compare(stage, elsewhere);
      await stage.see("collecting-on", WORK_MS);
      await addNotes(stage, elsewhere);
      await find(stage, note);

      await elsewhere.remove("access");
      await stage.see("pairing-repair-sign-in", WORK_MS);
      await stage.picture("access-removed");
      // Its owner may be done with that library instead.
      await stage.click("account-other-library");
      await stage.read(/Your library on the other computer/u);
      await stage.picture("other-library");
      await stage.click("settings-reset-confirm", { part: "confirm" });
      await stage.see("reset-setup", WORK_MS);
      await stage.click("reset-setup");
      await stage.startedAgain(WORK_MS);
      await stage.see("setup-welcome", WORK_MS);
      if (!(await elsewhere.holds(note.word)))
        throw new Error("The library on the other computer lost what this one collected.");
    },
  },
  {
    id: "passkey-change",
    title: "Open the account, then let a phone in, which the library allows only with the passkey",
    areas: ["connection/passkey", "away/account", "devices"],
    starts: "account",
    async run(stage, elsewhere) {
      await join(stage, elsewhere, "use");
      await stage.click("sidebar-place-settings");
      await stage.click("settings-manage-account");
      await elsewhere.manageAccount();

      await elsewhere.protect();
      await stage.click("sidebar-place-devices");
      await stage.click("devices-connect");
      await stage.click("connect-device-ios");
      await stage.see("passkey-message", WORK_MS);
      await stage.picture("asks");
      await elsewhere.ignoreConfirmation();
      await stage.click("passkey-cancel");
      await stage.read(/^Your passkey is needed for this change\. Nothing was changed\.$/u);
      await stage.gone("phone-pairing-qr");
      await stage.picture("cancelled");
      await stage.click("phone-pairing-create");
      await stage.see("passkey-message", WORK_MS);
      await elsewhere.confirm();
      await stage.see("phone-pairing-qr", WORK_MS);
      await stage.gone("passkey-message");
      await stage.picture("confirmed");
    },
  },
];
