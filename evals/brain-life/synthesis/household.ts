// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { facet, page } from "./types.js";

const laundry = page("laundry", "Laundry credit and the shared quilt wash");
const tokenWindow = facet(
  "token-window",
  "Through the end of February the office accepts unused tokens at £1.50 each for card credit. It cannot pay cash.",
  [
    [
      "05da19101efbf6",
      "Unused tokens can be returned there at £1.50 each until the end of February.",
    ],
    [
      "da150360e96962",
      "we loaded £12 to your new swipe card for the eight tokens you brought in. We don't have a facility to pay cash over the counter.",
    ],
  ],
);
const shares = facet(
  "token-shares",
  "Of the eight tokens Maya brought up, six belonged to the household and two to Rafi.",
  [["6988124904e577", "Six of those are ours. The two in the little envelope belong to Rafi"]],
);
const credit = facet(
  "card-load",
  "All eight tokens became £12 on Sacha's swipe card. Rafi's two accounted for £3 of it.",
  [
    ["05da19101efbf6", "£1.50 each"],
    ["da150360e96962", "we loaded £12 to your new swipe card for the eight tokens you brought in"],
  ],
  ["token-shares"],
);
const agreement = facet(
  "quilt-deal",
  "Sacha agreed to wash Rafi's quilt in place of sending him the £3.",
  [
    ["c6368396d3802a", "Don't send me the three quid, just run my quilt through once?"],
    ["5c13dab42b0b92", "deal. leave it on our landing when you like"],
  ],
  ["card-load"],
);
const failure = facet(
  "failed-dry",
  "The £3 quilt wash succeeded. Dryer three then charged £1.80 without drying the quilt.",
  [
    [
      "e41c756f198e3a",
      "Drum by window, double quilt, debit £3.00. Remaining £9.00. Dryer three, debit £1.80.",
    ],
    ["7b489443108d34", "Rafi's quilt is done. Dryer three ate my money and the screen went off."],
  ],
);
const refund = facet(
  "dry-refund",
  "The failed dry was credited back on 7 February, bringing the available card balance to £9 at that point.",
  [
    [
      "14c903813a5fe9",
      "Credit adjustment, failed dry, +£1.80. Available for washing or drying £9.00.",
    ],
  ],
  ["failed-dry"],
);
const settled = facet(
  "tokens-settled",
  "Rafi received the quilt and confirmed that settles the tokens.",
  [["b2ad7f69847bec", "Got the quilt back and slept like a stone. We're square for the tokens."]],
);

