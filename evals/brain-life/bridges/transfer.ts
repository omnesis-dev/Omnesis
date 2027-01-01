// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Story } from "./cases.js";

// Additional language, correction and collision cases written after the
// first development comparisons. Their authors know the algorithm.
export const transfer: Story[] = [
  {
    key: "watering",
    kind: "transfer",
    question: "屋上菜園の散水当番で、鍵箱の暗証番号は何ですか？",
    records: [
      [
        "屋上菜園の散水当番",
        "登録名は「青空の種」です。道具を使った後は水を切ってください。",
        "青空の種",
      ],
      ["青空の種", "鍵箱の暗証番号は六八二です。作業が終わったら鍵を返してください。", "六八二"],
      [
        "屋上菜園の散水当番表",
        "散水当番の変更は電話でお願いします。鍵箱の暗証番号はここには書かないでください。",
      ],
      ["屋上菜園の見学", "見学者用の鍵箱があります。暗証番号は受付で確認してください。"],
    ],
  },
  {
    key: "drums",
    kind: "transfer",
    question: "Wie hoch war die Kaution für die rote Rahmentrommel?",
    records: [
      [
        "Rote Rahmentrommel",
        "Die Werkstatt führt die Ausleihe unter „Rosenkies“. Den Schlägel lasse ich hier.",
        "Rosenkies",
      ],
      [
        "Rosenkies",
        "Kaution von vierzig Talern bar erhalten. Die Quittung liegt bei der Aufsicht.",
        "vierzig Talern",
      ],
      [
        "Die rote Rahmentrommel im Schaufenster",
        "Wie hoch ist die Kaution für das Ausstellungsstück? Das Etikett ist verdeckt.",
      ],
      [
        "Angebot für die rote Rahmentrommel",
        "Für das Instrument ohne Griff ist die Kaution niedriger.",
      ],
    ],
  },
  {
    key: "lilac",
    kind: "transfer",
    question: "Which chute should I use to return the lilac field recorder?",
    records: [
      [
        "Lilac field recorder",
        "The lending desk filed my equipment under Boa Reef. Notes were copied onto a separate card.",
        "under Boa Reef",
      ],
      [
        "Boa Reef · dock transfer",
        "Take the bag to “North Pylon”. The counter is downstairs.",
        "North Pylon",
      ],
      ["North Pylon", "Use the chute with the amber bands. Seal the pouch twice.", "amber bands"],
      [
        "Lilac field recorder club",
        "Use the case to return the spare leads at the club. The red chute swallows loose parts.",
      ],
      [
        "Lilac field recorder repair",
        "Which chute did the old recorder fall into? Return the broken dial for recycling.",
      ],
    ],
  },
  {
    key: "corridor",
    kind: "transfer",
    question: "Quel couloir pour ma visite de la pépinière flottante ?",
    records: [
      [
        "Visite de la pépinière flottante",
        "J’ai reçu le billet QZ-00928 par courrier. Il manque le dessin du bassin.",
        "billet QZ-00928",
      ],
      [
        "QZ00928",
        "Votre couloir se trouve derrière la serre aux papillons. La porte latérale est fermée.",
        "derrière la serre",
      ],
      [
        "Visite de la pépinière flottante annulée",
        "Le couloir de service est en travaux. Cette visite concerne uniquement les guides.",
      ],
      [
        "Pépinière flottante · visite de classe",
        "Le couloir des poissons est praticable en fauteuil. Demander la rampe au gardien.",
      ],
    ],
  },
  {
    key: "windmill",
    kind: "transfer",
    question: "Where is the crane permit for the miniature windmill festival?",
    records: [
      [
        "Miniature windmill festival",
        "I’ve arranged the lift through Alder Spool for Friday morning. Remember to take hard hats.",
        "Alder Spool",
      ],
      [
        "Alder Spool · work packet",
        "The crane permit is in the transparent pouch behind the red binder.",
        "transparent pouch",
      ],
      [
        "Miniature windmill festival committee",
        "Where should we apply for a crane permit next year? I have the engineer's form.",
      ],
      [
        "Windmill festival crane safety",
        "Permit copies for the miniature cranes travel with the instructors.",
      ],
    ],
  },
  {
    key: "nylon",
    kind: "transfer",
    question: "Where is the pallet and which forklift did we book for the nylon replica?",
    records: [
      [
        "Nylon replica",
        "The workshop assigned us to “Coronet Spill”. Transfer before the evening shift.",
        "Coronet Spill",
      ],
      [
        "Coronet Spill / handover",
        "Pallet is behind curtain C. Take the docket for job UX-58731.",
        "behind curtain C",
      ],
      ["UX-58731", "Forklift number five is yours. Collect the visor at the kiosk.", "number five"],
      [
        "Nylon replica planning",
        "Nobody booked a forklift for the wooden pallet in the first draft. Send a new drawing.",
      ],
      [
        "Nylon replica training",
        "Which forklift can handle an empty pallet? Book the model with short forks for practice.",
      ],
    ],
  },
  {
    key: "withdrawn",
    kind: "caution",
    question: "Which platform will the jade theatre excursion leave from?",
    records: [
      [
        "Jade theatre excursion",
        "The old reservation was booked under Dawn Birch. I withdrew it yesterday and haven't rebooked.",
        "withdrew it yesterday",
      ],
      ["Dawn Birch", "Depart from platform four before the whistle. Keep your paper ticket."],
      [
        "Jade theatre excursion posters",
        "Which platform should we leave the theatre posters on? Check station rules.",
      ],
      [
        "Jade theatre youth excursion",
        "The youth group will leave from platform one on a later train.",
      ],
    ],
  },
  {
    key: "lunch",
    kind: "caution",
    question: "¿Cuál es el precio del almuerzo en la feria de velas?",
    records: [
      [
        "Almuerzo en la feria de velas",
        "No tenemos el menú todavía. Patrocinado por Puente Morado.",
        "No tenemos el menú",
      ],
      ["Puente Morado", "El precio del paseo incluye una bebida de bienvenida y una audioguía."],
      [
        "Feria de velas para niños",
        "El precio del almuerzo es especial para los niños menores de doce años.",
      ],
      [
        "Almuerzo escolar · feria de velas",
        "¿Cuál es el precio de las cajas para llevar? El presupuesto está en el mostrador.",
      ],
    ],
  },
  {
    key: "travelling",
    kind: "caution",
    question: "What voltage does the travelling mist sculpture need?",
    records: [
      [
        "Travelling mist sculpture",
        "Power details pending. I was thinking of commissioning Berry Brook.",
        "Power details pending",
      ],
      ["Berry Brook / lighting", "Voltage at our glass shop is 240. Bring your own converter."],
      [
        "Mist sculpture travelling case",
        "The illuminated case needs low voltage but the mist motor is separate.",
      ],
      [
        "Travelling sculpture competition",
        "Do we need a cable for the mist machine? Voltage is marked underneath.",
      ],
    ],
  },
  {
    key: "calligraphy",
    kind: "caution",
    question: "What is the address for my indigo calligraphy tutor?",
    records: [
      [
        "Indigo calligraphy tutor",
        "I left a note asking for the studio location with Wicker Vale. She hasn't replied.",
        "hasn't replied",
      ],
      [
        "Wicker Vale",
        "The address for our beekeeping club has changed. Send all jars to the orchard.",
      ],
      [
        "Calligraphy tutor forum",
        "The address for the public indigo class is printed on the poster.",
      ],
      ["Indigo tutor", "Please include an address when you return the calligraphy books."],
    ],
  },
];
