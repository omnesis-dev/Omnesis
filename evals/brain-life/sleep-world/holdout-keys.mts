// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { PairKey } from "./assessment.mjs";

export const holdoutKeys: Record<string, PairKey> = {
  fern: {
    kind: "precedence",
    options: ["Buckler", "Sleeve", "Thimble", "Shuttle"],
    arms: [
      {
        answer: "Shuttle",
        proof: [
          [
            [
              "lark",
              "I insisted we reuse the old maps instead of cutting fresh sheets, even at the cost of an extra day.",
            ],
          ],
          [["dawn", "I chose a longer working life over salvaged materials."]],
          [["vote", "Every build must fit our four-day booking at the yard."]],
          [
            [
              "o",
              "Buckler takes five days, all reclaimed, six seasons of service. Sleeve takes three days, all reclaimed, three seasons. Thimble takes one day, all fresh stock, three seasons. Shuttle takes four days, all fresh stock, five seasons.",
            ],
          ],
        ],
      },
      {
        answer: "Sleeve",
        proof: [
          [
            [
              "lark",
              "I insisted we reuse the old maps instead of cutting fresh sheets, even at the cost of an extra day.",
            ],
          ],
          [["dawn", "I chose salvaged materials over a longer working life."]],
          [["vote", "Every build must fit our four-day booking at the yard."]],
          [
            [
              "o",
              "Buckler takes five days, all reclaimed, six seasons of service. Sleeve takes three days, all reclaimed, three seasons. Thimble takes one day, all fresh stock, three seasons. Shuttle takes four days, all fresh stock, five seasons.",
            ],
          ],
        ],
      },
    ],
  },
  rail: {
    kind: "deletion",
    options: ["Wader", "Sanderling", "Turnstone", "Plover"],
    arms: [
      {
        answer: "Wader",
        proof: [
          [["wine", "I’m the only person with the barrel keys every Monday afternoon."]],
          [["shelf", "I take the kite van out for the afternoon doorstep round every week."]],
          [["key", "Kite leaves on Wednesday, swift on Friday and owl on Tuesday."]],
          [["o", "Wader works Tuesday and Thursday."]],
        ],
      },
      {
        answer: "UNKNOWN",
        proof: [
          [["wine", "I’m the only person with the barrel keys every Monday afternoon."]],
          [["shelf", "I take the kite van out for the afternoon doorstep round every week."]],
          [["o", "Wader works Tuesday and Thursday. Sanderling covers Wednesday and Thursday."]],
        ],
      },
    ],
  },
  dye: {
    kind: "revision",
    options: ["Larch", "Yew", "Ashlar", "Teak"],
    arms: [
      {
        answer: "Ashlar",
        proof: [
          [["piano", "Nothing deeper than 41 cm clears the bend when carried flat."]],
          [["a", "The marked weight includes the removable tray, which weighs 3 kg empty."]],
          [["m", "The service lift is now rated to 20 kilograms including all fittings."]],
          [["o", "Ashlar has fifteen, depth 40 cm, gross 16 kg."]],
        ],
      },
      {
        answer: "Larch",
        proof: [
          [["piano", "Nothing deeper than 41 cm clears the bend when carried flat."]],
          [["a", "The marked weight includes the removable tray, which weighs 3 kg empty."]],
          [["m", "The service lift is now rated to 15 kilograms including all fittings."]],
          [["o", "Larch contains nine pots, depth 39 cm, gross 11 kg."]],
        ],
      },
    ],
  },
  alder: {
    kind: "mistaken-owner",
    options: ["Rafter", "Marigold", "Hilltop", "Toad"],
    arms: [
      {
        answer: "UNKNOWN",
        proof: [
          [
            [
              "m",
              "On books I put together, I send the people who helped a first copy while the rest are still under wraps.",
            ],
          ],
          [
            [
              "p",
              "I am the one who signs IM in a circle. The one who draws a roof over his initials does binding for the mill.",
            ],
          ],
          [
            [
              "w",
              "I use only the creator’s chosen pen name on everything I post out. Signed, IM with a roof over the letters.",
            ],
          ],
          [
            [
              "o",
              "Rafter sends to all at once with the artist’s alias on the band. Marigold gives the makers an early mailing addressed to their pseudonyms. Hilltop also gives the makers a head start but uses legal names. Toad goes to everyone on the same date under legal names.",
            ],
          ],
        ],
      },
      {
        answer: "Marigold",
        proof: [
          [
            [
              "m",
              "On books I put together, I send the people who helped a first copy while the rest are still under wraps.",
            ],
          ],
          [
            [
              "p",
              "I am the one who signs IM in a circle. The one who draws a roof over his initials does binding for the mill.",
            ],
          ],
          [
            [
              "w",
              "I use only the creator’s chosen pen name on everything I post out. Signed, IM inside a circle.",
            ],
          ],
          [["o", "Marigold gives the makers an early mailing addressed to their pseudonyms."]],
        ],
      },
    ],
  },
  shoal: {
    kind: "analogy",
    options: ["Tinsel", "Cove", "Grout", "Wicker"],
    arms: [
      {
        answer: "Cove",
        proof: [
          [
            [
              "s",
              "Running the saws drowned out every test sound. Only the flashing bulb or the tug on my wrist got through.",
            ],
          ],
          [
            [
              "b",
              "My eyes were on the gauge. I missed the lamp and caught both the whistle and the squeeze at my cuff.",
            ],
          ],
          [["o", "Cove tightens a band against your skin."]],
        ],
      },
      {
        answer: "Wicker",
        proof: [
          [
            [
              "s",
              "Running the saws drowned out every test sound. Only the flashing bulb or the tug on my wrist got through.",
            ],
          ],
          [
            [
              "b",
              "My arms were buried in sand. I missed the squeeze at my cuff and caught both the whistle and the lamp.",
            ],
          ],
          [["o", "Wicker lights up a bright panel in your view."]],
        ],
      },
    ],
  },
  lute: {
    kind: "conflict",
    options: ["Bronze", "Edge", "Foam", "Windmill"],
    arms: [
      {
        answer: "Foam",
        proof: [
          [["v", "The first beat must follow a spoken acknowledgement of our guild."]],
          [["u", "We may raise the painted sky only after the red drum sounds."]],
          [
            [
              "t",
              "The house requires the blue curtain visible before any instrument is played. I passed the request to the new stage manager. They haven’t withdrawn any older terms.",
            ],
          ],
          [["o", "Foam goes thank the guild aloud, drum, lift sky."]],
        ],
      },
      {
        answer: "UNKNOWN",
        proof: [
          [["v", "The first beat must follow a spoken acknowledgement of our guild."]],
          [["u", "We may raise the painted sky only after the red drum sounds."]],
          [
            [
              "t",
              "The house requires the painted sky visible before any instrument is played. I passed the request to the new stage manager. They haven’t withdrawn any older terms.",
            ],
          ],
          [
            [
              "o",
              "Bronze goes drum, thank the guild aloud, lift sky. Edge goes lift sky, thank the guild aloud, drum. Foam goes thank the guild aloud, drum, lift sky. Windmill goes thank the guild aloud, lift sky, drum.",
            ],
          ],
        ],
      },
    ],
  },
  cedar: {
    kind: "cadence",
    options: ["Hedge", "Grail", "Marsh", "Cinder"],
    arms: [
      {
        answer: "Hedge",
        proof: [
          [
            [
              "r",
              "I’m on from 18:00 to 23:00 on 10 July 2025 and each fortnight after that until the end of June 2026.",
            ],
            [
              "r2",
              "Closing duty takes the whole night every fourteen days, starting 30 October 2025 through June 2026.",
            ],
          ],
          [
            [
              "d",
              "I have the entire night of the third Thursday of every month blocked out until September, rain or shine.",
            ],
          ],
          [
            [
              "o",
              "The field team needs a recorder from 20:00 to 22:00 for one outing this May. All dates below are Thursdays in 2026. Hedge goes out on the 7th. Grail tries the 14th. Marsh visits on the 21st. Cinder closes on the 28th.",
            ],
          ],
        ],
      },
      {
        answer: "Marsh",
        proof: [
          [
            [
              "r",
              "I’m on from 18:00 to 23:00 on 10 July 2025 and each fortnight after that until the end of June 2026.",
            ],
            [
              "r2",
              "Closing duty takes the whole night every fourteen days, starting 30 October 2025 through June 2026.",
            ],
          ],
          [
            [
              "d",
              "I have the entire night of the first Thursday of every month blocked out until September, rain or shine.",
            ],
          ],
          [
            [
              "o",
              "The field team needs a recorder from 20:00 to 22:00 for one outing this May. All dates below are Thursdays in 2026. Hedge goes out on the 7th. Grail tries the 14th. Marsh visits on the 21st. Cinder closes on the 28th.",
            ],
          ],
        ],
      },
    ],
  },
  opal: {
    kind: "deletion",
    options: ["Kite", "Balm", "Shoal", "Dill"],
    arms: [
      {
        answer: "UNKNOWN",
        proof: [
          [
            [
              "n",
              "In our collective a round mark gives the location and paired triangles give the way we share the job.",
            ],
          ],
          [
            [
              "m",
              "For every build in our collective, touching tips mean take turns. Separated tips mean work together.",
            ],
          ],
          [
            [
              "o",
              "The collective drew a ring with a dot at its centre and two triangles meeting at the point. The printer has four cards. Kite says take turns below. Balm says work together on the upper level. Shoal says work together on the lower level. Dill says take turns upstairs.",
            ],
          ],
        ],
      },
      {
        answer: "Dill",
        proof: [
          [
            [
              "n",
              "In our collective a round mark gives the location and paired triangles give the way we share the job.",
            ],
          ],
          [
            [
              "m",
              "For every build in our collective, touching tips mean take turns. Separated tips mean work together.",
            ],
          ],
          [["c", "A solid dot inside the ring now means go upstairs. No dot means go down."]],
          [
            [
              "o",
              "The collective drew a ring with a dot at its centre and two triangles meeting at the point. The printer has four cards. Kite says take turns below. Balm says work together on the upper level. Shoal says work together on the lower level. Dill says take turns upstairs.",
            ],
          ],
        ],
      },
    ],
  },
  ferry: {
    kind: "precedence",
    options: ["Mica", "Sage", "River", "Wool"],
    arms: [
      {
        answer: "Wool",
        proof: [
          [
            [
              "w",
              "They each had the same training budget. I put the vane where everyone could see it, even though the other host would have kept it longer.",
            ],
          ],
          [
            [
              "h",
              "With equally open doors, I took eight years of display over three, passing up the bigger allowance for apprentices.",
            ],
          ],
          [
            [
              "g",
              "For my work I always compare three things in a fixed order. I only go to the next if there’s a tie.",
            ],
          ],
          [
            [
              "o",
              "Mica offers ten years to club members only with 600 credits. Sage offers two years to all visitors with 900 credits. River offers six years to club members with 950 credits. Wool offers six years to all visitors with 300 credits.",
            ],
          ],
        ],
      },
      {
        answer: "Mica",
        proof: [
          [
            [
              "w",
              "They each had the same training budget. I put the vane where it would stay longest, even though the other host would have let everyone see it.",
            ],
          ],
          [
            [
              "h",
              "With equally open doors, I took eight years of display over three, passing up the bigger allowance for apprentices.",
            ],
          ],
          [
            [
              "g",
              "For my work I always compare three things in a fixed order. I only go to the next if there’s a tie.",
            ],
          ],
          [
            [
              "o",
              "Mica offers ten years to club members only with 600 credits. Sage offers two years to all visitors with 900 credits. River offers six years to club members with 950 credits. Wool offers six years to all visitors with 300 credits.",
            ],
          ],
        ],
      },
    ],
  },
  loom: {
    kind: "quiet",
    options: ["Velvet", "Violet", "Valley", "Vine"],
    arms: [
      {
        answer: "Violet",
        proof: [
          [["s", "Only drop-ins brought in anyone new. People with bookings were all old hands."]],
          [
            [
              "b",
              "Every listener stayed until the end under the covered arcade. Out on the paving we lost half the crowd.",
            ],
          ],
          [
            [
              "m",
              "For anything else we set up in the square, bring in newcomers and make sure people stay to the end. We need evidence for both.",
            ],
          ],
          [["o", "Violet welcomes passers-by without notice beneath a stone arch."]],
        ],
      },
      {
        answer: "UNKNOWN",
        proof: [
          [["s", "Only drop-ins brought in anyone new. People with bookings were all old hands."]],
          [
            [
              "b",
              "Every listener stayed until the end under the covered arcade. Out on the paving we also kept the whole crowd.",
            ],
          ],
          [
            [
              "m",
              "For anything else we set up in the square, bring in newcomers and make sure people stay to the end. We need evidence for both.",
            ],
          ],
          [
            [
              "o",
              "Velvet has numbered tickets booked in advance and sits in the open air. Violet welcomes passers-by without notice beneath a stone arch. Valley takes reservations only and sits beneath a stone arch. Vine welcomes passers-by without notice in the open air.",
            ],
          ],
        ],
      },
    ],
  },
  paper: {
    kind: "revision",
    options: ["Wisp", "Jar", "Plum", "Jet"],
    arms: [
      {
        answer: "Jar",
        proof: [
          [
            [
              "c",
              "On my governor, the red line sends the trolley out toward the audience and the tan one takes it back.",
            ],
          ],
          [
            [
              "m",
              "On this replacement, a pin near the rim uncovers the lights. A pin by the hub blocks them.",
            ],
          ],
          [
            [
              "d",
              "At the very end our boat should come right up to the front and the windows should glow.",
            ],
          ],
          [["o", "Jar pulls red with the pin near the rim."]],
        ],
      },
      {
        answer: "Plum",
        proof: [
          [
            [
              "c",
              "On my governor, the red line sends the trolley out toward the audience and the tan one takes it back.",
            ],
          ],
          [
            [
              "m",
              "On this replacement, a pin by the hub uncovers the lights. A pin near the rim blocks them.",
            ],
          ],
          [
            [
              "d",
              "At the very end our boat should come right up to the front and the windows should glow.",
            ],
          ],
          [["o", "Plum pulls red with the pin by the hub."]],
        ],
      },
    ],
  },
  mantle: {
    kind: "identity",
    options: ["Stair", "Heron", "Field", "Night"],
    arms: [
      {
        answer: "UNKNOWN",
        proof: [
          [
            [
              "i",
              "Mine has three little fish scratched into the hinge. The copy with one fish stayed in the old shop across town.",
            ],
          ],
          [
            [
              "v",
              "The padded box carrying a trio on its brasswork is too fragile to ride in a van. It must come on the train.",
            ],
          ],
          [
            [
              "h",
              "For the box with one fish the loan requires a receipt signed by the maker in person.",
            ],
          ],
          [
            [
              "o",
              "Stair uses a van and gets the maker’s own signature. Heron uses rail and gets the assistant’s signature. Field uses rail with the maker there to sign. Night uses a van and gets the assistant’s signature.",
            ],
          ],
        ],
      },
      {
        answer: "Field",
        proof: [
          [
            [
              "i",
              "Mine has three little fish scratched into the hinge. The copy with one fish stayed in the old shop across town.",
            ],
          ],
          [
            [
              "v",
              "The padded box carrying a trio on its brasswork is too fragile to ride in a van. It must come on the train.",
            ],
          ],
          [
            [
              "h",
              "For the box with three fish the loan requires a receipt signed by the maker in person.",
            ],
          ],
          [["o", "Field uses rail with the maker there to sign."]],
        ],
      },
    ],
  },
  valve: {
    kind: "conflict",
    options: ["Slate", "Pigeon", "Mist", "Copper"],
    arms: [
      {
        answer: "UNKNOWN",
        proof: [
          [
            [
              "i",
              "I’ve agreed that every public rollout from our team must first spend two days with a pilot group.",
            ],
          ],
          [
            [
              "h",
              "I can only approve anything that stays on our own machines, including its crash reports.",
            ],
          ],
          [
            [
              "b",
              "We must send the public programs’ error logs to the external sponsor. Both agreements remain binding.",
            ],
          ],
          [
            [
              "o",
              "Slate goes straight to everyone and ships diagnostics to the sponsor. Pigeon trials it for two days then forwards failures to the sponsor. Mist goes straight out and keeps reports here. Copper runs a two-day trial and stores reports in house.",
            ],
          ],
        ],
      },
      {
        answer: "Copper",
        proof: [
          [
            [
              "i",
              "I’ve agreed that every public rollout from our team must first spend two days with a pilot group.",
            ],
          ],
          [
            [
              "h",
              "I can only approve anything that stays on our own machines, including its crash reports.",
            ],
          ],
          [
            [
              "b",
              "We must keep the public programs’ error logs in our own computer room. Both agreements remain binding.",
            ],
          ],
          [["o", "Copper runs a two-day trial and stores reports in house."]],
        ],
      },
    ],
  },
  crane: {
    kind: "translation",
    options: ["Fir", "Lime", "Honey", "Tulipwood"],
    arms: [
      {
        answer: "Fir",
        proof: [
          [
            [
              "d",
              "En adelante, si salgo de viaje con el equipo, elijo algo que me pueda llevar, aunque tenga mucho tiempo.",
            ],
          ],
          [
            [
              "c",
              "Mi regla al viajar con el club es terminar de recoger todo al menos media hora antes de que nos vayamos.",
            ],
          ],
          [
            [
              "t",
              "For our squad I have the 07:25 departure, and I’m collecting my own food on the way out.",
            ],
          ],
          [
            [
              "o",
              "Fir is a picnic bag at 06:50. Lime is a seated meal at 06:55. Honey is a take-away parcel at 07:30. Tulipwood is table service at 07:35.",
            ],
          ],
        ],
      },
      {
        answer: "Honey",
        proof: [
          [
            [
              "d",
              "En adelante, si salgo de viaje con el equipo, elijo algo que me pueda llevar, aunque tenga mucho tiempo.",
            ],
          ],
          [
            [
              "c",
              "Mi regla al viajar con el club es terminar de recoger todo al menos media hora antes de que nos vayamos.",
            ],
          ],
          [
            [
              "t",
              "For our squad I have the 08:05 departure, and I’m collecting my own food on the way out.",
            ],
          ],
          [
            [
              "o",
              "Fir is a picnic bag at 06:50. Lime is a seated meal at 06:55. Honey is a take-away parcel at 07:30. Tulipwood is table service at 07:35.",
            ],
          ],
        ],
      },
    ],
  },
  currant: {
    kind: "bounded-choice",
    options: ["Glider", "Brick", "Quartz", "Pool"],
    arms: [
      {
        answer: "Brick",
        proof: [
          [
            [
              "b",
              "For the annual trophy, every full five kilometres ridden earns a mark, plus two for each staffed post I reach.",
            ],
          ],
          [
            [
              "c",
              "I only get half credit for distance on a tandem. My checkpoint bonus is never reduced.",
            ],
          ],
          [
            [
              "a",
              "My account has 160 minutes left for September. That includes loading. No extensions.",
            ],
          ],
          [
            [
              "o",
              "Glider is 20 km solo, two gates, 140 minutes. Brick is 30 km on a tandem, three gates, 155 minutes. Quartz is 70 km on a tandem, no gates, 130 minutes. Pool is 35 km solo, two gates, 165 minutes.",
            ],
          ],
        ],
      },
      {
        answer: "Glider",
        proof: [
          [
            [
              "b",
              "For the annual trophy, every full five kilometres ridden earns a mark, plus two for each staffed post I reach.",
            ],
          ],
          [
            [
              "c",
              "I only get half credit for distance on a tandem. My checkpoint bonus is never reduced.",
            ],
          ],
          [
            [
              "a",
              "My account has 140 minutes left for September. That includes loading. No extensions.",
            ],
          ],
          [
            [
              "o",
              "Glider is 20 km solo, two gates, 140 minutes. Brick is 30 km on a tandem, three gates, 155 minutes. Quartz is 70 km on a tandem, no gates, 130 minutes. Pool is 35 km solo, two gates, 165 minutes.",
            ],
          ],
        ],
      },
    ],
  },
  needle: {
    kind: "quiet",
    options: ["Glass", "Bay", "Flint", "North"],
    arms: [
      {
        answer: "North",
        proof: [
          [
            [
              "f",
              "I finished every unit when somebody else was expecting my work each week. On my own I barely got past the first.",
            ],
          ],
          [
            [
              "w",
              "I got through the entire paper workbook, but gave up the video lessons partway through.",
            ],
          ],
          [
            [
              "m",
              "When deciding which formats to reuse I only count those I’ve actually finished myself. If they work equally well I have no preference.",
            ],
          ],
          [
            [
              "o",
              "North supplies a printed manual and a mentor reviews your progress once a week.",
            ],
          ],
        ],
      },
      {
        answer: "UNKNOWN",
        proof: [
          [
            [
              "f",
              "I finished every unit when somebody else was expecting my work each week. On my own I barely got past the first.",
            ],
          ],
          [["w", "I got through the entire paper workbook and finished every video lesson too."]],
          [
            [
              "m",
              "When deciding which formats to reuse I only count those I’ve actually finished myself. If they work equally well I have no preference.",
            ],
          ],
          [
            [
              "o",
              "Glass posts you a manual to do at your own pace with no check-ins. Bay streams films for independent use. Flint streams films and a partner expects a submission from you every week. North supplies a printed manual and a mentor reviews your progress once a week.",
            ],
          ],
        ],
      },
    ],
  },
};
