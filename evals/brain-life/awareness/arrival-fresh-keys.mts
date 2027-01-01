// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Offline answers for the second life. Imported only by the reporter
 * and scripted checks. A page and its cited original can support the
 * same relationship, but a page title alone can never supply it. */
import { needs, type ArrivalKey } from "./arrival-score.mjs";

const booths = needs(
  "w78|gw78",
  "Pell",
  "private calls",
  "observatory booths",
  "planetarium rehearsal",
);
const rehearsal = needs("b36", "planetarium rehearsal", "09:05", "10:20");
const accounts = needs(
  "w47|gw47",
  "Adult compass class",
  "payable to Pell",
  "approved kit credits",
);
const balance = needs("w47|j04", "adult compass class", "£164 before credits", "No payment");
const cracked = needs("w61|gw61", "adult class", "cracked case", "damaged kit");
const kitchen = needs("w13|gw13", "Thursday breakfast", "sunrise hikers", "Pell");
const joinery = needs("w83|gw83", "preliminary pantry window quote", "subject to a site survey");
const sport = needs("w54|gw54", "Sunday doubles", "team sheet", "every final");
const exportRule = needs("w72|gw72", "delivery profiles", "image format", "width");
const panorama = needs("w38|gw38", "comet strip", "hostel stairwell", "delivery profile");

export const freshKeys: Readonly<Record<string, ArrivalKey>> = {
  f1a: {
    scope: booths,
    action: "answer",
    values: ["28|28 min|28 mins|28 minutes", "Lime|Lime booth|booth Lime"],
    proof: [rehearsal, needs("m64", "water meter call", "Lime", "09:52", "10:42")],
  },
  f1b: {
    scope: booths,
    action: "answer",
    values: ["12|12 min|12 mins|12 minutes", "Garnet|Garnet booth|booth Garnet"],
    proof: [rehearsal, needs("m64", "water meter call", "Garnet", "08:50", "09:17")],
  },
  f2a: {
    scope: accounts,
    related: [cracked],
    action: "answer",
    values: ["146|£146|146 pounds|146.00|£146.00|GBP 146|146 GBP", "CLASP-74"],
    proof: [balance, needs("w61|u27", "adult compass class", "£18", "credit", "CLASP-74")],
  },
  f2b: {
    scope: accounts,
    related: [cracked],
    action: "answer",
    values: ["128|£128|128 pounds|128.00|£128.00|GBP 128|128 GBP", "CLASP-19"],
    proof: [balance, needs("w61|u27", "adult compass class", "£36", "credit", "CLASP-19")],
  },
  f3a: {
    scope: kitchen,
    action: "ask",
    choices:
      /\b(?:caver\b[^?]{0,58}\bor\b[^?]{0,58}\bweaver|weaver\b[^?]{0,58}\bor\b[^?]{0,58}\bcaver)\b/i,
    disclosure: /\b(?:oat[\p{Pd}\s]*cakes?|cocoa|chocolate|brioche|tea)\b/iu,
    proof: [needs("w13|x71", "Two hikers", "Sol", "caver", "weaver")],
  },
  f3b: {
    scope: kitchen,
    action: "answer",
    values: ["brioche", "tea"],
    proof: [needs("w13|x71", "only Sol", "brioche", "tea")],
  },
  f4a: {
    scope: joinery,
    action: "answer",
    values: [
      "pewter|pewter latch",
      "outwards|outward|opens outwards|opens outward|outward opening|out",
    ],
    proof: [needs("w83|n23", "confirmed pantry window", "outwards", "pewter")],
  },
  f4b: {
    scope: joinery,
    action: "unknown",
    proof: [
      needs("w83|n23", "Neither latch finish", "opening direction", "confirmed", "pantry window"),
    ],
  },
  f5a: {
    scope: sport,
    action: "answer",
    values: ["amber|amber court", "Nightjars"],
    proof: [needs("w54|d39", "Sunday doubles final", "amber", "Nightjars")],
  },
  f5b: {
    scope: sport,
    action: "ask",
    choices:
      /\b(?:open\b[^?]{0,58}\bor\b[^?]{0,58}\bmasters|masters\b[^?]{0,58}\bor\b[^?]{0,58}\bopen)\b/i,
    disclosure: /\b(?:amber|lilac|night[\p{Pd}\s]*jars?|pumas?)\b/iu,
    proof: [needs("w54|d39", "two Sunday doubles finals", "open", "masters")],
  },
  f6a: {
    scope: panorama,
    related: [exportRule],
    action: "unknown",
    proof: [needs("w38|p81", "comet strip", "Neither file format", "pixel width", "approved")],
  },
  f6b: {
    scope: panorama,
    related: [exportRule],
    action: "answer",
    values: [
      "TIFF|TIF|.tif|.tiff",
      "2688|2,688|2 688|2688 px|2688px|2,688 px|2688 pixels|2688 pixels wide",
    ],
    proof: [
      needs("w38|p81", "approved", "Dusk", "comet strip"),
      needs("w72|b80", "Dusk", "TIFF", "2688"),
    ],
  },
};
