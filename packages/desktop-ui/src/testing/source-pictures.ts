// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const LINE =
  'fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

/** The colour and the drawing of each invented kind of source, on a square of 24. */
const drawings: Readonly<Record<string, readonly [string, string]>> = {
  mail: ["#1f5fe0", `<g ${LINE}><path d="M5 7.5h14v9H5z"/><path d="m5 8 7 5 7-5"/></g>`],
  notes: ["#f0ab1c", `<path d="M8 8h8M8 12h8M8 16h5" ${LINE}/>`],
  files: ["#2f7de0", `<path d="M5 8h5l2 2h7v7.5H5z" fill="#fff"/>`],
  calendar: ["#d93b34", `<g ${LINE}><path d="M6 7h12v11H6zM6 11h12M9 5v3M15 5v3"/></g>`],
  chat: [
    "#1fae45",
    `<path d="M12 6c4 0 7 2.3 7 5.3s-3 5.3-7 5.3l-4 2 .6-2.8C6.4 14.8 5 13.2 5 11.3 5 8.3 8 6 12 6z" fill="#fff"/>`,
  ],
  reminders: [
    "#149a8b",
    `<g ${LINE}><circle cx="12" cy="12" r="6.5"/><path d="m9 12 2.2 2.2L15 10"/></g>`,
  ],
  steps: [
    "#e0356f",
    `<path d="M12 18s-6.5-3.8-6.5-8A3.5 3.5 0 0 1 12 8.3 3.5 3.5 0 0 1 18.5 10c0 4.2-6.5 8-6.5 8z" fill="#fff"/>`,
  ],
  web: [
    "#4353d8",
    `<g ${LINE}><circle cx="12" cy="12" r="6.5"/><path d="M5.5 12h13M12 5.5c3.5 4 3.5 9 0 13M12 5.5c-3.5 4-3.5 9 0 13"/></g>`,
  ],
  bank: ["#2f4b68", `<g ${LINE}><path d="m5 10 7-4 7 4zM7.5 11v5M12 11v5M16.5 11v5M5 18h14"/></g>`],
  photos: [
    "#7d45d8",
    `<g ${LINE}><path d="M5 7h14v10.5H5z"/><path d="m6 16 4-4 3 3 2-2 3 3"/></g>`,
  ],
  lab: ["#6a45e0", `<path d="M9.5 6h5M10.5 6v4.5L7 17.5h10l-3.5-7V6" ${LINE}/>`],
  wiki: ["#e0701c", `<path d="M8 6h8v12l-4-3-4 3z" fill="#fff"/>`],
};
const aliases: Readonly<Record<string, string>> = {
  albums: "photos",
  chats: "chat",
  maildir: "mail",
  pages: "web",
};

const svg = (glyph: string): Buffer =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="3 3 18 18">${glyph}</svg>`);
const dataUri = (glyph: string): string =>
  `data:image/svg+xml;base64,${svg(glyph).toString("base64")}`;

const SIGN = 'fill="none" stroke="#202020" stroke-width="2.4" stroke-linejoin="round"';
/** Invented signs: a library's own logos belong to real companies. */
const signs = [
  `<circle cx="12" cy="12" r="6" ${SIGN}/>`,
  `<path d="M12 5.5 18.5 17.5h-13z" ${SIGN}/>`,
  `<path d="M12 5 19 12l-7 7-7-7z" ${SIGN}/>`,
  `<path d="M6 6h5v5H6zM13 13h5v5h-5z" fill="#202020"/>`,
  `<path d="M7 6v12M12 9v9M17 6v12" ${SIGN}/>`,
  `<path d="M6 8c4-4 8 4 12 0M6 15c4-4 8 4 12 0" ${SIGN}/>`,
  `<path d="M8 6h8l3 6-3 6H8l-3-6z" ${SIGN}/>`,
];
const tints = ["#8a5cd6", "#d9603b", "#2f8f6b", "#3a6fd8"];

/** The logo a library keeps at a path: the same path always has the same sign. */
export function logoAt(path: string): { mime: string; data: Buffer; name: undefined } | undefined {
  if (!/^\/(?:model-logos|portal\/img\/agents)\//.test(path)) return undefined;
  const sum = [...path].reduce((total, letter) => (total * 3 + letter.charCodeAt(0)) % 9973, 0);
  const sign = signs[sum % signs.length]!;
  const glyph = path.startsWith("/model-logos/")
    ? sign
    : sign.replaceAll("#202020", tints[sum % tints.length]!);
  return { mime: "image/svg+xml", data: svg(glyph), name: undefined };
}

/** The logo of an invented kind of source, as a library sends one with every kind it knows. */
export function pictureOf(
  type: string,
): { imageDataUri: string; color: string; bgColor: string } | undefined {
  const drawing = drawings[aliases[type] ?? type];
  return drawing && { imageDataUri: dataUri(drawing[1]), color: drawing[0], bgColor: drawing[0] };
}

/** What a library says about the kinds of source above. */
export const sourceMeta = (): Record<string, object> =>
  Object.fromEntries(
    [...Object.keys(drawings), ...Object.keys(aliases)].map((type) => {
      const { imageDataUri, color } = pictureOf(type)!;
      return [type, { icon: imageDataUri, accentColor: color, bgColor: color }];
    }),
  );
