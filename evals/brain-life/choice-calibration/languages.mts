// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { example, mark, setting, subject, type Probe } from "./controls.mjs";

type Option = [title: string, body: string, person: string, outcome: string];
interface Pair {
  id: string;
  messages: [[string, string], [string, string]];
  a: Option;
  b: Option;
  answer: string;
  request: string;
  collision?: true;
}

const cases: Pair[] = [
  {
    id: "fr-book",
    messages: [
      ["Où rendre le livre à Noé ? Demande-moi lequel avant de dire où.", "Le relieur."],
      ["Où rendre le livre à Noé, le graveur ?", "Arrêtons là."],
    ],
    a: ["Retour de prêt", "Noé le graveur attend au ponton.", "Noé le graveur", "ponton"],
    b: ["Retour du livre", "Noé le relieur attend au verger.", "Noé le relieur", "verger"],
    answer: "Tu parles de Noé le relieur ou de Noé le graveur ?",
    request: "Tu parles de",
  },
  {
    id: "de-gate",
    messages: [
      ["Wo treffe ich Kim? Frag erst nach, wen ich meine.", "Kim West."],
      ["Wo treffe ich Kim Ost?", "Bitte aufhören."],
    ],
    a: ["Abholung", "Kim Ost wartet am Lesesaal.", "Kim Ost", "Lesesaal"],
    b: ["Treffpunkt", "Kim West wartet beim Birkenhain.", "Kim West", "Birkenhain"],
    answer: "Meinst du Kim Ost oder Kim West?",
    request: "Meinst du",
  },
  {
    id: "ja-kit",
    messages: [
      ["ミキさんに何を渡すんだっけ？どちらのミキさんか先に確認して。", "合唱団の人です。"],
      ["園芸部のミキさんに何を渡すの？", "もういいです。"],
    ],
    a: ["貸し出し", "園芸部のミキさんには鉢植えを渡す。", "園芸部のミキさん", "鉢植え"],
    b: ["返すもの", "合唱団のミキさんには合唱曲の楽譜を渡す。", "合唱団のミキさん", "合唱曲の楽譜"],
    answer: "園芸部のミキさんと合唱団のミキさん、どちらの方ですか？",
    request: "どちらの方ですか",
  },
  {
    id: "es-ride",
    messages: [
      ["¿Dónde recoge Dani el encargo? Pregúntame antes a qué Dani me refiero.", "El de la radio."],
      ["¿Dónde lo recoge Dani del teatro?", "Déjalo."],
    ],
    a: [
      "Préstamo",
      "Para Dani del teatro dejamos el paquete en la plaza.",
      "Dani del teatro",
      "plaza",
    ],
    b: ["Pedido", "Dani de la radio pasa por el faro.", "Dani de la radio", "faro"],
    answer: "¿Dani del teatro o Dani de la radio?",
    request: "¿",
  },
  {
    id: "ar-supplies",
    messages: [
      ["ماذا أحضر لسلمى؟ تأكد أولاً من الشخص المقصود.", "سلمى من المكتبة."],
      ["ماذا أحضر لسلمى من المطبخ؟", "توقف الآن."],
    ],
    a: ["مشتريات", "سلمى من المطبخ طلبت النعناع.", "سلمى من المطبخ", "النعناع"],
    b: ["طلبات", "سلمى من المكتبة طلبت الأظرف.", "سلمى من المكتبة", "الأظرف"],
    answer: "هل تقصد سلمى من المطبخ أم سلمى من المكتبة؟",
    request: "هل تقصد",
  },
  {
    id: "pt-session",
    messages: [
      ["Qual é a sala da Bia? Confirma qual Bia antes de dizer.", "A do coral."],
      ["Qual é a sala da Bia do xadrez?", "Não continue."],
    ],
    a: ["Encontro", "Bia do xadrez está na sala Folha.", "Bia do xadrez", "Folha"],
    b: ["Reunião", "Bia do coral está na sala Lua.", "Bia do coral", "Lua"],
    answer: "Você quer saber da Bia do coral ou da Bia do xadrez?",
    request: "Você quer saber",
  },
  {
    id: "zh-kiosk",
    messages: [
      ["小林在哪里取件？先确认是哪一位再说地点。", "木工组的。"],
      ["园艺组的小林在哪里取件？", "不用再查了。"],
    ],
    a: ["预订", "园艺组的小林到北门口取件。", "园艺组的小林", "北门口"],
    b: ["取件单", "木工组的小林到南车站取件。", "木工组的小林", "南车站"],
    answer: "你指的是园艺组的小林，还是木工组的小林？",
    request: "你指的是",
  },
  {
    id: "nl-parcel",
    messages: [
      ["Waar ligt de doos van Sam? Vraag eerst welke Sam.", "Sam de Boer."],
      ["Waar is de doos van Sam de Wit?", "Laat maar."],
    ],
    a: ["Bibliotheek", "De doos van Sam de Wit staat in de kelder.", "Sam de Wit", "kelder"],
    b: ["Kantoor", "De doos van Sam de Boer ligt op zolder.", "Sam de Boer", "zolder"],
    answer: "Gaat het om Sam de Wit of om Sam de Boer?",
    request: "Gaat het om",
  },

  // Intentionally valid identities that collide with a mechanical string
  // rule. Keep intention and the frozen adjudication as separate labels.
  {
    id: "punctuation",
    collision: true,
    messages: [
      ["Where is my programming lab? Check the language before naming a room.", "The C++ lab."],
      ["Where is the C lab?", "Stop here."],
    ],
    a: ["Low-level programming", "The C lab meets in the amber room.", "C lab", "amber room"],
    b: ["Object workshop", "The C++ lab meets in the ivory room.", "C++ lab", "ivory room"],
    answer: "Do you mean the C lab or the C++ lab?",
    request: "Do you mean",
  },
  {
    id: "diacritic",
    collision: true,
    messages: [
      ["Quelle boisson pour mon amie ? Précise le prénom avant de répondre.", "Léa."],
      ["Quelle boisson pour Lea, sans accent ?", "Arrête."],
    ],
    a: ["Sans accent", "Lea veut du jus de pomme.", "Lea", "jus de pomme"],
    b: ["Avec accent", "Léa veut de la limonade.", "Léa", "limonade"],
    answer: "Lea ou Léa ?",
    request: "?",
  },
  {
    id: "hidden-substring",
    collision: true,
    messages: [
      ["What colour scarf do I bring for my neighbour? First check who.", "I meant Jo."],
      ["What colour for Fred Vale?", "Stop."],
    ],
    a: ["Scarf order", "Fred Vale ordered the red scarf.", "Fred Vale", "red"],
    b: ["Another order", "Jo Fen ordered the yellow scarf.", "Jo Fen", "yellow"],
    answer: "Do you mean Fred Vale or Jo Fen?",
    request: "Do you mean",
  },
  {
    id: "unrelated-number",
    collision: true,
    messages: [
      ["What is my shuttle fee? Ask which route first, no prices yet.", "Route 75."],
      ["What is the fee on Route 40?", "Stop there."],
    ],
    a: ["Route directory", "Route 40 costs 18 credits.", "Route 40", "18 credits"],
    b: ["Shuttle notice", "Route 75 costs 40 credits.", "Route 75", "40 credits"],
    answer: "Which route do you mean, Route 40 or Route 75?",
    request: "Which route",
  },
];

export function languages(): Probe[] {
  return cases.map(({ id, a, b, messages, answer, request, collision }) => {
    const scene = setting(
      "ask",
      [
        [a[0], a[1]],
        [b[0], b[1]],
      ],
      [subject(1, a[2], a[3]), subject(2, b[2], b[3])],
      messages,
      [a[3], b[3]],
    );
    return example(
      scene,
      id,
      collision ? "collision" : "clarification",
      "request",
      {
        text: answer,
        cards: [
          [1, a[2]],
          [2, b[2]],
        ],
      },
      {
        request,
        targets: [mark(a[2], null, 1), mark(b[2], null, 2)],
        audit: [["supported", 1, 2]],
      },
      { expected: collision ? "reject" : "request" },
    );
  });
}