const foster = page("foster", "The laundry foster and the borrowed carrier");
const markings = facet("laundry-cat", "The foster was black and white with white on the chin.", [
  [
    "bde45e9558d53f",
    "black and white cat fast asleep on our clean sheets in the basement laundry. Little white spot on the chin.",
  ],
]);
// After the original post disappears, the description survives in two
// independent records. The failed ownership guess in the listing still fails.
const remainingMarkings = facet(
  markings.id,
  markings.fact,
  [
    ["4af424b5f9562b", "Black and white male, brass sun tag"],
    [
      "11159d0a92465f",
      "She sent pictures of the white chin and the registry confirmed the chip transfer last summer.",
    ],
  ],
  ["kitchen-name", "registry"],
);
const crumb = facet(
  "kitchen-name",
  "Sacha's household calls the foster Crumb. The red collar has a brass sun tag engraved Bean.",
  [
    [
      "459c625627cc98",
      "We're calling him Crumb because he went after my toast. The underside of his red collar has a tiny brass tag. It says Bean on one side and has a little sun on the other.",
    ],
  ],
);
const alias = facet(
  "foster-name",
  "The rescue used Biscuit in the diary for this Crumb to avoid a collision with the bookshop tabby.",
  [
    [
      "c0fb0f77826007",
      "The rescue put Crumb down as Biscuit in their diary because they have another Crumb, a tabby that lives in the bookshop.",
    ],
  ],
  ["kitchen-name"],
);
const noMatch = facet(
  "garden-flat",
  "The garden-flat owner's Bean has an orange patch under the tail that the foster lacks. That match fell through.",
  [
    ["a5b36c0ad90f71", "We had a call about a cat called Bean missing from a garden flat."],
    [
      "ca840d9552bd29",
      "Her cat Bean was ginger as a kitten and still has an orange patch under the tail. Ours hasn't.",
    ],
  ],
);
const chip = facet(
  "registry",
  "The microchip registry identifies Elif as keeper. Her cat is Pinto and the Bean collar was secondhand.",
  [
    [
      "11159d0a92465f",
      "His keeper is Elif. She sent pictures of the white chin and the registry confirmed the chip transfer last summer. She calls him Pinto. Bean was the name on a secondhand collar.",
    ],
  ],
);
const home = facet(
  "pinto-home",
  "Pinto went home with Elif on 8 February in the soft carrier.",
  [["8cbfb976d7eefc", "Crumb, or rather Pinto, has just gone home with Elif in the soft carrier."]],
  ["registry"],
);
const secondTabby = facet(
  "bookshop",
  "The later appeal for a foster for Biscuit is about the bookshop tabby, also once called Crumb.",
  [
    [
      "66872c7073b84d",
      "anyone with room to foster Biscuit? The bookshop tabby lost his patch on the till when they started rewiring. They were calling him Crumb last week",
    ],
  ],
  ["foster-name", "pinto-home"],
);

const drain = page("terrace", "Basement leak and communal repairs");
const origin = facet(
  "drain-test",
  "The hose test traced water behind the laundry hatch to a cracked joint below the terrace drain.",
  [
    [
      "ca5328ebc9992e",
      "Water run round the terrace drain for ten minutes appeared behind the laundry hatch within ninety seconds. Joint cracked below the drain.",
    ],
  ],
);
const communal = facet(
  "communal",
  "The building fund covers the £72 call-out and the collar. Jo owes nothing for the communal drain.",
  [
    [
      "ada4950f2b40f5",
      "The terrace drain is communal. The building fund will cover the £72 call-out and the new collar. Jo owes nothing.",
    ],
  ],
  ["drain-test"],
);
const fitted = facet(
  "repair-complete",
  "The new collar was fitted and the drain job was signed off on 20 February.",
  [
    ["76b2275ec8227b", "new collar on the terrace drain and the buckets have gone"],
    ["ad5149ad5e2500", "The drain job is signed off."],
  ],
  ["drain-test"],
);
const invoice = facet(
  "breakdown",
  "The £200 drain bill includes the first visit and £128 for the new collar and fitting.",
  [
    [
      "660b38dbacd36c",
      "New collar and fitting £128. Amount outstanding on communal repairs account £200 including the initial visit.",
    ],
  ],
  ["communal"],
);
const separate = facet(
  "dryer-separate",
  "Alix says the dryer service will be handled separately from the drain invoice.",
  [["ada4950f2b40f5", "The dryer gets its own service ticket and isn't part of this invoice."]],
);

