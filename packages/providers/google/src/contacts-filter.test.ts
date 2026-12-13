// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a Google contact record carries for a filter to match on, and the list
 * the source publishes of the contact groups that exist.
 *
 * Every test drives the real source over a mocked People API. All names and
 * ids are invented.
 */

import { describe, test, expect, vi } from "vitest";
import { collectFilterList, validateDocumentEventProfile } from "@omnesis/source-sdk";
import { GoogleContactsSource, PERSON_FIELDS_SIGNATURE } from "./contacts.js";
import {
  GOOGLE_CONTACTS_GROUPS_FIELD,
  GOOGLE_CONTACTS_OUTPUT_REVISION,
  googleContactsDocumentEventProfile,
} from "./document-event-profiles.js";
import googleProvider from "./index.js";
import type { people_v1 } from "googleapis";
import type { DocumentInput } from "@omnesis/types";

const signal = new AbortController().signal;

/** An invented account's groups: two of Google's, two the owner made, over two pages. */
const GROUPS: people_v1.Schema$ContactGroup[] = [
  {
    resourceName: "contactGroups/myContacts",
    name: "myContacts",
    formattedName: "My Contacts",
    groupType: "SYSTEM_CONTACT_GROUP",
  },
  { resourceName: "contactGroups/starred", name: "starred", groupType: "SYSTEM_CONTACT_GROUP" },
  {
    resourceName: "contactGroups/5a1f",
    name: "Running club",
    formattedName: "Running club",
    groupType: "USER_CONTACT_GROUP",
  },
  { resourceName: "contactGroups/7c2e", name: "Suppliers", groupType: "USER_CONTACT_GROUP" },
];

function member(group: string): people_v1.Schema$Membership {
  return { contactGroupMembership: { contactGroupResourceName: group } };
}

function contact(id: string, groups: string[]): people_v1.Schema$Person {
  return {
    resourceName: `people/${id}`,
    etag: `etag-${id}`,
    names: [{ displayName: `contact ${id}` }],
    memberships: groups.map(member),
  };
}

/**
 * A source over an account whose contacts each call reads in turn, every call
 * a whole cycle: the first a bootstrap, the later ones the changes feed.
 */
function account(cycles: people_v1.Schema$Person[][]) {
  const source = new GoogleContactsSource({} as never, "maya.reeves@example.com");
  let call = 0;
  const connections = vi.fn((_request: people_v1.Params$Resource$People$Connections$List) => {
    const index = Math.min(call++, cycles.length - 1);
    return Promise.resolve({
      data: { connections: cycles[index], nextSyncToken: `sync-${index}` },
    });
  });
  const groups = vi.fn(({ pageToken }: { pageToken?: string }) =>
    Promise.resolve({
      data: pageToken
        ? { contactGroups: GROUPS.slice(2) }
        : { contactGroups: GROUPS.slice(0, 2), nextPageToken: "groups-2" },
    }),
  );
  Object.defineProperty(source, "people", {
    value: { people: { connections: { list: connections } }, contactGroups: { list: groups } },
    configurable: true,
  });
  return { source, connections, groups };
}

function groupsOf(doc: DocumentInput | undefined): unknown {
  return (doc?.metadata.extra as Record<string, unknown> | undefined)?.groupResourceNames;
}

