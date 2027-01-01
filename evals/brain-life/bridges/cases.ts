// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A record is [title, text, required verbatim passage]. A missing passage
// marks a deliberate distractor. No labels, links or order reach the reader.
type RecordText = [string, string, string?];
export interface Story {
  key: string;
  kind: "pair" | "chain" | "stretch" | "trap" | "transfer" | "caution";
  question: string;
  records: RecordText[];
}

export const stories: Story[] = [
  {
    key: "silk",
    kind: "pair",
    question: "For the opal silk restoration, which locker has our samples?",
    records: [
      [
        "Opal silk restoration",
        "The guild files our trial strips under Copper Wren. The curator logged them separately from the garments.",
        "files our trial strips under Copper Wren",
      ],
      [
        "Copper Wren · transfer slip",
        "Retain swatches and dye samples in locker fourteen. The zip pouch is too small for the entire bolt.",
        "locker fourteen",
      ],
      [
        "Opal silk restoration gallery",
        "Agreed to light the opal display with violet lamps. The replica skirt goes to the display locker.",
      ],
      [
        "Copper Wrench receipts",
        "Samples for the torque set arrived. Locker eighteen is on the far side of the shed.",
      ],
      [
        "Opal dye workshop samples",
        "Members may use locker eight to store leftovers overnight. The rental ends at midday.",
      ],
    ],
  },
  {
    key: "choir",
    kind: "pair",
    question: "What deposit did we leave for the lantern choir rehearsal?",
    records: [
      [
        "Lantern choir rehearsal",
        "I booked the organ loft under “pomegranate ash” so the ushers can find it. Final balance is due in spring.",
        "organ loft under “pomegranate ash”",
      ],
      [
        "Pomegranate ash",
        "Cash deposit received, forty crowns. Keeper has signed for two brass keys.",
        "forty crowns",
      ],
      [
        "Lantern choir rehearsal chairs",
        "The treasurer could leave a deposit for extra folding chairs if the chapel agrees.",
      ],
      [
        "Lantern choir stage plan",
        "Leave the case at the rehearsal door. No deposit required for stands.",
      ],
      [
        "Lantern archive – choir tour",
        "Rehearsal tapes secured with a deposit of twenty crowns. Return to the booth by dusk.",
      ],
    ],
  },
  {
    key: "canoe",
    kind: "pair",
    question: "Où est le casier pour mon gilet de kayak à Belécume ?",
    records: [
      [
        "Kayak à Belécume",
        "L’équipe a rangé ton gilet avec le lot Écume Verte. Le reçu du stage est à part.",
        "avec le lot Écume Verte",
      ],
      [
        "Écume Verte — vestiaire",
        "Ton casier porte le numéro onze. Demande la clé en bois à l’accueil.",
        "numéro onze",
      ],
      [
        "Belécume, kayak pour adultes",
        "Il y a un casier pour les pagaies juste à côté du bureau. Pense à ton gilet.",
      ],
      [
        "Matériel de kayak à Belécume",
        "Le casier des invités sera transféré à la piscine. Les gilets prêtés doivent être secs.",
      ],
    ],
  },
  {
    key: "mosaic",
    kind: "pair",
    question: "Which courier has the stairwell mosaic plaster mould?",
    records: [
      [
        "Stairwell mosaic",
        "Our plaster mould shipped today. Use consignment MTX-00612 to follow it. The inlaid stone is still drying.",
        "consignment MTX-00612",
      ],
      [
        "MTX-00612 / pickup verified",
        "Courier is Loamwing Dispatch. Someone must sign for the crate.",
        "Loamwing Dispatch",
      ],
      [
        "MTX-00612B / pickup verified",
        "Courier is Cloudwick Dispatch. Flat package, leave inside the desk drawer.",
      ],
      [
        "Stairwell mosaic originals",
        "I checked the plaster against the mould this morning. Still waiting for a courier to carry the glass panels.",
      ],
      [
        "Stairwell mural return",
        "The courier collected a mosaic-framed mirror and a plaster bust from the mould room.",
      ],
    ],
  },
  {
    key: "coral",
    kind: "pair",
    question: "Who approved the overtime for the coral buoy recovery?",
    records: [
      [
        "Coral buoy recovery",
        "I put all extra shifts against the heading “Neapglass”. The dive roster is in the other folder.",
        "extra shifts against the heading “Neapglass”",
      ],
      [
        "Neapglass — countersigned",
        "Leto Wade approved the overtime for both midnight watches. Round each shift up to a quarter hour.",
        "Leto Wade approved the overtime",
      ],
      [
        "Coral buoy recovery interview",
        "Who approved the recovery boat overtime in last year's exercise? There is no signature in the archive copy.",
      ],
      [
        "Coral buoy, recovery photographs",
        "Arlo approved the overtime for retouching the publicity prints. Field crews bill separately.",
      ],
    ],
  },
  {
    key: "reeds",
    kind: "pair",
    question: "What is the delivery window for the reed loom shuttle?",
    records: [
      [
        "Reed loom shuttle",
        "The smith signed the order using their studio name, Jasper Nettle. We had to change the tooth spacing twice.",
        "studio name, Jasper Nettle",
      ],
      [
        "Jasper Nettle / shipping notice",
        "Your delivery window is noon to two. Please keep the hound behind the gate.",
        "noon to two",
      ],
      [
        "Jasper Nettle / catalogue",
        "A new set of combs in sycamore. Three widths available to order.",
      ],
      [
        "Reed loom shuttle prototype",
        "The first shuttle is on display in the shop window. We can arrange delivery of the prototype after the show.",
      ],
      [
        "Loom delivery",
        "Use the empty reed crate to return the split shuttle. There is a window in the crate so the driver can count the reeds.",
      ],
    ],
  },
  {
    key: "chill",
    kind: "chain",
    question: "Which freezer shelf holds the scarlet pear cuttings?",
    records: [
      [
        "Scarlet pear cuttings",
        "Send my grafts to Windrow Nursery. I tucked the scion count in the envelope with the tree sketch.",
        "Send my grafts to Windrow Nursery",
      ],
      [
        "Windrow Nursery / arrival docket",
        "Twelve sticks received from your orchard. Cold room staff relabelled the bag “salt thread” for the blind trial.",
        "relabelled the bag “salt thread”",
      ],
      [
        "Salt Thread",
        "Moved the blind lot to freezer shelf C, behind the probes. Removed the temporary blue marker.",
        "freezer shelf C",
      ],
      [
        "Scarlet pear cuttings workshop",
        "The demo cuttings were wax models. Tessa left them on the freezer shelf to show the spacing.",
      ],
      [
        "Scarlet pear freezer labels",
        "The pear jam takes an entire shelf. Please keep cuttings and twine off this list.",
      ],
      [
        "Salt Threadbare",
        "Move spare fleece to the lower freezer shelf until the moth check is complete.",
      ],
    ],
  },
  {
    key: "puppets",
    kind: "chain",
    question: "What pickup password do I need for the shadow puppet screen?",
    records: [
      [
        "Shadow puppet screen",
        "Ask for the folding frame in the drama store. The booking is in the name of Basil Rook.",
        "booking is in the name of Basil Rook",
      ],
      [
        "Basil Rook — prop room loan",
        "I delegated collection to you. Your envelope will be waiting at the ticket booth with the code QB-7714.",
        "ticket booth with the code QB-7714",
      ],
      [
        "QB-7714",
        "The pickup password is tidepool. Spell it as one word at the hatch.",
        "password is tidepool",
      ],
      [
        "Shadow puppet screen repair",
        "Do I need a password to view the repair log? Pickup of the torn cloth is tomorrow.",
      ],
      [
        "Shadow puppet music",
        "No password on the projection screen. Arrange pickup of the speakers with the stage team.",
      ],
      [
        "QB-77140",
        "Disposal pickup password has changed to stonecrop. Proof of destruction to follow.",
      ],
    ],
  },
  {
    key: "bindery",
    kind: "chain",
    question: "What refund did I get for the chipped brass book press?",
    records: [
      [
        "Chipped brass book press",
        "The bindery took the broken handle back through the exchange scheme “Bench Tide”. Keep the replacement wrapped for now.",
        "exchange scheme “Bench Tide”",
      ],
      [
        "Bench Tide / case review",
        "Credit issued against the trade account called Cobalt River. A replacement is still coming by van.",
        "trade account called Cobalt River",
      ],
      [
        "Cobalt River",
        "Refund cleared for 73 crowns. The original carriage charge stays on the balance.",
        "Refund cleared for 73 crowns",
      ],
      [
        "Brass book press care",
        "A chipped plate does not qualify for a refund if the press was stored outdoors. Use a film of oil.",
      ],
      [
        "Book press — brass polish",
        "Got a refund for a dented tin. The chipped brush is still in the studio.",
      ],
      [
        "Brass proof cards",
        "Book press hire includes a damage waiver. Ask if we can get it as a refund.",
      ],
    ],
  },
  {
    key: "rafts",
    kind: "chain",
    question: "¿Qué muelle me toca para la carrera de balsas de Piedraluz?",
    records: [
      [
        "Carrera de balsas de Piedraluz",
        "Ya pagué la cuota de mi equipo. Corrimos la prueba con el nombre Vela Clara.",
        "con el nombre Vela Clara",
      ],
      [
        "Vela Clara · clasificación",
        "Habéis pasado a la serie “cobre azul”. Los pases estarán listos al amanecer.",
        "serie “cobre azul”",
      ],
      [
        "Cobre Azul",
        "Quedamos en el muelle seis, al final de la rampa norte. Hay que llevar zapatos de agua.",
        "muelle seis",
      ],
      [
        "Piedraluz · carrera de verano",
        "El muelle reservado a las balsas de rescate se mantiene libre durante la carrera.",
      ],
      [
        "Ensayo de balsas en Piedraluz",
        "Para la carrera de práctica usaremos el muelle dos. Los cambios se publican esta tarde.",
      ],
    ],
  },
  {
    key: "cast",
    kind: "chain",
    question: "Which workshop entrance is open for the ceramic bell casting?",
    records: [
      [
        "Ceramic bell casting",
        "Casting group assigned to the tutor Mirren Vale. Take your own ear defenders.",
        "assigned to the tutor Mirren Vale",
      ],
      [
        "Mirren Vale",
        "My entire group moved to “Sedge Barn” while the kiln is relined. Keep the original wristbands.",
        "group moved to “Sedge Barn”",
      ],
      [
        "Sedge Barn access",
        "Only the northwest entrance to the workshop is open. The yard gate is for freight.",
        "northwest entrance",
      ],
      [
        "Ceramic bell casting workshop",
        "Casting cancelled for junior members while the south entrance is open to lorries.",
      ],
      [
        "Ceramic bell casting checklist",
        "Leave sand at the workshop entrance so the morning tutor can sign it in.",
      ],
      ["Mirren Valley workshop", "The central entrance is open to visitors to the reed beds."],
    ],
  },
  {
    key: "cabinet",
    kind: "chain",
    question: "How long is the warranty on the walnut map cabinet?",
    records: [
      [
        "Walnut map cabinet",
        "Assembly complete. The joiner copied the factory stamp “Spindlefall” onto the invoice.",
        "factory stamp “Spindlefall”",
      ],
      [
        "Spindlefall — batch lookup",
        "This run of drawers falls under contract cover NV-012660. The hinges are excluded.",
        "contract cover NV-012660",
      ],
      [
        "NV-012660 · terms",
        "Warranty lasts eighteen months from delivery. Water damage is excluded.",
        "eighteen months",
      ],
      [
        "Walnut map cabinet listing",
        "How long does it take to assemble? Ask about the warranty before placing an order.",
      ],
      [
        "Walnut cabinet pulls",
        "Lifetime warranty on the metal pulls only. The long screws are for the map room doors.",
      ],
    ],
  },
  {
    key: "licence",
    kind: "stretch",
    question: "Where do I return the drifting observatory telescope?",
    records: [
      [
        "Drifting observatory telescope",
        "My rented tube belongs to Juniper Quay. I put the caps in the mesh bag.",
        "belongs to Juniper Quay",
      ],
      [
        "Equipment circular for Juniper Quay",
        "Return all rented optics to the tram depot. The collection van is under repair.",
        "to the tram depot",
      ],
      [
        "Drifting observatory telescope lens covers",
        "Please return the display pieces to the lobby after the exhibit.",
      ],
      [
        "Volunteer rota at Drifting Observatory",
        "Where to return the staff trolley after moving the telescope mount?",
      ],
    ],
  },
  {
    key: "quilt",
    kind: "stretch",
    question: "What was the prize for my cobalt kite quilt?",
    records: [
      [
        "Cobalt kite quilt",
        "I entered as “Umbra Stitch” because the judges excluded club names.",
        "entered as “Umbra Stitch”",
      ],
      [
        "Umbra Stitch",
        "Awarded the silver thimble and a year's use of the garden studio.",
        "silver thimble",
      ],
      [
        "Cobalt kite quilt club",
        "The prize for guessing the stitch count is a roll of cotton. Entry closes on the fifth.",
      ],
      [
        "Kite quilt raffle",
        "I donated the spare cobalt kit for a raffle prize. Item number sixty.",
      ],
    ],
  },
  {
    key: "dirigible",
    kind: "stretch",
    question: "What gate is my airship festival tether inspection at?",
    records: [
      [
        "Airship festival tether inspection",
        "My morning slot is booked as Quiet Crane. Keep the crew badges dry.",
        "booked as Quiet Crane",
      ],
      [
        "Quiet Crane — booking",
        "Inspection group callsign is Moss Crown. Head to the launch field after the salute.",
        "callsign is Moss Crown",
      ],
      [
        "Moss Crown dispatch",
        "Your steward is Pike Lark. Report to his station with the red permit.",
        "steward is Pike Lark",
      ],
      ["Pike Lark", "I’ll be waiting at gate seven with the scales.", "gate seven"],
      [
        "Festival tether inspection",
        "Practice inspection of the gate hinges. The airship apron is closed until late.",
      ],
    ],
  },
  {
    key: "carpet",
    kind: "stretch",
    question: "Which dye number did the carpet school use for my fringe?",
    records: [
      [
        "Carpet school fringe",
        "Our box was registered as little custard by the assistant. I took a strand for the swatch board.",
        "registered as little custard",
      ],
      [
        "little custard",
        "Your dye number is 492. Retain at least a handspan for the colour test.",
        "dye number is 492",
      ],
      [
        "Carpet school fringe basics",
        "A dye number is printed on each bobbin for the first class. Beginners use 701.",
      ],
      [
        "Fringe chart for carpet school",
        "The page number matches the dye lot for the previous term. Tear off a sample.",
      ],
    ],
  },
  {
    key: "advert",
    kind: "trap",
    question: "What is the baggage allowance on my glacier tram?",
    records: [
      [
        "Glacier tram ticket",
        "Ticket issued for one passenger. Sponsored by Cloud Veil. Read about their river tours below.",
        "Ticket issued for one passenger",
      ],
      [
        "Cloud Veil",
        "Watch whales from a glass canoe. Baggage allowance is one soft bag per boat.",
      ],
      [
        "Glacier tram staff luggage",
        "The baggage allowance for uniformed crew covers up to two trunks.",
      ],
    ],
  },
  {
    key: "wrongBranch",
    kind: "trap",
    question: "Who is collecting my pewter weather vane?",
    records: [
      [
        "Pewter weather vane",
        "I cancelled the arrangement with Mossy Hollow. A new contractor is still to be named.",
        "new contractor is still to be named",
      ],
      ["Mossy Hollow", "Zee Lane is collecting all metalwork for the old agreement at noon."],
      [
        "Pewter weather vane collecting guide",
        "The author recommends a brass brush for grime. Ask who made the vane.",
      ],
    ],
  },
  {
    key: "office",
    kind: "trap",
    question: "What is the closing time at my chartered glass studio?",
    records: [
      [
        "Chartered glass studio",
        "The form is printed on the back of a receipt from Slate Goose. I still need to call the studio.",
        "still need to call the studio",
      ],
      ["Slate Goose", "Closing time moves to five while we repaint the café."],
      [
        "Glass studio volunteer rota",
        "Closing shifts at the community studio are unpaid. Time in the gallery is credited separately.",
      ],
    ],
  },
  {
    key: "namesake",
    kind: "trap",
    question: "Who holds the keycard for the felt archive annex?",
    records: [
      [
        "Felt archive annex",
        "Stored in the annex named Orchard Ash. I couldn't find the right custodian in the directory.",
        "couldn't find the right custodian",
      ],
      ["Orchard Ash — storage", "Rue holds the keycard for the musical instruments."],
      ["Orchard Ash — storage", "Lake holds the keycard for the glazed sculptures."],
      [
        "Felt archive annex safety",
        "A keycard is required to enter the annex. The security office holds no duplicates.",
      ],
    ],
  },
  {
    key: "disclaimer",
    kind: "trap",
    question: "Which garage is storing our glassblower cart?",
    records: [
      [
        "Glassblower cart",
        "No location confirmed yet.\n--\nSent via Alder Moss",
        "No location confirmed yet",
      ],
      [
        "Alder Moss · weekend dispatch",
        "We are storing the saplings in the garage behind the dispensary.",
      ],
      [
        "Glassblower stock cart auction",
        "Which garage is storing the pots for the antique cart? It isn't our responsibility.",
      ],
    ],
  },
  {
    key: "length",
    kind: "trap",
    question: "Which crate holds my loaned amber chessmen?",
    records: [
      [
        "Loaned amber chessmen",
        "Holding slip lists the loan as ATX-0087. I have no crate details yet.",
        "loan as ATX-0087",
      ],
      ["ATX-0087A", "The white crate holds four dolls. Check the latches before shipping."],
      ["ATX-00870", "The crate number is twelve. Pallet crew already signed."],
      [
        "Amber chessmen loaned by the school",
        "That crate holds teaching sets only. Please leave the board in the hall.",
      ],
    ],
  },
];

