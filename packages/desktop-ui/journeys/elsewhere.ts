// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Another computer of the owner that asks to join the library the application keeps. */
export interface Newcomer {
  readonly name: string;
  /** The code it shows, once it asks. */
  code(): Promise<string>;
  /** Resolves once it was let in and has opened the library. */
  joined(): Promise<void>;
}

/**
 * What surrounds the computer the application runs on: its owner's browser and passkey, the service
 * that connects their computers, and those other computers. Everything runs on this computer, and the
 * application meets it over the network as it would the real thing.
 */
export interface Elsewhere {
  /** What the command that starts the application needs to know about it. */
  readonly environment: Readonly<Record<string, string>>;
  /** The owner keeps a library on another computer, linked to a new account of theirs. */
  keepLibrary(): Promise<void>;
  /** Creates an account with a passkey on the page the application opened, and connects its library. */
  createAccount(): Promise<void>;
  /** Signs in with the passkey on the page the application opened. */
  signIn(): Promise<void>;
  /** Approves, at the library on the other computer, the request that shows this code. */
  approve(code: string): Promise<void>;
  /** Whether the library on the other computer has a document with this word. */
  holds(word: string): Promise<boolean>;
  /** The version of the privacy policy with this name that the library on the other computer uses. */
  policyVersion(name: string): Promise<number | undefined>;
  /** Turns the library on the other computer off while this runs, and on again after it. */
  interrupt(meanwhile: () => Promise<void>): Promise<void>;
  /**
   * The owner removes the application's computer from the library on the other computer: only what
   * collects there, or all of its access.
   */
  remove(what: "collection" | "access"): Promise<void>;
  /** How the service that writes the library's answers behaves from now on. */
  assistant(how: "answers" | "refuses its key" | "breaks off"): Promise<void>;
  /** The owner makes their passkey the key to changes of the library on the other computer. */
  protect(): Promise<void>;
  /** Leaves the page the application opened to ask for the passkey, without confirming there. */
  ignoreConfirmation(): Promise<void>;
  /** Confirms a change with the passkey on the page the application opened. */
  confirm(): Promise<void>;
  /** Resolves once the page the application opened shows the owner's account with that library in it. */
  manageAccount(): Promise<void>;
  /** Another computer signs in with the owner's account to use and collect for their library. */
  arrive(): Promise<Newcomer>;
  /** A folder of notes on the application's computer. */
  notes(): Promise<string>;
  /** Writes `laterNote` into that folder. */
  writeNote(): Promise<void>;
  /** Whether the owner's programs on the application's computer may read the folder that one is in. */
  allowNotes(allowed: boolean): Promise<void>;
  /**
   * Copies into this folder the logs of the library on the other computer and of the service that
   * connects the computers. The application shows only a plain sentence when the library refuses
   * something; the library's log names the request, its status and its reason.
   */
  saveLogs(folder: string): Promise<void>;
  /** Ends everything. Throws when something asked for one of Omnesis's own services meanwhile. */
  close(): Promise<void>;
}

/** What a module named by a target exports to provide it. */
export type OpenElsewhere = (directory: string) => Promise<Elsewhere>;

/** The only note in `notes()`, until `writeNote()`. */
export const note = { title: "Greenhouse plan", word: "marigolds" } as const;
export const laterNote = { title: "Harvest list", word: "beetroot" } as const;
/** The only document of the library on the other computer. */
export const record = { title: "Boat club minutes", word: "regatta" } as const;
/** All that the library's scripted assistant ever answers. */
export const answer = "The regatta is on the second Saturday of June.";
