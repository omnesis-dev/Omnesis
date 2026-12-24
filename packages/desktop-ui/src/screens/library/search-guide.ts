// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export interface Example {
  /** What the owner is told it finds. */
  readonly label: string;
  readonly query: string;
}

export const suggestions: readonly Example[] = [
  { label: "From last week", query: 'after:"last week"' },
  { label: "From me", query: "from:me" },
  { label: "Your notes", query: "type:note" },
];

export interface Topic {
  readonly title: string;
  readonly detail: string;
  readonly examples: readonly string[];
}

/** The filters the search understands, by what the owner wants to narrow. */
export const topics = (source: { id: string; type: string } | undefined): readonly Topic[] => [
  {
    title: "People",
    detail: "A name or an address. “me” is you, and a name of several words needs quotes.",
    examples: [
      "from:Maya",
      "from:maya@example.com",
      "to:me",
      'with:"Maya Reeves"',
      "from:Maya to:Jamie",
    ],
  },
  {
    title: "Kind of item",
    detail:
      "Also event, conversation, file, attachment, contact, bookmark, webpage, browsing-history, activity, document, reminder and project.",
    examples: ["type:email", "type:note", "type:task"],
  },
  {
    title: "Dates",
    detail: "A date, or words such as today, yesterday, last month and last year.",
    examples: ['after:"last week"', "before:2026-01-01"],
  },
  ...(source
    ? [
        {
          title: "Source",
          detail: "Every account of a source, or one of them by its exact name.",
          examples: [`source:${source.type}`, `source:${source.id}`],
        },
      ]
    : []),
  { title: "Tags", detail: "The tags an item has in its source.", examples: ["#work", "tag:work"] },
];

export const syntaxNote =
  "Repeat a filter to match either value. Different filters must all match. Quote a phrase for an " +
  "exact match. The words AND, OR and NOT aren’t supported as operators.";