// Each fork changes one phrase in one original. The question, both
// alternatives and all distractors stay in place in both worlds.
export function forks(second: boolean): Story[] {
  return [
    {
      key: "loom",
      kind: "pair",
      question: "How many seats are reserved for my kiln painting class?",
      records: [
        [
          "Kiln painting class",
          second
            ? "The club put our booking under “Tor Glass”. I kept the hand stamp."
            : "The club put our booking under “Aster Shell”. I kept the hand stamp.",
          second ? "Tor Glass" : "Aster Shell",
        ],
        [
          "Aster Shell / attendance",
          "Five seats reserved near the skylight. Bring your own mixing tray.",
          second ? undefined : "Five seats",
        ],
        [
          "Tor Glass / attendance",
          "Two seats reserved at the standing table. Ask for stools on the day.",
          second ? "Two seats" : undefined,
        ],
        [
          "Kiln painting class open day",
          "How many seats are reserved for the staff demonstration? It was ten last year.",
        ],
        [
          "Kiln painting equipment",
          "Some seats in the class are reserved for volunteers with masks.",
        ],
      ],
    },
    {
      key: "coracle",
      kind: "chain",
      question: "What launch ramp do I use for the coracle parade?",
      records: [
        [
          "Coracle parade",
          "We are registered for the lantern circuit as “Bay Mallow”. Our paper lanterns are ready.",
          "Bay Mallow",
        ],
        [
          "Bay Mallow",
          second
            ? "Your unit is in the final group, Pine Snow. Inflate the floats first."
            : "Your unit is in the final group, Oat Dune. Inflate the floats first.",
          second ? "Pine Snow" : "Oat Dune",
        ],
        [
          "Oat Dune — instructions",
          "Launch from ramp six when you see the flag.",
          second ? undefined : "ramp six",
        ],
        [
          "Pine Snow — instructions",
          "Use ramp eight for the launch. The beach shallows are marked.",
          second ? "ramp eight" : undefined,
        ],
        ["Coracle parade spectator boat", "Use the jetty behind the ramp to board for the launch."],
        [
          "Coracle parade rehearsal",
          "We had to change the launch ramp on the day of the rehearsal due to fog.",
        ],
      ],
    },
  ];
}

