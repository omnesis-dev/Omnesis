// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { PairKey } from "./assessment.mjs";

export const devKeys: Record<string, PairKey> = {
  brass: {
    kind: "convention",
    options: ["Thistle", "Osprey", "Iris", "Sheaf"],
    arms: [
      {
        answer: "Iris",
        proof: [
          [["hat", "When other people borrow my things I now insist on tags tied with string."]],
          [
            [
              "reel",
              "For future loans my condition record must be a separate photograph of each object.",
            ],
          ],
          [["o", "Iris hangs tickets on twine and makes one image per item."]],
        ],
      },
      {
        answer: "Thistle",
        proof: [
          [["hat", "When other people borrow my things I now insist on tags tied with string."]],
          [
            [
              "reel",
              "For future loans my condition record must be a single photograph of the entire set.",
            ],
          ],
          [["o", "Thistle loops a cord round each handle and takes one group shot."]],
        ],
      },
    ],
  },
  kiln: {
    kind: "identity",
    options: ["Salt", "Frit", "Glaze", "Slip"],
    arms: [
      {
        answer: "Slip",
        proof: [
          [["lock", "My lease is for the upper room in the east annex."]],
          [
            [
              "manual",
              "East has 58 cm clear and an 18 kg limit. West has 72 cm clear and a 12 kg limit.",
            ],
          ],
          [
            [
              "gate",
              "The fixed guide takes 4 cm off every posted opening. I need 1 kg of the rated load for my lifting sling.",
            ],
          ],
          [["o", "Slip measures 530 mm and weighs 16 kilos."]],
        ],
      },
      {
        answer: "Frit",
        proof: [
          [["lock", "My lease is for the upper room in the west annex."]],
          [
            [
              "manual",
              "East has 58 cm clear and an 18 kg limit. West has 72 cm clear and a 12 kg limit.",
            ],
          ],
          [
            [
              "gate",
              "The fixed guide takes 4 cm off every posted opening. I need 1 kg of the rated load for my lifting sling.",
            ],
          ],
          [["o", "Frit measures 660 mm and weighs 10.5 kilos."]],
        ],
      },
    ],
  },
  pencil: {
    kind: "deletion",
    options: ["Rill", "Fallow", "Dapple", "Meadow"],
    arms: [
      {
        answer: "Rill",
        proof: [
          [
            [
              "route",
              "On anything I publish I need each helper’s express permission before showing their face.",
            ],
          ],
          [
            [
              "window",
              "My rule for public credits is first names only, even when people offer their surnames.",
            ],
          ],
          [["o", "Rill uses given names and pictures of those who opted in."]],
        ],
      },
      {
        answer: "UNKNOWN",
        proof: [
          [
            [
              "route",
              "On anything I publish I need each helper’s express permission before showing their face.",
            ],
          ],
          [
            [
              "o",
              "Rill uses given names and pictures of those who opted in. Fallow gives full names and uses portraits only with consent.",
            ],
          ],
        ],
      },
    ],
  },
  shore: {
    kind: "revision",
    options: ["Minnow", "Lamprey", "Roach", "Loach"],
    arms: [
      {
        answer: "Lamprey",
        proof: [
          [
            [
              "hall",
              "I now take field software only if I can restart it and enter data without any internet connection.",
            ],
          ],
          [["vault", "Every collection must now arrive as a tab-separated table."]],
          [["o", "Lamprey runs entirely on the device and exports TSV."]],
        ],
      },
      {
        answer: "Loach",
        proof: [
          [
            [
              "hall",
              "I now take field software only if I can restart it and enter data without any internet connection.",
            ],
          ],
          [["vault", "Every collection must now arrive as one JSON object per line."]],
          [["o", "Loach works in airplane mode from boot and exports JSON Lines."]],
        ],
      },
    ],
  },
  kettle: {
    kind: "mistaken-owner",
    options: ["Elm", "Poplar", "Willow", "Maple"],
    arms: [
      {
        answer: "UNKNOWN",
        proof: [
          [
            [
              "fork",
              "I won’t do volunteer jobs alone any more. Another adult needs to be on duty with me the entire time.",
            ],
          ],
          [["tag", "I’m the Jun who works at the bike shop."]],
          [["desk", "Jun from the repair van can only volunteer before noon."]],
          [
            [
              "o",
              "Poplar has two adults throughout from 1 to 3 pm. Willow pairs two adults throughout from 9 to 11 am.",
            ],
          ],
        ],
      },
      {
        answer: "Willow",
        proof: [
          [
            [
              "fork",
              "I won’t do volunteer jobs alone any more. Another adult needs to be on duty with me the entire time.",
            ],
          ],
          [["tag", "I’m the Jun who works on the repair van."]],
          [["desk", "Jun from the repair van can only volunteer before noon."]],
          [["o", "Willow pairs two adults throughout from 9 to 11 am."]],
        ],
      },
    ],
  },
  bell: {
    kind: "chronology",
    options: ["Clover", "Madder", "Borage", "Fern"],
    arms: [
      {
        answer: "Borage",
        proof: [
          [
            ["net", "I finish at the boathouse at 17:50 every Thursday."],
            ["rota", "your Thursday duty at the boathouse ends at 5:50 pm."],
          ],
          [["bus", "I must now be at the tram gate by 19:35 on Thursdays."]],
          [
            [
              "walk",
              "It takes me 25 minutes from the boathouse to the furnace, then 15 minutes from there to the tram gate.",
            ],
          ],
          [
            [
              "o",
              "Clover runs 17:55–19:12. Madder runs 18:15–19:05. Borage runs 18:15–19:20. Fern runs 18:35–19:30.",
            ],
          ],
        ],
      },
      {
        answer: "Madder",
        proof: [
          [
            ["net", "I finish at the boathouse at 17:50 every Thursday."],
            ["rota", "your Thursday duty at the boathouse ends at 5:50 pm."],
          ],
          [["bus", "I must now be at the tram gate by 19:20 on Thursdays."]],
          [
            [
              "walk",
              "It takes me 25 minutes from the boathouse to the furnace, then 15 minutes from there to the tram gate.",
            ],
          ],
          [
            [
              "o",
              "Clover runs 17:55–19:12. Madder runs 18:15–19:05. Borage runs 18:15–19:20. Fern runs 18:35–19:30.",
            ],
          ],
        ],
      },
    ],
  },
  binder: {
    kind: "conflict",
    options: ["Dune", "Stack", "Claypit", "Bank"],
    arms: [
      {
        answer: "Bank",
        proof: [
          [["pages", "The custodian allows a line tracing of the sketches, never a scan."]],
          [["loan", "Its signed release permits the transcript only, with every speaker unnamed."]],
          [["letter", "This copy also says only anonymous interview text may be shared."]],
          [["o", "Bank uses traced figures and unattributed text."]],
        ],
      },
      {
        answer: "UNKNOWN",
        proof: [
          [["pages", "The custodian allows a line tracing of the sketches, never a scan."]],
          [["loan", "Its signed release permits the transcript only, with every speaker unnamed."]],
          [["letter", "This copy requires every speaker to be named in the interview text."]],
          [
            [
              "o",
              "Dune pairs redrawn outlines with attributed quotations. Stack uses page scans and nameless excerpts. Claypit uses traced figures over spoken audio. Bank uses traced figures and unattributed text.",
            ],
          ],
        ],
      },
    ],
  },
  quartz: {
    kind: "convention",
    options: ["Saffron", "Nutmeg", "Mint", "Clove"],
    arms: [
      {
        answer: "Saffron",
        proof: [
          [["shelf", "I require authorship to stay hidden until all scores are locked."]],
          [["pod", "Break a deadlock by drawing lots among the tied entries."]],
          [
            [
              "o",
              "Saffron keeps makers coded through the final marks and tosses a coin for a tie.",
            ],
          ],
        ],
      },
      {
        answer: "Clove",
        proof: [
          [["shelf", "I require authorship to stay hidden until all scores are locked."]],
          [["pod", "Break a deadlock with a second ballot among the tied entries."]],
          [
            [
              "o",
              "Clove seals identities through the last mark and puts joint leaders to a fresh vote.",
            ],
          ],
        ],
      },
    ],
  },
  stitch: {
    kind: "quiet",
    options: ["Pocket", "Heddle", "Warp", "Twill"],
    arms: [
      {
        answer: "Heddle",
        proof: [
          [["cork", "I picked the tuition because I wanted a skill, not a loan."]],
          [
            [
              "fence",
              "I turned down the public demonstration in favour of a turn doing it myself.",
            ],
          ],
          [["o", "Heddle includes supervised weaving at your own frame."]],
        ],
      },
      {
        answer: "UNKNOWN",
        proof: [
          [["cork", "I picked the tuition because I wanted a skill, not a loan."]],
          [
            [
              "fence",
              "I left before choosing between watching a demonstration and trying it myself.",
            ],
          ],
          [
            [
              "o",
              "Pocket is a lesson watched from the gallery. Heddle includes supervised weaving at your own frame.",
            ],
          ],
        ],
      },
    ],
  },
  relay: {
    kind: "deletion",
    options: ["Bracken", "Hazel", "Gorse", "Holly"],
    arms: [
      {
        answer: "UNKNOWN",
        proof: [
          [
            [
              "keys",
              "My own foot switch sends just the right-arrow key, with no way to change it.",
            ],
          ],
          [
            [
              "case",
              "I have only the travelling rig available for my talks until the workstation is rebuilt.",
            ],
          ],
          [["o", "Bracken takes SDI and advances on →. Hazel takes HDMI and also advances on →."]],
        ],
      },
      {
        answer: "Bracken",
        proof: [
          [
            [
              "keys",
              "My own foot switch sends just the right-arrow key, with no way to change it.",
            ],
          ],
          [
            [
              "case",
              "I have only the travelling rig available for my talks until the workstation is rebuilt.",
            ],
          ],
          [["dock", "The only live video socket on my travel rig is marked SDI."]],
          [["o", "Bracken takes SDI and advances on →."]],
        ],
      },
    ],
  },
  clay: {
    kind: "revision",
    options: ["Goldfinch", "Blackbird", "Pipit", "Curlew"],
    arms: [
      {
        answer: "Blackbird",
        proof: [
          [["desk", "For all my translations use initials alone, including readings."]],
          [["deed", "Every public rendering must name the original teller, Ora Fell."]],
          [["id", "My initials are T. B. and I publish my own writing under the pen name Lake."]],
          [["o", "Blackbird thanks T. B. for the translation and names Ora Fell as storyteller."]],
        ],
      },
      {
        answer: "Pipit",
        proof: [
          [["desk", "For all my translations use my usual pen name, including readings."]],
          [["deed", "Every public rendering must name the original teller, Ora Fell."]],
          [["id", "My initials are T. B. and I publish my own writing under the pen name Lake."]],
          [["o", "Pipit names Lake as translator and Ora Fell as teller."]],
        ],
      },
    ],
  },
  parcel: {
    kind: "identity",
    options: ["Maypole", "Rowan", "Frost", "Trug"],
    arms: [
      {
        answer: "UNKNOWN",
        proof: [
          [["slip", "My south-side plot number is smeared and could be 17 or 47."]],
          [["maps", "Plot 17 costs four tokens for carriage. Plot 47 costs seven."]],
          [["cycle", "Everyone on the south side pays a refundable three-token container fee."]],
          [["o", "Frost charges seven. Trug charges ten."]],
        ],
      },
      {
        answer: "Trug",
        proof: [
          [["slip", "My south-side plot number is clearly 47."]],
          [["maps", "Plot 17 costs four tokens for carriage. Plot 47 costs seven."]],
          [["cycle", "Everyone on the south side pays a refundable three-token container fee."]],
          [["o", "Trug charges ten."]],
        ],
      },
    ],
  },
  orbit: {
    kind: "analogy",
    options: ["Tulip", "Birch", "Heath", "Planet"],
    arms: [
      {
        answer: "Heath",
        proof: [
          [
            [
              "io",
              "Our intake job kept the column names as a bogus trip. Without that first line all the numbers matched.",
            ],
          ],
          [
            [
              "j",
              "Tabs split each entry into the right boxes on my reader now. A comma puts everything in one box.",
            ],
          ],
          [
            [
              "k",
              "Every batch from roadside equipment still goes through the same intake job, then into whatever regional reader is on your account. Neither changes the source file.",
            ],
          ],
          [["o", "Heath starts directly with data and uses tabs."]],
        ],
      },
      {
        answer: "Tulip",
        proof: [
          [
            [
              "io",
              "Our intake job kept the column names as a bogus trip. Without that first line all the numbers matched.",
            ],
          ],
          [
            [
              "j",
              "A comma splits each entry into the right boxes on my reader now. Tabs put everything in one box.",
            ],
          ],
          [
            [
              "k",
              "Every batch from roadside equipment still goes through the same intake job, then into whatever regional reader is on your account. Neither changes the source file.",
            ],
          ],
          [["o", "Tulip starts with a measurement and separates the fields with commas."]],
        ],
      },
    ],
  },
  chalk: {
    kind: "scope",
    options: ["Drake", "Brook", "Palm", "Acorn"],
    arms: [
      {
        answer: "Brook",
        proof: [
          [
            [
              "slot",
              "I promised I would help at sports events only on a day when the junior club has no practice.",
            ],
          ],
          [["g", "For next season we’ve moved our only weekly practice from Wednesday to Friday."]],
          [
            [
              "role",
              "I gave the secretary my word that for any team I coach, I’ll keep score but won’t referee.",
            ],
          ],
          [["owner", "I am coaching the green comets through the end of next season."]],
          [["o", "Brook keeps the score on Wednesdays."]],
        ],
      },
      {
        answer: "UNKNOWN",
        proof: [
          [
            [
              "slot",
              "I promised I would help at sports events only on a day when the junior club has no practice.",
            ],
          ],
          [["g", "For next season we’ve moved our only weekly practice from Wednesday to Friday."]],
          [
            [
              "role",
              "I gave the secretary my word that for any team I coach, I’ll keep score but won’t referee.",
            ],
          ],
          [["owner", "I am coaching the red comets through the end of next season."]],
          [
            [
              "o",
              "Drake referees on Fridays. Brook keeps the score on Wednesdays. Palm referees on Wednesdays. Acorn records the points on Fridays.",
            ],
          ],
        ],
      },
    ],
  },
  voice: {
    kind: "translation",
    options: ["Thyme", "Grain", "Fennel", "Rice"],
    arms: [
      {
        answer: "UNKNOWN",
        proof: [
          [
            [
              "b",
              "Dans mes vidéos, je veux une définition quand un mot technique apparaît pour la première fois.",
            ],
          ],
          [
            [
              "c",
              "Pour mes prochaines vidéos je n’ai pas encore choisi entre des sous-titres mot à mot et une version abrégée.",
            ],
          ],
          [
            [
              "o",
              "Thyme puts all definitions at the end and renders every word in captions. Grain explains each term when it first comes up and shortens the dialogue on screen. Fennel explains as you go from first use and captions everything verbatim. Rice uses an end glossary and condensed subtitles.",
            ],
          ],
        ],
      },
      {
        answer: "Fennel",
        proof: [
          [
            [
              "b",
              "Dans mes vidéos, je veux une définition quand un mot technique apparaît pour la première fois.",
            ],
          ],
          [
            [
              "c",
              "Pour mes prochaines vidéos j’ai choisi des sous-titres mot à mot plutôt qu’une version abrégée.",
            ],
          ],
          [["o", "Fennel explains as you go from first use and captions everything verbatim."]],
        ],
      },
    ],
  },
  meter: {
    kind: "chronology",
    options: ["Hollow", "Creek", "Wren", "Grass"],
    arms: [
      {
        answer: "Hollow",
        proof: [
          [
            [
              "r",
              "Anything still on my overnight line gets the low rate from 23:00 until 02:00 next day, local time.",
            ],
          ],
          [
            [
              "k",
              "Every job on that box needs another twenty minutes of uninterrupted power after cutting.",
            ],
          ],
          [["q", "The whole block loses power every Thursday from 00:10 to 00:40 local time."]],
          [["o", "Hollow cuts 23:10 to 23:45."]],
        ],
      },
      {
        answer: "Grass",
        proof: [
          [
            [
              "r",
              "Anything still on my overnight line gets the low rate from 23:00 until 02:00 next day, local time.",
            ],
          ],
          [
            [
              "k",
              "Every job on that box needs another twenty minutes of uninterrupted power after cutting.",
            ],
          ],
          [
            [
              "q",
              "The whole block loses power every Wednesday from 23:50 to 00:20 local time the next day.",
            ],
          ],
          [["o", "Grass cuts 00:25 to 01:05."]],
        ],
      },
    ],
  },
};
