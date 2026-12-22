// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const RULE = /@media\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)\s*\{/i;

/** Whether light marks read better on a colour, given as "#rrggbb". */
function isDark(colour: string): boolean {
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  return red! * 0.299 + green! * 0.587 + blue! * 0.114 < 128;
}

function endOfBlock(text: string, start: number): number {
  let depth = 1;
  for (let at = start; at < text.length; at++) {
    if (text[at] === "{") depth++;
    else if (text[at] === "}" && --depth === 0) return at;
  }
  return -1;
}

/**
 * Settles a drawing that changes with the colour scheme on the version for its background. The
 * toolkits of the desktops ignore the rule that a browser follows.
 */
export function svgOn(svg: string, background: string): string {
  const scheme = isDark(background) ? "dark" : "light";
  let rest = svg;
  let settled = "";
  for (let rule = RULE.exec(rest); rule; rule = RULE.exec(rest)) {
    const start = rule.index + rule[0].length;
    const end = endOfBlock(rest, start);
    if (end < 0) break;
    settled += rest.slice(0, rule.index);
    if (rule[1]!.toLowerCase() === scheme) settled += rest.slice(start, end);
    rest = rest.slice(end + 1);
  }
  return settled + rest;
}
