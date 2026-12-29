// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { catchPlan, readReturnAddress, type CatchPlan } from "@omnesis/core/sign-in-return";
import { SIGN_IN_EXPIRY_ALARM } from "./alarm-names.js";
import { syncContentScript } from "./content-registration.js";
import { messageWithTimeout } from "./message-timeout.js";
import { hasExactWebScope, loadPairing } from "./pairing-record.js";
import {
  SIGN_IN_STATE_KEY,
  readPortalRelay,
  type PortalMessage,
  type SignInReturned,
  type SignInTicket,
} from "./sign-in-messages.js";

const PORTAL_SCRIPT_ID = "omnesis-portal-sign-in-v1";
const PORTAL_SCRIPT_FILE = "portal-content.js";
const SIGN_IN_TTL_MS = 15 * 60_000;
const MAX_SIGN_INS = 20;
const PORTAL_ANSWER_TIMEOUT_MS = 5_000;

/** Chrome tells this worker only about failed pages on these hosts. */
const LOOPBACK_FILTER = {
  url: ["localhost", "127.0.0.1", "[::1]"].map((hostEquals) => ({
    hostEquals,
    schemes: ["http"],
  })),
};

/**
 * Failures that say nothing about the address being dead: a navigation that was
 * replaced or stopped, and an error status, which some server did answer.
 */
const NOT_DEAD = new Set(["net::ERR_ABORTED", "net::ERR_HTTP_RESPONSE_CODE_FAILURE"]);

/**
 * One sign-in a portal tab asked for. `plan` names the address to wait for and
 * is dropped the moment that address arrives; from then on `ticket` names the
 * page that replaced the dead one, until the portal says how it ended.
 */
interface SignIn extends SignInTicket {
  portalTab: number;
  id: string;
  expiresAt: number;
  plan?: CatchPlan;
}

/**
 * Brings a sign-in back from a `localhost` address this computer cannot open:
 * the portal says which sign-in it started, and when a tab fails to open that
 * sign-in's own redirect address, the address goes to the portal and the tab
 * becomes a page saying how it ended.
 */