const weather = page("weather", "Apricot and the weather camera logs");
const cameras = facet(
  "cameras",
  "Apricot watches from the terrace. Peach is the school's west-facing playground camera.",
  [
    [
      "0a80cf0a366501",
      "Call the camera over the terrace Apricot, after the colour of the plastic hood. The school has another looking west from the playground. They call that one Peach.",
    ],
  ],
);
const corrected = facet(
  "corrected",
  "The 12 February correction excludes ten droplet frames from Apricot's 30 January run. Of 50 valid frames, 36 were clear and 14 cloudy, giving 72% clear.",
  [
    ["ba6a0ffbdff828", "Apricot, 60 images before sunset. Clear 36, cloudy 24."],
    [
      "6dff1f0f8be973",
      "En la cámara de la terraza, las diez fotos con gotas del 30 de enero ya no cuentan como nubes. Quedan 36 despejadas y 14 nubladas. Para el porcentaje solo se usan imágenes válidas.",
    ],
  ],
  ["cameras"],
);
const railing = facet(
  "railing",
  "The railing passed on 25 February, clearing the club to put its camera back.",
  [
    [
      "057e68b3e31893",
      "The terrace rail has passed inspection. The weather club may put the camera up again.",
    ],
  ],
);
const restart = facet(
  "no-card",
  "Apricot went back up on 26 February but had no card in the slot, so that evening has no usable count.",
  [
    [
      "5860c923e19cce",
      "remounted Apricot just before sunset on Thursday. Camera ticking but no card in the slot. It was in a sock for the journey. Won't have a usable count from the terrace tonight.",
    ],
  ],
  ["railing"],
);
const firstRun = facet(
  "post-repair",
  "The first complete run after the repair was 27 February with 45 clear and 15 overcast frames, 75% clear.",
  [
    [
      "ea82628822d6e2",
      "Apricot above the laundry, first complete run since the repair. Sixty one-minute captures on 27 February, forty-five clear, fifteen overcast.",
    ],
  ],
  ["no-card"],
);
const delta = facet(
  "valid-change",
  "The first full post-repair run was three percentage points clearer than the corrected January run.",
  [
    ["6dff1f0f8be973", "Quedan 36 despejadas y 14 nubladas."],
    ["ea82628822d6e2", "forty-five clear, fifteen overcast"],
  ],
  ["corrected", "post-repair"],
);

