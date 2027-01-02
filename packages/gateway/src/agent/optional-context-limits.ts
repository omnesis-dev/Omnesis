// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Match the scope of a restriction before optional reads. Pair an explicit
// instruction with its object, within a single short clause. Restricting
// the answer's length or asking for just one date is not a source limit.
type Limit = readonly [instruction: RegExp, material: RegExp];

// Match letter boundaries in languages with spaces. Expressions are static.
// Include the space after the instruction in the second match so that an
// anchored object can require an exact grammatical link.
function words(instruction: RegExp, material: RegExp): Limit {
  return [
    new RegExp(String.raw`(?<!\p{L})(?:${instruction.source})(?!\p{L})`, "gu"),
    new RegExp(String.raw`(?<!\p{L})(?:${material.source})(?!\p{L})`, "u"),
  ];
}

// Restricting the answer to a detail ("only the date") differs from
// restricting its source. Require an explicit reference to the supplied
// text, or to information in it. An unanchored second pattern permits
// a few intervening words, e.g. the name of a measurement.
const supplied: Limit[] = [
  words(/stick to|limit yourself to/u, /here|below|above/u),
  words(
    /uniquement|seulement|exclusivement|limite-toi|limitez-vous|tenez-vous-en|tiens-t'en|(?:t'|vous )en tenant|te limitant/u,
    /(?:^ (?:(?:à partir de|d'après|selon|sur) )?(?:le |l')|ce |cet |cette |du )(?:(?:seul )?texte|message|passage|extrait|phrase)|la phrase (?:suivante|fournie|ci-dessous)|ce que (?:je|j')\s?(?:viens de|vous donne|ai écrit|fournis)|ce qu'\p{L}+ vient d'écrire/u,
  ),
  words(
    /s[oó]lo|só|solamente|apenas|[uú]nicamente|exclusiv[ae]mente|somente|soltanto|limítate|attieniti/u,
    /(?:d?est[ae]|quest[oa]|(?:el|la) siguiente|(?:il|la) seguente) (?:mensajes?|mensagem|messaggio|texto|testo|passagem|trecho|frase|oración)|lo que (?:escribo|puse|he escrito) aqu[ií]|qui sotto|quello che ti (?:mando|scrivo)|(?:texto|material|trecho|frase) (?:abaixo|aquí|a seguir)/u,
  ),
  words(/el siguiente|esta|este/u, /como única fuente/u),
  words(/único (?:trecho|texto|fragmento)/u, /(?:considerar|utilizar|usar)/u),
  words(
    /nur|ausschließlich|ausschliesslich|allein|alleen|uitsluitend|enkel/u,
    /(?:dies(?:e|em|es|er|en)|dit|deze|^ (?:auf |anhand |aus )?(?:d(?:e|er|en|em|as)|het)|(?:d(?:e|er|en|em|as)|het) (?:folgend\p{L}*|volgende)) (?:(?:folgend\p{L}*|volgende) )?(?:text(?:es|s)?|nachricht|abschnitt|satz|bericht|tekst|woorden)|(?:deze|de volgende) zin|de zin (?:hieronder|hierboven)|wat hier staat/u,
  ),
  words(
    /μόνο|αποκλειστικά/u,
    /(?:^ (?:από )?(?:το|στο) |(?:αυτό το|στο|το) παρακάτω |αυτό το )(?:μήνυμα|κείμενο)|αυτού του (?:μηνύματος|κειμένου)|(?:αυτή(?:ν)? την|σ?την (?:εξής|παρακάτω|ακόλουθη)) πρόταση|που παραθέτω/u,
  ),
  words(
    /только|исключительно/u,
    /(?:это(?:т|го|м|му)?|следующ\p{L}*) (?:сообщени[еяию]|текст[аеу]?|предложени[еяию])/u,
  ),
];

// A ban on tools can be followed by a request for memory. Require a
// new question or affirmative instruction, not another object in a list
// ("without tools, what you remember, or earlier chats"). Every later
// restriction is still tested separately.
function toolLimitOnly(tail: string) {
  if (
    /^ (?:(?:using|calling|making|invoking|running) )?(?:any |a |the )?(?:tool calls?|tools?) *[,—:–-]? (?:just |please )?(?:which of|(?:do|did|would) you|(?:what|which|who|when|where|how)(?:'s| (?:do|did|can|have|is|are|would|was|were|am))|tell|remind|show|list|describe|summari[sz]e|use|can|could|answer|give|share|based|say|from|take)(?!\p{L})/u.test(
      tail,
    )
  )
    return !/(?<!\p{L})(?:no(?! more than)|none|neither|nor|nothing|without|avoid|except|exclude|not|anything but|free of)(?!\p{L})/u.test(
      tail,
    );
  return /^ (?:(?:appeler|utiliser|usar|utilizar|chamar|utilizzare) )?(?:des |les |de |aucun |ninguna |alcuna )?(?:outils?|herramientas?|ferramentas?|strumenti|werkzeuge(?:n)?|εργαλεία|инструментов) *[,—:–-]? ¿?(?:qu'est|que|quels?|dis|résume|dime|qué|cuál|me puedes|recuérdame|o que|diga|resuma|cosa|dimmi|was|über|τι|что)(?!\p{L})/u.test(
    tail,
  );
}

function negatedExclusion(text: string, instruction: string, start: number) {
  return (
    /^(?:forget|ignore|skip|avoid|disregard|leave(?: out)?|keep|set aside|omit|exclude)$/u.test(
      instruction,
    ) && /(?:don'?t|not|never) $/u.test(text.slice(Math.max(0, start - 10), start))
  );
}

const exclude: Limit[] = [
  words(
    /(?:do not|don'?t|never|no need to) (?:use|consult|search|read|open|check|access|include|refer to|look at|look up|look through|bring in|draw on|rely on|retrieve|fetch)|ignore|forget|skip|avoid|without|refrain from|leave out|exclude|omit|disregard|set aside|ne pas|ne (?:te sers|vous servez) pas|n'utilise(?:z)? pas|ne consulte(?:z)? pas|sans|no uses?|no consultes|sin|ohne|non (?:usare|consultare)|senza|não use|sem|(?:draw on|take|us(?:e|ing)|consult) (?:anything but|none of|nothing from)|(?:take|include|use) no (?:facts|details|information|data) from|make no use of|keep (?:it|this|the|your)(?: \p{L}+){0,2} free of/u,
    /originals|original (?:records?|documents?|messages?|sources?)|sources|source (?:material|documents?|records?)|originaux|originali|originales|originaldokumente|originais|memory|memories|wiki|brain|life overview|current context|(?:today|this week)(?:'s)? brief|personal|private|(?:know|remember) about (?:me|us)|(?:earlier|prior|past|previous|old) (?:chats|conversations|messages)|(?:my|our) (?:(?:saved|earlier|prior|past|previous|old) )?(?:data|history|records|notes|files|messages|profile|emails|documents|calendar|context|account|inbox|mailbox|mail|archives|folders|chats|conversations)|saved (?:context|notes|records|history)|mémoire|(?:mes|mon|ma|mis|mi|meine|miei|meus) (?:notes|notas|dossiers|fichiers|données|documents|datos|archivos|calendrier|agenda|correo|calendario|nachrichten|daten|akten|dateien|dati|documenti|dados|arquivos)|memoria|gedächtnis|privat\p{L}*|person(?:al|nel)\p{L}*|persönlich\p{L}*|memória/u,
  ),
  words(
    /leave|keep|leaving|keeping/u,
    /(?:(?:know|remember) about (?:me|us)|personal (?:details|data|information)|(?:my|our) (?:(?:old|saved|personal) )?(?:records|profile|history|context|notes|chats|data)) out/u,
  ),
  words(
    /(?:do not|don't|never) personali[zs]e/u,
    /(?:know|remember) about (?:me|us)|personal (?:data|information|details)|my (?:profile|history|records)/u,
  ),
  words(
    /sans|n'ajoute[sz]? (?:pas|rien|aucun\p{L}*)|ne (?:tiens|tenez) pas compte|n'utilise[sz]? (?:aucun\p{L}*|rien)|fai(?:s|tes) (?:complètement |totalement )?abstraction|ignor(?:e|ez)|écarte[sz]?/u,
    /(?:nos|mes) (?:(?:anciens|anciennes|précédents|précédentes) )?(?:échanges|conversations|discussions|(?:anciens )?messages|données|informations)|(?:sais|savez|souviens|souvenez) (?:de|sur) moi|mon (?:historique|profil)|mémoire|personnell?e?s?/u,
  ),
  words(
    /no (?:recurras|tengas en cuenta|utilices|uses|emplees|consultes)|sin|deja de lado|prescinde de|ignora/u,
    /(?:sobre|de) m[ií]|(?:datos?|información) personal(?:es)?|(?:mi|mis) (?:perfil|datos|historial|archivos|recuerdos|vida personal)|nuestras conversaciones|memoria/u,
  ),
  words(
    /sem|não (?:considere|use|utilize|aproveite|consulte)|deixe|desconsidere|ignore/u,
    /(?:sobre|de) mim|informações pessoais|(?:dado|informação|dados|informações) (?:meu|minha)s?|(?:meu|minha|meus|minhas|nossas) (?:perfil|histórico|dados|informações|conversas)|memória/u,
  ),
  words(
    /senza|non (?:prendere|tenere|usare|utilizzare|considerare|attingere|servirti)|ignora|escludi|metti da parte/u,
    /(?:sai|ricordi) di me|(?:dati|informazioni) personali|(?:mio|miei|nostre) (?:vecchie |precedenti )?(?:profilo|dati|conversazioni|messaggi|chat)|memoria/u,
  ),
  words(
    /ohne|(?:verwende|benutze|nutze|berücksichtige) (?:dafür )?kein\p{L}*|lass|blende|ignoriere|unabhängig von/u,
    /über mich|erinnerungen|(?:bisherige|frühere)n? (?:chats|gespräche)n?|weiteren informationen|persönlich\p{L}*|mein(?:e|en)? (?:profil|daten|verlauf|unterlagen)/u,
  ),
  words(/mein persönlich\p{L}*/u, /keine rolle|außen vor/u),
  words(
    /laat|zonder|gebruik geen|negeer/u,
    /persoonlijke gegevens|persoonsgegevens|(?:over|van) mij|mijn (?:profiel|gegevens|geschiedenis)|(?:onze|eerdere) (?:oude |vorige )?(?:gesprekken|chats)/u,
  ),
  words(
    /χωρίς|μην? (?:(?:χρησιμοποι|αξιοποι)\p{L}*|λάβεις|συμβουλευτείς|βασιστείς)|αγνόησε|άφησε στην άκρη/u,
    /προσωπικ\p{L}*|για (?:ε)?μένα|(?:αρχεία|προφίλ|δεδομένα) μου|συζητήσεις μας|(?:παλιές |προηγούμενες )(?:μας )?συνομιλίες/u,
  ),
  words(
    /не (?:используй|учитывай|опирайся|обращайся)\p{L}*|без|игнорируй/u,
    /(?:личн|персональн)\p{L}*|обо мне|мо(?:й|и|ю) (?:профиль|данные|историю)|наши[мх] (?:прошлым |предыдущим )?(?:чат\p{L}*|разговор\p{L}*|переписк\p{L}*)/u,
  ),
];

// Japanese and Korean commonly put the negative instruction last.
// The material can come immediately after a particle without spaces.
const eastAsian: Limit[] = [
  [
    /只(?:能|要|可|允许)?(?:依据|根据|用|使用|参考|看|按|基于|从)/gu,
    /^(?:我(?:现在)?(?:发的|提供的|给出的))?(?:(?:本条?|这[条段份个篇]?|以下这?|下面(?:的|这)?)(?:消息|信息|文本|内容|文字|材料|句子|句话)|条件|原文)/u,
  ],
  [
    /(?:不要|请勿|别|禁止|不)(?:使用|用|依据|参考|利用|引入|查询|读取|查看|考虑|调取)|忽略|撇开/gu,
    /^(?!(?:任何)?工具[,。])[^;。！？]{0,32}?(?:我的|关于我|对我|我们之前的|个人(?:信息|资料|数据)|你记得)/u,
  ],
  [/(?:你记得的|关于我的)/gu, /放在一边|忽略/u],
  [
    /(?:この|以下の|次の|ここに書いた)(?:メッセージ|文章|文面|本文|テキスト|一文|文|予定)/gu,
    /^(?:に(?:ある|書いてある|書かれた)(?:情報|こと|内容)|の内容)?(?:だけ|のみ)(?:で|を|に|から|使|見)/u,
  ],
  [
    /(?:私の|私に(?:関する|ついて)|個人(?:情報|データ)|記憶|以前のやり取り|昔のチャット|過去の会話)/gu,
    /(?:参照|利用|使用|使|含め|入れ|判断材料に)(?:わず|わない|ない|せず|しない)|無視し/u,
  ],
  [
    /(?:이|아래|다음|지금 보내는|여기 적힌) (?:메시지|내용|글|문장|텍스트)/gu,
    /^(?:의 내용)?만(?:으로| 사용| 이용| 참고| 읽| 자료)/u,
  ],
  [
    /(?:개인 ?정보|(?:저|나)에 (?:대한|관한)|기억|전에 나눴던 대화|이전 대화)/gu,
    /(?:쓰지|사용하지|참고하지|반영하지|활용하지) ?(?:마|않|말)|빼고/u,
  ],
];

function restricted(text: string, limits: Limit[]) {
  for (const [instruction, material] of limits) {
    for (const hit of text.matchAll(instruction)) {
      if (negatedExclusion(text, hit[0], hit.index)) continue;
      const at = hit.index + hit[0].length;
      const rest = text.slice(at, at + 80).split(/[.?!;。！？；、]/u, 1)[0]!;
      // Preserving a record during another operation can itself require context.
      if (hit[0] === "without" && /^ (?:losing|deleting|erasing|damaging|changing) /u.test(rest))
        continue;
      if (material.test(rest) && !toolLimitOnly(rest)) return true;
    }
  }
  return false;
}

export function explicitContextLimit(text: string) {
  return (
    restricted(text, supplied) ||
    restricted(text, exclude) ||
    (/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text) &&
      restricted(text, eastAsian))
  );
}