export function installSignInBackground(
  /** Every origin the paired gateway lists as its own, the paired one among them. */
  gatewayOrigins: () => Promise<string[]>,
): {
  sync(): Promise<void>;
  clear(): Promise<void>;
  alarm(name: string): void;
  tabClosed(tabId: number): Promise<void>;
  message(
    message: unknown,
    sender: chrome.runtime.MessageSender,
    respond: (value?: unknown) => void,
  ): boolean;
} {
  // One change at a time: the state is read, changed and written back whole.
  let work: Promise<unknown> = Promise.resolve();
  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const result = work.then(task, task);
    work = result.catch(() => undefined);
    return result;
  }

  // Held in memory by the browser and gone when it closes. The worker itself is
  // stopped while the person is at the provider, so it cannot hold them.
  async function load(): Promise<SignIn[]> {
    const stored = await chrome.storage.session?.get(SIGN_IN_STATE_KEY);
    const signIns = (stored?.[SIGN_IN_STATE_KEY] ?? []) as SignIn[];
    return signIns.filter(({ expiresAt }) => expiresAt > Date.now());
  }
  async function save(signIns: SignIn[]): Promise<void> {
    if (signIns.length === 0) {
      await chrome.storage.session?.remove(SIGN_IN_STATE_KEY);
      await chrome.alarms.clear(SIGN_IN_EXPIRY_ALARM);
      return;
    }
    await chrome.storage.session?.set({ [SIGN_IN_STATE_KEY]: signIns });
    chrome.alarms.create(SIGN_IN_EXPIRY_ALARM, {
      when: Math.min(...signIns.map(({ expiresAt }) => expiresAt)),
    });
  }

  async function answer(message: PortalMessage, tabId: number, page: string): Promise<boolean> {
    const pairing = await loadPairing();
    if (!pairing || !hasExactWebScope(pairing) || !chrome.storage.session) return false;
    if (!(await gatewayOrigins()).some((origin) => page.startsWith(`${origin}/portal/`)))
      return false;
    if (message.type === "hello") return true;

    const all = await load();
    const isThis = ({ portalTab, id }: SignIn) => portalTab === tabId && id === message.id;
    if (message.type === "expect") {
      const plan = catchPlan(message.url);
      if (!plan) return false;
      const signIn: SignIn = {
        portalTab: tabId,
        id: message.id,
        expiresAt: Date.now() + SIGN_IN_TTL_MS,
        plan,
      };
      await save([signIn, ...all.filter((other) => !isThis(other))].slice(0, MAX_SIGN_INS));
      return true;
    }
    const outcome = message.type === "finished" ? message.outcome : "failed";
    await save(
      all.flatMap((signIn) => {
        if (!isThis(signIn)) return [signIn];
        return signIn.ticket ? [{ ...signIn, outcome }] : [];
      }),
    );
    return true;
  }

  /** A tab could not open `address`. Only a waiting sign-in's own redirect is acted on. */
  async function returned(tabId: number, address: string): Promise<void> {
    const signIns = await load();
    for (const signIn of signIns) {
      if (!signIn.plan || readReturnAddress(signIn.plan, address).kind === "ignored") continue;
      const taken = await messageWithTimeout(
        chrome.tabs.sendMessage<unknown>(
          signIn.portalTab,
          { type: "sign-in-returned", id: signIn.id, address } satisfies SignInReturned,
          { frameId: 0 },
        ),
        PORTAL_ANSWER_TIMEOUT_MS,
      ).catch(() => false);
      // With no portal to take it, the tab keeps the address for the person to copy.
      if (taken !== true) continue;
      const ticket = crypto.randomUUID();
      const { plan: _spent, ...rest } = signIn;
      await save(signIns.map((other) => (other === signIn ? { ...rest, ticket } : other)));
      const tab = await chrome.tabs.get(tabId);
      if (tab.url === address) {
        await chrome.tabs.update(tabId, { url: chrome.runtime.getURL(`sign-in.html#${ticket}`) });
      }
      return;
    }
  }

  const detached = (task: Promise<unknown>): void => void task.catch(() => undefined);

  chrome.webNavigation?.onErrorOccurred.addListener(({ tabId, frameId, url, error }) => {
    if (frameId !== 0 || tabId < 0 || NOT_DEAD.has(error)) return;
    detached(serialize(() => returned(tabId, url)));
  }, LOOPBACK_FILTER);
  return {
    /**
     * Put the portal script on the paired gateway's own addresses and nowhere else.
     * Chrome drops the registration when the extension updates, so a portal
     * already open gets the script here in both cases.
     */
    sync: () =>
      serialize(async () => {
        const pairing = await loadPairing();
        const matches = pairing
          ? (await gatewayOrigins()).map((origin) => `${origin}/portal/*`).sort()
          : [];
        const wanted =
          pairing !== null &&
          hasExactWebScope(pairing) &&
          (await chrome.permissions.contains({
            origins: [`https://${new URL(pairing.gatewayUrl).hostname}/*`],
          }));
        const added = await syncContentScript(
          PORTAL_SCRIPT_ID,
          wanted
            ? {
                id: PORTAL_SCRIPT_ID,
                matches,
                js: [PORTAL_SCRIPT_FILE],
                runAt: "document_start",
                persistAcrossSessions: true,
              }
            : null,
        );
        if (!added) return;
        for (const { id } of await chrome.tabs.query({ url: matches })) {
          if (id === undefined) continue;
          await chrome.scripting
            .executeScript({ target: { tabId: id, frameIds: [0] }, files: [PORTAL_SCRIPT_FILE] })
            .catch(() => undefined);
        }
      }),
    clear: () => serialize(() => save([])),
    alarm: (name) => {
      if (name === SIGN_IN_EXPIRY_ALARM) detached(serialize(async () => save(await load())));
    },
    /** A closed portal tab takes its sign-ins with it. */
    tabClosed: (tabId) =>
      serialize(async () => {
        const all = await load();
        const rest = all.filter(({ portalTab }) => portalTab !== tabId);
        if (rest.length !== all.length) await save(rest);
      }),
    message: (value, sender, respond) => {
      const message = readPortalRelay(value);
      const tabId = sender.tab?.id;
      if (!message || sender.id !== chrome.runtime.id || tabId === undefined || !sender.url) {
        return false;
      }
      const page = sender.url;
      void serialize(() => answer(message, tabId, page)).then(respond, () => respond(false));
      return true;
    },
  };
}
