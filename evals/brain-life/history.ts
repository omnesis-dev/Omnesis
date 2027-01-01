// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../universes/sacha-bellamy/sources/", import.meta.url));
export interface Entry {
  id: string;
  channel: string;
  at: string;
  title: string;
  body: string;
}
const day = 86_400_000;

// Keep native rows intact, including senders, directions, currency signs and
// nested attachment descriptors. Do not expand nested arrays within an event.
function* rows(value: unknown, path: string): Generator<[string, unknown]> {
  if (Array.isArray(value)) {
    for (const [i, row] of value.entries()) yield [path + "/" + i, row];
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) yield* rows(child, path + "/" + key);
  }
}

export function* inventory(): Generator<Entry> {
  for (const channel of readdirSync(root).sort()) {
    for (const file of readdirSync(join(root, channel)).sort()) {
      if (!file.endsWith(".json") || file === "clock.json") continue;
      const json: unknown = JSON.parse(readFileSync(join(root, channel, file), "utf8"));
      for (const [id, row] of rows(json, channel + "/" + file)) {
        const data = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
        yield {
          id,
          channel,
          at: String(data.sentAt ?? data.date ?? data.timestamp ?? data.start ?? ""),
          title: String(data.subject ?? data.title ?? file),
          body: JSON.stringify(row),
        };
      }
    }
  }
}

function randomStream() {
  let state = 988273;
  return (range: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state * range) / 2 ** 32);
  };
}

export interface DaySummary {
  date: string;
  home: string;
  mode: string;
  programme: string;
  activeMinutes: number;
  steps: number;
  rideMetres: number;
  samples: number;
  peak: number;
  recovery: number;
}
export interface LifeDay {
  summary: DaySummary;
  events: Entry[];
}

// Counterfactual wearable + activity stream. Correlated signals, missingness,
// changing commute, rolling training load and recovery. No invented clinical
// interpretation. A missing interval is never a measurement of zero.
export function* history(): Generator<LifeDay> {
  const draw = randomStream();
  let fatigue = 0;
  let battery = 96;
  let rain = false;
  let previous = 63;
  for (let time = Date.parse("2016-09-01"); time < Date.parse("2026-10-03"); time += day) {
    const date = new Date(time).toISOString().slice(0, 10);
    const weekday = new Date(time).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const home =
      date < "2018-07-14"
        ? "Example Lane"
        : date < "2020-08-17"
          ? "Sample Terrace"
          : date < "2023-04-22"
            ? "Example Street"
            : "Fictional Gardens";
    const away = date >= "2019-07-01" && date < "2019-09-09";
    const moving = ["2018-07-14", "2020-08-17", "2023-04-22"].includes(date);
    const travel = !moving && (away || draw(100) < (weekend ? 12 : 2));
    rain = draw(100) < (rain ? 57 : 23);
    const offsite =
      travel ||
      moving ||
      weekend ||
      (date >= "2020-03-23" && (date < "2021-09-01" || weekday === 1 || weekday === 5));
    const mode = moving
      ? "move"
      : travel
        ? "trip"
        : weekend
          ? "local"
          : offsite
            ? "remote"
            : rain
              ? "rail"
              : "bike";
    const recovery = Math.round(100 - Math.min(85, fatigue));
    const run = !moving && !travel && recovery > 51 && [0, 2, 4].includes(weekday) && draw(10) > 1;
    const programme = run
      ? weekday === 0
        ? "long run"
        : weekday === 2
          ? "intervals"
          : "easy run"
      : moving
        ? "carry boxes"
        : travel
          ? "explore"
          : weekend
            ? "photo walk"
            : recovery < 50
              ? "rest"
              : "errands";
    const summary: DaySummary = {
      date,
      home,
      mode,
      programme,
      activeMinutes: 0,
      steps: 0,
      rideMetres: 0,
      samples: 0,
      peak: 0,
      recovery,
    };
    const events: Entry[] = [];
    const wake = (weekend ? 32 : 26) + draw(4);
    const start = wake + 2;
    const duration = run ? (weekend ? 5 + draw(3) : 2 + draw(2)) : 0;
    const leave = Math.max(start + duration, 33 + draw(3));
    const transit =
      home === "Example Lane"
        ? 3
        : home === "Sample Terrace"
          ? 2
          : home === "Example Street"
            ? 4
            : 3;
    const shiftEnd = leave + transit + 32 + draw(4);
    const outage = draw(115) === 0;
    for (let quarter = 0; quarter < 96; quarter++) {
      const at = new Date(time + quarter * 900000).toISOString();
      const commuting =
        !offsite &&
        ((quarter >= leave && quarter < leave + transit) ||
          (quarter >= shiftEnd && quarter < shiftEnd + transit));
      const workout = quarter >= start && quarter < start + duration;
      const activity =
        quarter < wake || quarter > 92
          ? "sleep"
          : workout
            ? programme
            : commuting
              ? mode
              : moving && quarter >= 36 && quarter < 67
                ? "carry boxes"
                : (weekend || travel) && quarter >= 42 && quarter < 52
                  ? run
                    ? "photo walk"
                    : programme
                  : quarter >= 50 && quarter < 53
                    ? "lunch walk"
                    : quarter >= 74 && quarter < 78
                      ? "cooking"
                      : quarter > 78
                        ? "leisure"
                        : weekend || travel
                          ? "rest"
                          : "desk";
      const walking = ["carry boxes", "explore", "photo walk", "lunch walk"].includes(activity);
      const bike = activity === "bike";
      const target = workout
        ? (activity === "intervals" && quarter % 2 ? 166 : 141) + draw(9)
        : bike
          ? 116 + draw(15)
          : walking
            ? 98 + draw(14)
            : activity === "sleep"
              ? 51 + draw(6)
              : 64 + draw(15);
      previous = Math.round(0.26 * previous + 0.74 * target + fatigue / 22);
      const cadence = workout
        ? 152 + draw(21)
        : walking
          ? 52 + draw(50)
          : bike || activity === "sleep"
            ? 0
            : activity === "rail"
              ? 8 + draw(25)
              : draw(6);
      if (outage) continue;
      if (battery <= 5 || (battery < 35 && activity === "desk" && quarter === 40)) {
        events.push({
          id: at,
          at,
          channel: "device",
          title: "Charge cycle",
          body: JSON.stringify({ remaining: battery, after: 100, activity }),
        });
        battery = 100;
        continue;
      }
      battery -= workout || bike ? 3 : draw(2);
      if (draw(200) === 0) continue;
      const steps = cadence * 15;
      const ride = bike ? 3100 + draw(1500) : 0;
      summary.steps += steps;
      summary.rideMetres += ride;
      summary.samples++;
      summary.peak = Math.max(summary.peak, previous);
      if (walking || workout || bike) summary.activeMinutes += 15;
      events.push({
        id: at,
        at,
        channel: "wearable",
        title: activity,
        body: JSON.stringify({ steps, rideMetres: ride, bpm: previous, charge: battery }),
      });
    }
    fatigue = fatigue * 0.56 + summary.activeMinutes / 5 + draw(6);
    yield { summary, events };
  }
}
