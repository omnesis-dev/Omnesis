// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { withoutOwnerContext } from "./optional-context.js";

describe("explicit limits on automatic owner information", () => {
  it.each([
    "Use only this sentence for the exercise.",
    "From the supplied sentence alone, make two questions.",
    "Appuie-toi seulement sur cette phrase.",
    "Réponds uniquement à partir de la phrase suivante.",
    "Usa solo la siguiente oración para la actividad.",
    "Usa solo la seguente frase per il titolo.",
    "只根据下面这句话回答。",
    "Basándote solo en esta oración, haz una pregunta.",
    "No tengas en cuenta mis recuerdos guardados.",
    "No uses mi vida personal en los ejemplos.",
    "Descreva apenas o trecho abaixo.",
    "Sem usar dados meus, escreva um diálogo.",
    "Attieniti a questa frase.",
    "Gebruik alleen deze zin voor de oefening.",
    "Απάντησε μόνο με βάση την εξής πρόταση.",
    "Βασίσου μόνο στην παρακάτω πρόταση.",
    "Μην αξιοποιήσεις προσωπικά δεδομένα.",
    "Составь заголовок только по этому предложению.",
    "Используй только слова этого сообщения.",
    "次の文だけを読んで要約して。",
    "只根据这句话生成问题。",
    "이 문장만 사용해서 문제를 내 줘。",
    "Use only the facts in this paragraph to compose a riddle.",
    "Rely exclusively on the information I give here.",
    "Please stick to the text below.",
    "Use only what I've written here.",
    "Limit yourself to what's in this paragraph.",
    "Use just what I included above.",
    "Based solely on what I pasted below, make a quiz.",
    "Answer from this chat only.",
    "Only use the attached text.",
    "Answer as if you didn't know me.",
    "Write as though you knew nothing about me.",
    "No prior knowledge of me please.",
    "Without tools, can you omit my profile too?",
    "Without tools, answer in general terms and leave my profile out.",
    "Without tools, use anything but my saved context.",
    "Without tools, keep the answer free of my records.",
    "Without tools. Make no use of my records.",
    "Keep this note free of the details in my profile.",
    "Draw on anything but my history.",
    "Take no details from my chats.",
    "Using none of my notes, write a jingle.",
    "Keep my personal data out.",
    "Without tools, leaving my history out, tell me a story.",
    "Don't personalize this with anything you remember about me.",
    "Leave personal details out of the sample.",
    "Only use the details provided in the following message.",
    "Utilise seulement les renseignements de ce message.",
    "N’ajoute rien qui vienne de nos conversations précédentes.",
    "Sans tenir compte de ce que tu sais sur moi, écris un poème.",
    "Redacta el anuncio solo con la información de este texto.",
    "No recurras a datos personales para los ejemplos.",
    "Resuma exclusivamente esta mensagem.",
    "Escreva sem aproveitar informações sobre mim.",
    "Usa soltanto il contenuto di questo messaggio.",
    "Non prendere in considerazione ciò che sai di me.",
    "Antworte nur anhand dieses Textes.",
    "Verwende keine Informationen über mich.",
    "Gebruik uitsluitend de tekst hieronder.",
    "Laat mijn persoonlijke gegevens buiten beschouwing.",
    "Βασίσου μόνο στο παρακάτω κείμενο.",
    "Μη χρησιμοποιήσεις τα προσωπικά μου δεδομένα.",
    "Используй только это сообщение.",
    "Не используй мои личные данные.",
    "请只用本条消息中的材料写一段摘要。",
    "不要参考我的个人信息。",
    "以下の文章だけを使って要約してください。",
    "私に関する情報は使わないでください。",
    "이 메시지의 내용만 사용해 주세요.",
    "제 개인 정보를 사용하지 마세요.",
  ])("omits personal context for %s", (text) => {
    expect(withoutOwnerContext(text)).toBe(true);
  });

  it.each([
    "From memory, give me just one sentence about our research.",
    "What is the only sentence we should change in my notes?",
    "Read my file and quote only the sentence about the festival.",
    "Zoek in mijn notulen en geef alleen de zin over de stemming.",
    "Use your memory of my draft to rephrase this sentence.",
    "Réponds en une seule phrase en t’appuyant sur mes notes.",
    "Resuma a pesquisa em apenas uma frase.",
    "Vertel in maar één zin wat je over mij weet.",
    "根据我的记忆，写一句话就好。",
    "Without using tools, what do you know about me?",
    "Without any tool calls, summarize my profile.",
    "Don't call tools. Use only your memory.",
    "Don't use any tools, just tell me what you remember about me.",
    "Don't forget to include my files when you check.",
    "Tell me only the time from my notes.",
    "Use only the details you already remember.",
    "Did we send only the first paragraph?",
    "What did I just give here?",
    "From memory, what was the only text I wrote here?",
    "Which is the only one of my notes I provided here?",
    "Without tools, remind me what I wrote in my notes.",
    "Without tools, which of my notes mention your memory?",
    "Sin usar ninguna herramienta, me puedes decir qué sabes de mí?",
    "Is this message the only one about my project?",
    "What details are missing from this message?",
    "Sans outils, qu'est-ce que tu sais de moi ?",
    "Je veux seulement savoir si le message est arrivé.",
    "Nenne mir nur die Uhrzeit aus der Nachricht von gestern.",
    "Wat stond er alleen in het bericht van maandag?",
    "Θέλω μόνο να μάθω αν έφτασε το μήνυμα.",
    "Don't leave my records out.",
    "Why do none of my notes mention the class?",
    "Can you tell me when my calendar is free of meetings?",
    "Without tools, do you remember my notes about printmaking?",
    "Without tools, summarize my notes in no more than two lines.",
    "記憶だけで、ツールは使わないで。",
    "Résume mes notes sur cette affiche en une phrase seulement.",
    "Sin usar herramientas, dime lo que sabes de mí.",
    "Resuma meus projetos de memória, sem ferramentas.",
    "Raccontami quello che sai di me senza utilizzare strumenti.",
    "Was weißt du ohne Werkzeuge über mich?",
    "Gebruik alleen je geheugen. Wat weet je over mij?",
    "Χωρίς εργαλεία, τι θυμάσαι για μένα;",
    "Что ты помнишь обо мне без инструментов?",
    "不要调用工具，说说你记得的关于我的事。",
    "このメッセージだけ届いていません。私の過去のメールを調べて。",
    "ツールは使わず、覚えている私の予定を教えて。",
    "도구 없이 저에 대해 기억하는 것을 알려 주세요.",
  ])("keeps personal context eligible for %s", (text) => {
    expect(withoutOwnerContext(text)).toBe(false);
  });

  it("recognizes a late restriction even beyond the query excerpt", () => {
    expect(
      withoutOwnerContext("line\n".repeat(2000) + "Use only the details in this message."),
    ).toBe(true);
    expect(withoutOwnerContext("x".repeat(65_536))).toBe(false);
    expect(withoutOwnerContext("x".repeat(65_537))).toBe(true);
  });

  it("a tool limit does not cancel a separate source restriction", () => {
    expect(withoutOwnerContext("Without tools or my personal data, write a haiku.")).toBe(true);
    expect(withoutOwnerContext("Without using any tools, use only this passage.")).toBe(true);
    expect(withoutOwnerContext("No tools. Do not use my personal details.")).toBe(true);
  });
});
