// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
// @ts-expect-error — portal modules are plain JS.
import { isPlainNavigation, routeDestination, routeLabel } from "./navigation.js";

test("browser shortcuts, alternate targets and downloads keep native navigation", () => {
  expect(isPlainNavigation({ button: 0 })).toBe(true);
  expect(isPlainNavigation({ currentTarget: { target: { baseVal: "" } } })).toBe(true);
  expect(isPlainNavigation({ currentTarget: { target: { baseVal: "_blank" } } })).toBe(false);
  for (const property of ["ctrlKey", "metaKey", "shiftKey", "altKey", "defaultPrevented"]) {
    expect(isPlainNavigation({ button: 0, [property]: true })).toBe(false);
  }
  expect(isPlainNavigation({ button: 1 })).toBe(false);
  expect(isPlainNavigation({ currentTarget: { target: "_blank" } })).toBe(false);
  expect(isPlainNavigation({ currentTarget: { hasAttribute: () => true } })).toBe(false);
});

test("destination identity preserves focus for filter changes and detects detail navigation", () => {
  const people = { view: "people", tab: "list", query: "Maya" };
  expect(routeDestination(people)).toBe(routeDestination({ ...people, query: "Jamie", redirectTo: "/portal/people" }));
  expect(routeDestination(people)).not.toBe(routeDestination({ ...people, personId: "fictional-person" }));
  expect(routeDestination({ view: "settings", tab: "models" })).not.toBe(routeDestination({ view: "settings", tab: "devices" }));
});

test("titles name destinations without including filters or identifiers", () => {
  expect(routeLabel({ view: "settings", tab: "omnesis-md" })).toBe("OMNESIS.md · Settings");
  expect(routeLabel({ view: "debug", tab: "sql" })).toBe("SQL · Debug");
  expect(routeLabel({ view: "debug", tab: "brain", cognitionTab: "runs" })).toBe("Agent runs · Brain · Debug");
  expect(routeLabel({ view: "debug", tab: "brain", cognitionTab: "overview" })).toBe("Overview · Brain · Debug");
  expect(routeLabel({ view: "debug", tab: "brain", cognitionTab: "bootstrap" })).toBe("Discovery · Brain · Debug");
  expect(routeLabel({ view: "debug", tab: "brain", cognitionTab: "loops" })).toBe("Library · Brain · Debug");
  expect(routeLabel({ view: "settings", tab: "models", modelsSection: "backends" })).toBe("Backends · Models · Settings");
  expect(routeLabel({ view: "settings", tab: "models", modelsSection: "image-captioner" })).toBe("Image descriptions · Models · Settings");
  expect(routeLabel({ view: "agent", convoId: "opaque-id" })).toBe("Conversation");
  expect(routeLabel({ view: "privacy", directTab: true })).toBe("Direct · Audit");
  expect(routeLabel({ view: "search", query: "unpublished query" })).toBe("Search");
  expect(routeLabel({ view: "sources", addSource: true, sourceType: "example-notes" })).toBe("Add source · Sources");
  expect(routeLabel({ view: "recordings", recordingId: "fictional-recording" })).toBe("Recording · Recordings");
  expect(routeDestination({ view: "sources" })).not.toBe(routeDestination({ view: "sources", addSource: true }));
  expect(routeDestination({ view: "recordings" })).not.toBe(routeDestination({ view: "recordings", recordingId: "fictional-recording" }));
});

test("the approval hook detail has its own Access destination identity and accessible title", () => {
  const inventory = { view: "settings", tab: "access" };
  const detail = { ...inventory, accessApprovalHook: true };
  expect(routeDestination(inventory)).not.toBe(routeDestination(detail));
  expect(routeDestination(detail)).toBe(routeDestination({ ...detail, redirectTo: "/portal/settings/access/approval-hook", query: "ignored" }));
  expect(routeLabel(detail)).toBe("Approval hook · Access · Settings");
});
