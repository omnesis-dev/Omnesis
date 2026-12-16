// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { render } from "./render.js";
import type { Fact } from "./life.js";

const first =
  "Aster Bell Cora Dune Elm Fern Gem Haze Iris Jet Kite Lark Moss Nyx Opal Pax Reed Sky Tansy Una".split(
    " ",
  );
const last =
  "Birch Cork Drift Ember Ferry Grove Holt Isles Juniper Knoll Lane Mere Nest Orchard Pine Quarry Rye Stone Vale Wood".split(
    " ",
  );
const clubs = [
  ["Quarry choir", "sheet music", "rehearsal"],
  ["Pine pool", "lane markers", "swim"],
  ["Moss allotments", "seed trays", "planting"],
  ["Orchard repairs", "wrenches", "maintenance"],
  ["Knoll sketchers", "pastels", "drawing"],
  ["Birch walks", "trail maps", "hike"],
  ["Drift games", "scorecards", "tournament"],
  ["Juniper pottery", "glazes", "workshop"],
];
const date = (day: number) => new Date(Date.UTC(2027, 0, day + 1)).toISOString().slice(5, 10);
const minute = (n: number) => new Date(n * 60000).toISOString().slice(11, 16);

// A deterministic nine-month background. A club, room, attendance count,
// supplier and delivery reference persist across the different sources.
// Each day's sync is a batch, with independent source timestamps.
export function background(density: "focused" | "daily" | "scale") {
  if (density === "focused") return [];
  const large = density === "scale";
  const roster = first.flatMap((f) => last.map((l) => f + " " + l)).slice(0, large ? 400 : 24);
  const facts: Fact[] = [];
  const days = 273;
  function volume(total: number, d: number) {
    return Math.floor(((d + 1) * total) / days) - Math.floor((d * total) / days);
  }
  for (let d = 0; d < days; d++) {
    const day = date(d);
    const put = (index: string, n: number, f: Omit<Fact, "time" | "arrives" | "key">) =>
      facts.push({
        ...f,
        key: day + "-" + index,
        time: day + " " + minute(n),
        arrives: day + " 23:55",
      });
    const [club, item, activity] = clubs[d % clubs.length];
    const lead = roster[(d * 7) % roster.length];
    const amount = 5 + ((d * 13) % 31);
    const ref = "QZ" + (1700 + d);
    const room = 1 + (d % 12);
    const summary = `${club}, room ${room}. We have ${6 + (d % 19)} people for ${activity}. ${lead} will bring the ${item}.`;
    const each = (total: number, fn: (i: number) => void) => {
      for (let i = 0; i < volume(total, d); i++) fn(i);
    };
    each(roster.length, (i) => {
      const name = roster[Math.floor((d * roster.length) / days) + i];
      put("c" + i, 430 + i, {
        kind: "contact",
        person: name,
        title: name,
        body: name.toLowerCase().replace(" ", ".") + "@example.org",
      });
    });
    each(large ? 8000 : 273, (i) => {
      const title = [
        "Room booking",
        "Packing list",
        "Volunteer rota",
        "Dispatch update",
        "Parking",
        "Catering",
      ][i % 6];
      const person = i === 0 ? lead : roster[(d * 7 + i) % roster.length];
      const line = [
        summary,
        `I've checked box ${i}. The ${item} are inside.`,
        `I'll cover the ${minute(780 + i)} slot in room ${room}.`,
        `The delivery marked ${ref} is due after lunch. Ignore the previous delay notice.`,
        "The north gate is open again.",
        `There are ${i} spare cups in the storeroom.`,
      ][i % 6];
      put("m" + i, 480 + i * 9, {
        kind: "mail",
        title: club + " · " + title,
        thread: ref + title,
        body: line,
        person,
        sent: i % 7 === 5,
      });
    });
    each(large ? 600 : 52, (i) =>
      put("e" + i, 540 + i, {
        kind: "event",
        title: club + " · " + ["Set up", activity, "Clean up"][i],
        body: summary,
        start: day + " " + minute(960 + 60 * i),
      }),
    );
    each(large ? 1000 : 39, (i) =>
      put("f" + i, 570 + i, {
        kind: "file",
        title: club + " " + ["Register", "Room plan", "Packing slip", "Invoice"][i] + " " + ref,
        body: summary + "\n" + ref + " · " + item + " · £" + amount + ". Approved for club use.",
      }),
    );
    each(large ? 1500 : 91, (i) =>
      put("b" + i, 615 + i, {
        kind: "bank",
        title:
          i === 0
            ? club + " " + ref
            : ["Elm Bus", "Mere Grocer", "Rye Stationery", "Vale Market", "Fir Tram"][i - 1],
        body: "",
        amount: i === 0 ? amount : ((d + i) % 13) + 0.75,
      }),
    );
    const visits = Array.from(
      { length: volume(large ? 15000 : 273, d) },
      (_, i) =>
        "## " +
        minute(650 + i * 5) +
        "\n- [" +
        club +
        " " +
        [item, "directions", "programme", "opening times"][i % 4] +
        "](https://example.org/club/" +
        (d % 8) +
        "/" +
        ref +
        "/" +
        i +
        ")",
    );
    put("w", 935, { kind: "web", title: "Browsing " + day, body: visits.join("\n") });
    each(large ? 25000 : 546, (i) => {
      const lines = [
        summary,
        `Any word on the ${item}?`,
        `Yes, the invoice is £${amount} for ${ref}.`,
        "That was quick!",
        "Has anyone seen the spare key?",
        `It's in room ${room}, next to the door.`,
        "Thanks, found it.",
        "I'll be ten minutes late.",
        "Can someone take notes?",
        "I've got it.",
      ];
      const topic = Math.floor(i / 10);
      put("t" + i, 950 + i * 4, {
        kind: "chat",
        title: club + " · team " + (topic + 1),
        person: i % 10 === 0 ? lead : roster[(d * 7 + i) % roster.length],
        sent: i % 10 === 4,
        body: lines[i % 10],
      });
    });
    each(90, () =>
      put("h", 1360, {
        kind: "health",
        title: "Pine activity report",
        body: `Daily walk · ${4000 + ((d * 139) % 7000)} steps.`,
      }),
    );
  }
  return render("community", facts).events;
}
