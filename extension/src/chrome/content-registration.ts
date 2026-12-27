// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { CAPTURE_ORIGINS, hasCapturePermission } from "./host-permission.js";
import { loadCapturePermissionState } from "./storage.js";

export const CAPTURE_CONTENT_SCRIPT = {
  id: "omnesis-web-capture-v1",
  matches: CAPTURE_ORIGINS,
  js: ["content.js"],
  runAt: "document_idle",
  persistAcrossSessions: true,
} satisfies chrome.scripting.RegisteredContentScript;

interface ScriptingApi {
  getRegisteredContentScripts(filter: {
    ids?: string[];
  }): Promise<chrome.scripting.RegisteredContentScript[]>;
  registerContentScripts(scripts: chrome.scripting.RegisteredContentScript[]): Promise<void>;
  updateContentScripts(scripts: chrome.scripting.RegisteredContentScript[]): Promise<void>;
  unregisterContentScripts(filter: { ids?: string[] }): Promise<void>;
}

/** Keep dynamic capture injection in lockstep with optional HTTPS access. */
export async function syncCaptureContentScript(
  granted: boolean,
  scripting: ScriptingApi = chrome.scripting,
): Promise<void> {
  await syncContentScript(
    CAPTURE_CONTENT_SCRIPT.id,
    granted ? CAPTURE_CONTENT_SCRIPT : null,
    scripting,
  );
}

/**
 * Make the registration under `id` equal to `wanted`, or absent for null.
 * True when documents opened from now on get a script they did not get before.
 */
export async function syncContentScript(
  id: string,
  wanted: chrome.scripting.RegisteredContentScript | null,
  scripting: ScriptingApi = chrome.scripting,
): Promise<boolean> {
  const ids = [id];
  const registered = (await scripting.getRegisteredContentScripts({ ids })).find(
    (script) => script.id === id,
  );
  if (!wanted) {
    if (registered) await scripting.unregisterContentScripts({ ids });
    return false;
  }
  if (registered && sameRegistration(registered, wanted)) return false;
  if (registered) await scripting.updateContentScripts([wanted]);
  else await scripting.registerContentScripts([wanted]);
  return true;
}

function sameRegistration(
  left: chrome.scripting.RegisteredContentScript,
  right: chrome.scripting.RegisteredContentScript,
): boolean {
  return (
    arraysEqual(left.matches, right.matches) &&
    arraysEqual(left.js, right.js) &&
    left.runAt === right.runAt &&
    left.persistAcrossSessions === right.persistAcrossSessions
  );
}

function arraysEqual(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export async function hasCaptureContentScript(
  scripting: ScriptingApi = chrome.scripting,
): Promise<boolean> {
  return (await scripting.getRegisteredContentScripts({ ids: [CAPTURE_CONTENT_SCRIPT.id] })).some(
    (script) =>
      script.id === CAPTURE_CONTENT_SCRIPT.id && sameRegistration(script, CAPTURE_CONTENT_SCRIPT),
  );
}

/** Chrome access, dynamic injection, and the fail-closed storage mirror must agree. */
export async function hasCaptureAccess(
  readPermission: () => Promise<boolean> = hasCapturePermission,
  readRegistration: () => Promise<boolean> = hasCaptureContentScript,
  readMirroredState: () => Promise<boolean> = loadCapturePermissionState,
): Promise<boolean> {
  const [permission, registered, mirrored] = await Promise.all([
    readPermission(),
    readRegistration(),
    readMirroredState(),
  ]);
  return permission && registered && mirrored;
}