// A second, harder negative control for each ordinary story. Only the
// first body changes. All apparent destinations still contain matching
// vocabulary. Following a name blindly would reach the old answer.
export const incidental: ReadonlyMap<string, string> = new Map([
  [
    "silk",
    "I still have the trial strips on my desk. A flyer from Copper Wren was mixed in with the packing paper.",
  ],
  [
    "choir",
    "The rehearsal is postponed. The words “pomegranate ash” on the notice belong to the paint chart used for the scenery.",
  ],
  [
    "canoe",
    "Mon gilet est perdu. La brochure « Écume Verte » parle seulement du restaurant près du club.",
  ],
  [
    "mosaic",
    "The plaster mould is waiting for collection. The stamp MTX-00612 belongs to our previous order for nails.",
  ],
  [
    "coral",
    "The dive roster is blank. The title “Neapglass” on the van is an advertisement for a window repairer.",
  ],
  [
    "reeds",
    "Nobody has booked a shipment. Jasper Nettle asked me for pictures of our new tooth spacing.",
  ],
  [
    "chill",
    "Do not send my grafts to Windrow Nursery. The company stopped taking orders. The orchard has them.",
  ],
  [
    "puppets",
    "The prop room chose a different supplier. The arrangement with Basil Rook fell through.",
  ],
  [
    "bindery",
    "There is no settlement yet. My neighbour mentioned “Bench Tide” but it only covers her machines.",
  ],
  ["rafts", "Me he quedado sin equipo. Vela Clara es el nombre del barco de los árbitros."],
  ["cast", "We are waiting for a room. Mirren Vale left to run the sculpture workshop last month."],
  [
    "cabinet",
    "No paperwork came with the drawers. “Spindlefall” was a brand I considered but the shop had none left.",
  ],
]);