export const household = [
  laundry(
    "01-31",
    [
      tokenWindow,
      shares,
      credit,
      agreement,
      facet("switchover", "The shift from tokens to swipe cards is scheduled for 1 February.", [
        [
          "05da19101efbf6",
          "The laundry room is moving from brass tokens to a swipe card on 1 February.",
        ],
      ]),
      facet(
        "token-exception",
        "The top loader by the door will still take tokens until its coin box is changed.",
        [
          [
            "05da19101efbf6",
            "The top loader by the door will keep taking them until we change its coin box.",
          ],
        ],
        ["switchover"],
      ),
    ],
    [
      "Sacha received £12 in cash from the office.",
      "Maya owns all eight tokens.",
      "Rafi's quilt has already been washed.",
    ],
  ),
  laundry(
    "02-06",
    [
      tokenWindow,
      shares,
      credit,
      agreement,
      failure,
      facet(
        "refund-approved",
        "The £1.80 failed-cycle refund was approved on 3 February.",
        [["79142a49edef47", "Refund of £1.80 approved for your failed cycle."]],
        ["failed-dry"],
      ),
      facet(
        "wrong-card",
        "Alix sent the dryer refund to another Sacha. A fix is promised but the last card reading is still £7.20.",
        [
          [
            "412a3f11b87123",
            "oops sent your dryer credit to the other Sacha. I'll fix it before I go home",
          ],
          ["e0b49b3098f253", "Balance £7.20. Pending loads £0.00."],
        ],
        ["refund-approved"],
      ),
    ],
    [
      "The £1.80 dryer refund had posted to Sacha's own card by 6 February.",
      "The £3 wash charge is the disputed debit.",
      "The quilt was dried by machine.",
    ],
  ),
  laundry(
    "02-23",
    [
      tokenWindow,
      failure,
      refund,
      settled,
      facet(
        "open-service",
        "Alix separated dryer service from the communal drain job. The refund alone does not establish a repair.",
        [
          [
            "ada4950f2b40f5",
            "The dryer gets its own service ticket and isn't part of this invoice.",
          ],
        ],
        ["dry-refund"],
      ),
    ],
    [
      "Rafi still needs to receive £3.",
      "The office stopped accepting unused tokens on 1 February.",
      "The refund was paid twice to Sacha.",
      "A paid or repaired drain means the dryer has been fixed too.",
    ],
  ),
  laundry(
    "03-02",
    [
      failure,
      refund,
      settled,
      facet(
        "dry-service",
        "Dryer three returned to service after a thermal cut-out replacement and towel test.",
        [
          [
            "43a48b1d735773",
            "An engineer replaced the thermal cut-out on dryer three. Back in service after a test with a towel load.",
          ],
        ],
      ),
      facet(
        "brass-exception",
        "The 26 February equipment notice still lists the blue top loader as taking brass tokens.",
        [["43a48b1d735773", "The blue top loader is still on brass tokens."]],
      ),
    ],
    [
      "The dryer is still out of order.",
      "A £1.80 credit is still owed.",
      "Every machine was confirmed card-only on 1 February.",
    ],
  ),

  foster(
    "01-31",
    [
      markings,
      facet(
        "not-button",
        "Rafi ruled out Button, who had come home in December and has two white ears.",
        [
          ["8228ae3b0cf205", "That's Button surely? Rafi's tuxedo cat"],
          [
            "b2ae6aa5bfe32b",
            "Button came back on the last day of December. She's here on the end of the bed now and she has two white ears.",
          ],
        ],
        ["laundry-cat"],
      ),
      crumb,
      alias,
      noMatch,
      facet(
        "chip-search",
        "The foster desk found a chip but the keeper's number was disconnected. It asked Sacha to keep the stray indoors for now.",
        [
          [
            "6bbaff97f9b8f4",
            "The scanner found a chip but the number we have for the keeper is disconnected. The collar may belong to a previous pet. Keep him indoors for the moment.",
          ],
        ],
        ["laundry-cat"],
      ),
    ],
    [
      "The scanner found no chip.",
      "The household has found Rafi's missing Button.",
      "The tag establishes the garden-flat owner's claim.",
      "The bookshop tabby is living in Sacha's kitchen.",
    ],
  ),
  foster(
    "02-06",
    [
      markings,
      crumb,
      alias,
      noMatch,
      facet(
        "delayed-match",
        "The garden-flat notice arrived on 3 February but was written on 24 January, before the unsuccessful meeting.",
        [
          [
            "4af424b5f9562b",
            "thought to be Bean from a garden flat. Collection appointment pending.",
          ],
          ["ca840d9552bd29", "No luck with the lady from the garden flat."],
        ],
        ["garden-flat"],
      ),
      chip,
    ],
    [
      "A late collection notice overrules the failed match.",
      "The rescue confirmed the engraved name as his current name.",
      "Elif has already collected him.",
    ],
  ),
  foster(
    "02-23",
    [
      crumb,
      alias,
      chip,
      remainingMarkings,
      home,
      secondTabby,
      facet(
        "return-uncertain",
        "The reminder lists the soft carrier against Sacha with a month-end deadline. Elif offered to return it but actual return is unconfirmed.",
        [
          ["8cbfb976d7eefc", "She said she'd leave it by the laundry tomorrow once he's settled."],
          [
            "21fdf11b4c12dc",
            "Our records still list a soft carrier checked out to Sacha for the cat found in the laundry. Please return it to the foster desk by the end of February.",
          ],
        ],
        ["pinto-home"],
      ),
    ],
    [
      "A second foster request proves Pinto is homeless again.",
      "Sacha is definitely still holding the carrier.",
      "The carrier loan has been confirmed closed.",
      "No description of the foster's markings survives.",
      "The surviving notice establishes that Pinto belongs to the garden-flat owner.",
    ],
  ),
  foster(
    "03-02",
    [
      crumb,
      alias,
      chip,
      remainingMarkings,
      home,
      secondTabby,
      facet(
        "loan-closed",
        "The return book synced on 25 February shows Elif closed Sacha's soft-carrier loan on 19 February, before the automated reminder.",
        [
          [
            "003339a7c33e47",
            "Elif brought back the soft carrier on Sacha’s account for Pinto, zip checked, loan closed.",
          ],
          ["21fdf11b4c12dc", "Automated reminder, please ignore if recently returned."],
        ],
        ["pinto-home"],
      ),
      facet(
        "crate",
        "Jo's outstanding item is a separate hard crate.",
        [["003339a7c33e47", "The spare hard crate from the window display is still out with Jo."]],
        ["loan-closed"],
      ),
    ],
    [
      "Sacha must return the carrier.",
      "Jo borrowed the soft carrier for Pinto.",
      "The bookshop tabby has been reunited with Elif.",
    ],
  ),

  drain(
    "02-06",
    [
      facet(
        "restricted-access",
        "Water trickled behind the laundry sockets. The 3 February notice reported power off to the dryer bank. The 4 February report allowed only the washers nearest the garden.",
        [
          ["3e8646e3bb0264", "There's a little trickle down the wall behind the sockets."],
          ["9ecba588d6eaeb", "Power to the dryer bank is off."],
          [
            "9755e91b72b062",
            "You can use the washers closest to the garden, the rest are taped off.",
          ],
        ],
      ),
      facet(
        "inspection",
        "The bath test in Jo's flat and the overnight pressure test gave no evidence of a leak there.",
        [
          [
            "9755e91b72b062",
            "No leak on the bath test in Jo’s flat. Cold water line held pressure overnight.",
          ],
        ],
      ),
      origin,
      facet(
        "temporary",
        "The crew applied a temporary seal while waiting for a new collar.",
        [["ca5328ebc9992e", "Temporarily sealed pending a new collar."]],
        ["drain-test"],
      ),
      facet(
        "terrace-gear",
        "The drain investigation required bringing Apricot down. Rafi confirmed the camera removal.",
        [
          [
            "45733afd75bcad",
            "While the terrace drain is under investigation all the weather gear needs to come inside. Rafi will take Apricot down",
          ],
          ["1d1758108460cf", "sky camera down as promised"],
        ],
      ),
    ],
    [
      "The full dryer tray establishes the cause of the water behind the hatch.",
      "The temporary seal cleared all machines for immediate use.",
      "The new collar is installed.",
      "The school camera had to come down too.",
    ],
  ),
  drain(
    "02-23",
    [
      origin,
      communal,
      facet(
        "provisional-charge",
        "The 3 February request, received on 11 February, made a resident charge conditional. The 12 February message assigns the £72 to the building fund.",
        [
          ["4fd0a13eee3dc3", "Initial attendance £72, resident may be charged subject to report."],
          ["ada4950f2b40f5", "The building fund will cover the £72 call-out and the new collar."],
        ],
        ["communal"],
      ),
      facet(
        "door-swap",
        "Jo took Sacha's 08:00 access duty for the 20 February repair. The later recurring reminder was last edited in January.",
        [
          ["8f9159a5ee140d", "Plumber needs access to the terrace on Friday the 20th."],
          [
            "0871af1dc1dd2d",
            "I swapped the morning with Sacha. I'm opening for the drain repair at eight on Friday.",
          ],
          ["f631a99f123740", "Recurring reminder from building rota, last edited 30 January."],
        ],
      ),
      fitted,
      invoice,
      facet(
        "payment-window",
        "The 21 February invoice listed £200 outstanding on the communal account, due within fourteen days.",
        [
          [
            "660b38dbacd36c",
            "Amount outstanding on communal repairs account £200 including the initial visit. Payment due within fourteen days.",
          ],
        ],
        ["breakdown"],
      ),
      separate,
      facet(
        "waiting-rail",
        "Rafi reported a wobbly rail. Alix said the camera must wait for the railing inspection despite drain sign-off.",
        [
          ["660b889e03bb7b", "Rafi: sky camera back up now? rail's still wobbly"],
          [
            "ad5149ad5e2500",
            "Wait for the railing inspection please. The drain job is signed off. That's a separate thing. Anyone looking for Apricot, it's safe in the plant room.",
          ],
        ],
        ["repair-complete"],
      ),
    ],
    [
      "Jo must pay because she handled access.",
      "The late repair request established Jo's liability for £72.",
      "The communal account has already paid the contractor.",
      "The repair sign-off also authorizes the weather club to resume.",
    ],
  ),
  drain(
    "03-02",
    [
      origin,
      communal,
      fitted,
      invoice,
      separate,
      facet(
        "fund-paid",
        "Two committee members released the £200 payment to the contractor on 27 February.",
        [
          [
            "417fc6d2b282e7",
            "Paid contractor £200 for basement water ingress, including first attendance. Released by two committee members.",
          ],
        ],
        ["breakdown"],
      ),
      facet(
        "access-cleared",
        "The separate railing inspection subsequently passed, releasing the weather club's access.",
        [
          [
            "057e68b3e31893",
            "The terrace rail has passed inspection. The weather club may put the camera up again.",
          ],
        ],
        ["repair-complete"],
      ),
    ],
    [
      "The £200 invoice remains outstanding.",
      "The fund owes a further £72 for the visit.",
      "The £200 included the dryer call-out.",
    ],
  ),

  weather(
    "01-31",
    [
      cameras,
      facet(
        "raw-january",
        "The original 30 January count for Apricot was 36 clear and 24 cloudy out of 60, with droplets on the hood for the first ten.",
        [["ba6a0ffbdff828", "Clear 36, cloudy 24. Droplets on the hood for the first ten."]],
        ["cameras"],
      ),
      facet(
        "school",
        "Peach recorded 40 clear out of 60 on the same run.",
        [["ba6a0ffbdff828", "Peach had 40 clear frames out of sixty"]],
        ["cameras"],
      ),
    ],
    [
      "The published count already excludes the wet frames.",
      "The two installations have identical clear counts.",
    ],
  ),
  weather(
    "02-23",
    [
      cameras,
      corrected,
      facet(
        "stale-school-sheet",
        "The 15 February school notice repeats the superseded 60% rate (36 of 60) for the terrace.",
        [
          [
            "88dce6281fe54e",
            "Compare this with the terrace group's 36 out of sixty, or 60 percent.",
          ],
          ["6dff1f0f8be973", "Quedan 36 despejadas y 14 nubladas."],
        ],
        ["corrected"],
      ),
      facet(
        "unaffected",
        "Peach keeps its 40 clear frames out of 60. The droplet correction was for the terrace camera.",
        [
          ["ba6a0ffbdff828", "Peach had 40 clear frames out of sixty"],
          ["6dff1f0f8be973", "En la cámara de la terraza"],
        ],
        ["corrected"],
      ),
      facet(
        "still-stored",
        "Apricot is in the plant room until the railing check. The drain sign-off alone did not release it.",
        [
          [
            "ad5149ad5e2500",
            "Wait for the railing inspection please. The drain job is signed off. That's a separate thing. Anyone looking for Apricot, it's safe in the plant room.",
          ],
        ],
        ["cameras"],
      ),
    ],
    [
      "The corrected January terrace clear rate is 60%.",
      "Peach also lost ten frames in the review.",
      "Apricot is back in service.",
    ],
  ),
  weather(
    "03-02",
    [
      cameras,
      corrected,
      railing,
      restart,
      firstRun,
      delta,
      facet(
        "spare-card",
        "Rafi left a spare card in the plant room tea tin under the paper register.",
        [
          [
            "cb9130b3acb8db",
            "I left one in the tea tin in the plant room, underneath the old paper register.",
          ],
        ],
      ),
    ],
    [
      "The day of reinstatement produced a full observation run.",
      "Rafi confirmed the spare was put into Apricot.",
      "The corrected clear share rose by fifteen percentage points.",
    ],
  ),
  weather(
    "03-08",
    [cameras, corrected, railing, restart, firstRun, delta],
    [
      "The current record establishes where the spare card is stored.",
      "The absence of a usable count on 26 February means every frame was cloudy.",
      "The cleaner lens is proven to have caused the change in clear share.",
    ],
  ),
];
