// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const LINE =
  'fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

/** The two colours and the drawing of each invented kind of source, on a square of 24. */
const drawings: Readonly<Record<string, readonly [string, string, string]>> = {
  mail: ["#4f9bff", "#1f5fe0", `<g ${LINE}><path d="M5 7.5h14v9H5z"/><path d="m5 8 7 5 7-5"/></g>`],
  notes: ["#ffd45c", "#f0ab1c", `<path d="M8 8h8M8 12h8M8 16h5" ${LINE}/>`],
  files: ["#6cb4ff", "#2f7de0", `<path d="M5 8h5l2 2h7v7.500H5z" fill="#fff"/>`],
  calendar: ["#ff7a70", "#d93b34", `<g ${LINE}><path d="M6 7h12v11H6zM6 11h12M9 5v3M15 5v3"/></g>`],
  chat: [
    "#5fe07a",
    "#1fae45",
    `<path d="M12 6c4 0 7 2.3 7 5.300s-3 5.3-7 5.300l-4 2 .6-2.800C6.4 14.8 5 13.2 5 11.3 5 8.3 8 6 12 6z" fill="#fff"/>`,
  ],
  reminders: [
    "#4fd6c4",
    "#149a8b",
    `<g ${LINE}><circle cx="12" cy="12" r="6.5"/><path d="m9 12 2.2 2.200L15 10"/></g>`,
  ],
  steps: [
    "#ff7da8",
    "#e0356f",
    `<path d="M12 18s-6.5-3.8-6.5-8A3.5 3.5 0 0 1 12 8.3 3.5 3.5 0 0 1 18.5 10c0 4.2-6.5 8-6.5 8z" fill="#fff"/>`,
  ],
  web: [
    "#7f9cff",
    "#4353d8",
    `<g ${LINE}><circle cx="12" cy="12" r="6.5"/><path d="M5.5 12h13M12 5.500c3.5 4 3.5 9 0 13M12 5.500c-3.5 4-3.5 9 0 13"/></g>`,
  ],
  bank: [
    "#5c7a99",
    "#2f4b68",
    `<g ${LINE}><path d="m5 10 7-4 7 4zM7.5 11v5M12 11v5M16.5 11v5M5 18h14"/></g>`,
  ],
  photos: [
    "#c18bff",
    "#7d45d8",
    `<g ${LINE}><path d="M5 7h14v10.500H5z"/><path d="m6 16 4-4 3 3 2-2 3 3"/></g>`,
  ],
  lab: ["#a58bff", "#6a45e0", `<path d="M9.5 6h5M10.5 6v4.500L7 17.500h10l-3.5-7V6" ${LINE}/>`],
  wiki: ["#ffa65c", "#e0701c", `<path d="M8 6h8v12l-4-3-4 3z" fill="#fff"/>`],
};
const aliases: Readonly<Record<string, string>> = {
  albums: "photos",
  chats: "chat",
  maildir: "mail",
  pages: "web",
};

const dataUri = ([light, dark, glyph]: readonly [string, string, string]): string => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
    `<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></linearGradient></defs>` +
    `<rect width="24" height="24" rx="5.5" fill="url(#g)"/>${glyph}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
};

/** The logo of an invented kind of source, as a library sends one with every kind it knows. */
export function pictureOf(type: string): { imageDataUri: string; color: string } | undefined {
  const drawing = drawings[aliases[type] ?? type];
  return drawing && { imageDataUri: dataUri(drawing), color: drawing[1] };
}

/** What a library says about the kinds of source above. */
export const sourceMeta = (): Record<string, object> =>
  Object.fromEntries(
    [...Object.keys(drawings), ...Object.keys(aliases)].map((type) => {
      const { imageDataUri, color } = pictureOf(type)!;
      return [type, { icon: imageDataUri, accentColor: color }];
    }),
  );