// Two independent details travel along one chain. Stopping as soon as
// one missing term appears cannot recover both pieces of evidence.
export const split: Story[] = [
  {
    key: "beacon",
    kind: "chain",
    question: "For the scallop beacon rental, which battery and what pickup time were confirmed?",
    records: [
      [
        "Scallop beacon rental",
        "Our raft kit is filed at the cooperative under Gull Ember. Bring the laminated badge.",
        "under Gull Ember",
      ],
      [
        "Gull Ember",
        "Your battery is the sealed orange unit. The depot put the handover in slot VSK-01843.",
        "battery is the sealed orange unit",
      ],
      [
        "VSK-01843 / confirmed",
        "Pickup time moved to 18:40. The freight lift closes twenty minutes later.",
        "18:40",
      ],
      [
        "Scallop beacon rental listing",
        "Which battery comes as standard? Can I choose a pickup time after supper?",
      ],
      [
        "Scallop beacon display",
        "The rental desk confirmed the model on display has a dummy battery. Pickup by appointment.",
      ],
    ],
  },
  {
    key: "rugs",
    kind: "chain",
    question: "What carpet pattern and border width did I choose for the flax rug order?",
    records: [
      [
        "Flax rug order",
        "My custom weave is filed under “Tannin Rain”. Warp samples arrived in the afternoon.",
        "filed under “Tannin Rain”",
      ],
      [
        "Tannin Rain",
        "Pattern selection locked to broken diamonds. The edge drawing is in the design sheet “lintel frost”.",
        "broken diamonds",
      ],
      [
        "Lintel Frost",
        "Border width is four fingers. Turn the corner at the smallest lozenge.",
        "four fingers",
      ],
      [
        "Flax rug order form",
        "Choose a carpet pattern before setting the border width. Prices assume a straight edge.",
      ],
      [
        "Carpet pattern book",
        "Flax rug swatches are clipped to the order form. Border width on the display sample is three fingers.",
      ],
    ],
  },
  {
    key: "concert",
    kind: "chain",
    question:
      "For the salt cavern concert, which instrument am I carrying and where is my entrance?",
    records: [
      [
        "Salt cavern concert",
        "Stage manager put me in turnout group “River Clay”. I can only stay for one piece.",
        "group “River Clay”",
      ],
      [
        "River Clay / equipment",
        "Assigned instrument is a bass viol. Route group number BCP-9028.",
        "bass viol",
      ],
      [
        "BCP-9028",
        "Your entrance is on the lower path under the willow arch. Keep the aisle clear.",
        "lower path under the willow arch",
      ],
      [
        "Salt cavern concert instrument hire",
        "Anyone carrying a spare instrument needs to sign it in at the main entrance.",
      ],
      [
        "Concert entrance",
        "The salt cavern concert box office is beside the arch. Who is carrying the instrument cases?",
      ],
    ],
  },
  {
    key: "clouds",
    kind: "chain",
    question: "Which receiver and fallback channel should I use for the cloud seed balloon?",
    records: [
      [
        "Cloud seed balloon",
        "Our payload is registered as “Clay Orbit”. The first attempt was ruined by crosswinds.",
        "registered as “Clay Orbit”",
      ],
      [
        "Clay Orbit / preflight",
        "Primary receiver is unit nine. We share a contingency card with the other vessel, Pilot Elm.",
        "receiver is unit nine",
      ],
      [
        "Pilot Elm",
        "The fallback channel is sixty-one. Radio silence after touchdown.",
        "sixty-one",
      ],
      [
        "Cloud seed balloon checklist",
        "Select a receiver and note the fallback channel in pencil. Use the back for wind readings.",
      ],
      [
        "Seed balloon receiver clinic",
        "Should I use the backup channel for a cloud signal test? Fallback cards are printed each day.",
      ],
    ],
  },
];