describe("google-contacts: the groups of every contact record", () => {
  test("a contact carries the ids of its groups, and every id is in the list", async () => {
    const { source } = account([
      [
        contact("c1", ["contactGroups/myContacts", "contactGroups/5a1f"]),
        contact("c2", ["contactGroups/starred", "contactGroups/7c2e"]),
      ],
    ]);
    const result = await source.sync(null);
    const listed = new Set((await source.listContactGroups()).map((item) => item.id));

    expect(result.documents.map(groupsOf)).toEqual([
      ["contactGroups/myContacts", "contactGroups/5a1f"],
      ["contactGroups/starred", "contactGroups/7c2e"],
    ]);
    const carried = result.documents.flatMap((doc) => groupsOf(doc) as string[]);
    expect(carried.filter((id) => !listed.has(id))).toEqual([]);
  });

  test("a contact in no group carries an empty list, never an absent one", async () => {
    const { source } = account([[contact("c3", [])]]);
    const result = await source.sync(null);

    expect(groupsOf(result.documents[0])).toEqual([]);
  });

  test("a contact added to a group comes back through the changes feed with the new id", async () => {
    const { source, connections } = account([
      [contact("c1", ["contactGroups/myContacts"])],
      [contact("c1", ["contactGroups/myContacts", "contactGroups/7c2e"])],
    ]);
    const bootstrap = await source.sync(null);
    expect(bootstrap.cursor).toMatchObject({
      syncToken: "sync-0",
      personFieldsSignature: PERSON_FIELDS_SIGNATURE,
    });
    const settled = await source.sync(bootstrap.cursor);
    expect(connections.mock.calls[1]?.[0]).toMatchObject({ syncToken: "sync-0" });

    expect(groupsOf(settled.documents[0])).toEqual([
      "contactGroups/myContacts",
      "contactGroups/7c2e",
    ]);
  });
});

describe("google-contacts: the list of groups", () => {
  test("every group over every page, Google's own under the names Google shows", async () => {
    const { source, groups } = account([[]]);
    const items = await collectFilterList(() => source.listContactGroups(), { signal });

    expect(items).toEqual([
      { id: "contactGroups/5a1f", label: "Running club" },
      { id: "contactGroups/7c2e", label: "Suppliers" },
      { id: "contactGroups/myContacts", label: "My Contacts" },
      { id: "contactGroups/starred", label: "Starred" },
    ]);
    expect(groups).toHaveBeenCalledTimes(2);
  });

  test("a failed page throws instead of publishing part of the list", async () => {
    const { source, groups } = account([[]]);
    groups.mockImplementation(({ pageToken }: { pageToken?: string }) =>
      pageToken
        ? Promise.reject(new Error("unavailable"))
        : Promise.resolve({
            data: { contactGroups: GROUPS.slice(0, 2), nextPageToken: "groups-2" },
          }),
    );

    await expect(source.listContactGroups()).rejects.toThrow();
  });

  test("the source attaches the producer under the field its profile declares", async () => {
    const entry = googleProvider.sources.find((s) => s.id === "google-contacts");
    const instance = await entry!.create(
      { accountId: "maya.reeves@example.com" } as never,
      { auth: {}, accountId: "maya.reeves@example.com" } as never,
    );
    expect(Object.keys(instance.filterLists ?? {})).toEqual([GOOGLE_CONTACTS_GROUPS_FIELD]);
  });
});

describe("google-contacts: what the source declares", () => {
  test("groups are a membership field from revision 2", () => {
    const entry = googleProvider.sources.find((s) => s.id === "google-contacts");
    expect(entry?.contract?.outputRevision).toBe(GOOGLE_CONTACTS_OUTPUT_REVISION);
    expect(GOOGLE_CONTACTS_OUTPUT_REVISION).toBe(2);
    expect(entry?.resyncCost).toBeTruthy();
    expect(() =>
      validateDocumentEventProfile(googleContactsDocumentEventProfile, "google-contacts", {
        outputRevision: GOOGLE_CONTACTS_OUTPUT_REVISION,
        partitioned: false,
      }),
    ).not.toThrow();
    expect(googleContactsDocumentEventProfile.metadataFields?.filter((f) => f.filter)).toEqual([
      expect.objectContaining({
        path: GOOGLE_CONTACTS_GROUPS_FIELD,
        type: "string-array",
        filter: {
          capability: "membership",
          minVersion: 2,
          scope: "global",
          noun: { one: "label", many: "labels" },
          picker: "search",
        },
      }),
    ]);
  });
});
