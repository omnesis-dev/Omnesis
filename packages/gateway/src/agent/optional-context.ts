// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// These optional reads happen before there is a model to understand
// the request. Respect explicit requests for a context-free answer where
// recognized. Source restrictions and Lab permissions remain independent.
export function withoutOwnerContext(message: string) {
  if (message.length > 65_536) return true;
  const text = message.normalize("NFKC").toLowerCase().replaceAll("’", "'").replace(/\s+/gu, " ");
  // Explicit source bounds can omit any mention of memory. An ordinary
  // request for "only the date" or "just my notes" is different.
  if (
    /(?<!\p{L})(?:memory off|no (?:personal )?lookups?|(?:do not|don'?t|never) (?:look anything up|search anything))(?!\p{L})/u.test(
      text,
    ) ||
    /(?<!\p{L})(?:uniquement|seulement) (?:à partir de |d'après |selon )?(?:ce |cet |le |l')(?:texte|message|passage|extrait)(?!\p{L})/u.test(
      text,
    )
  )
    return true;
  for (const scope of text.matchAll(
    /(?<!\p{L})(?:(?:this |the (?:(?:following|supplied|given|pasted|provided) )?)(?:text|message|prompt|passage|excerpt|paragraph|input)|what i (?:just )?(?:wrote|pasted|provided|sent)(?: here)?)(?!\p{L})/gu,
  )) {
    const before = text.slice(Math.max(0, scope.index - 24), scope.index);
    const after = text.slice(scope.index + scope[0].length, scope.index + scope[0].length + 24);
    if (
      /(?<!\p{L})(?:only|solely|just) (?:(?:from|on|to|use|using|with) )?$/u.test(before) ||
      /^ (?:only|alone|and nothing else)(?!\p{L})/u.test(after)
    )
      return true;
  }
  if (
    /(?<!\p{L})(?:keep|leave) (?:my|our) [^.!?]{1,48} (?:alone|out of (?:it|this|your answer))(?!\p{L})/u.test(
      text,
    )
  )
    return true;
  const requests =
    /(?<!\p{L})(?:(?:do not|don'?t|never|no need to) (?:use|consult|search|read|open|check|access|include|refer to|look at|look up|look through|bring in|draw on|rely on|retrieve)|ignore|forget|skip|avoid|without|refrain from|ne pas|ne (?:te sers|vous servez) pas|n'utilise(?:z)? pas|ne consulte(?:z)? pas|sans|no uses?|no consultes|sin|ohne|non (?:usare|consultare)|senza|não use|sem)(?!\p{L})/gu;
  const resource =
    /(?<!\p{L})(?:memory|memories|wiki|brain|life overview|current context|(?:today|this week)(?:'s)? brief|personal|private|(?:know|remember) about (?:me|us)|(?:earlier|prior|past|previous) (?:chats|conversations|messages)|(?:my|our) (?:(?:saved|earlier|prior|past|previous) )?(?:data|history|records|notes|files|messages|profile|emails|documents|calendar|context|account|inbox|mailbox|mail|archives|folders|chats|conversations)|saved (?:context|notes|records|history)|mémoire|(?:mes|mon|ma|mis|mi|meine|miei|meus) (?:notes|notas|dossiers|fichiers|données|documents|datos|archivos|calendrier|agenda|correo|calendario|nachrichten|daten|akten|dateien|dati|documenti|dados|arquivos)|memoria|gedächtnis|privat\p{L}*|person(?:al|nel)\p{L}*|persönlich\p{L}*|memória)(?!\p{L})/u;
  for (const hit of text.matchAll(requests)) {
    if (
      /^(?:forget|ignore|skip|avoid)$/u.test(hit[0]!) &&
      /(?:don'?t|not|never) $/u.test(text.slice(Math.max(0, hit.index - 10), hit.index))
    )
      continue;
    const at = hit.index + hit[0].length;
    const rest = text.slice(at, at + 80).split(/[.?!]/u, 1)[0]!;
    // A request to preserve data while doing something else can
    // itself need context ("without losing my notes").
    if (hit[0] === "without" && /^ (?:losing|deleting|erasing|damaging|changing) /u.test(rest))
      continue;
    if (resource.test(rest)) return true;
  }
  return /(?<!\p{L})no (?:records(?=[.!?]|$)|wiki context|brain context|personal (?:data|records|context|history)|private (?:data|records)|memory(?! of\b))(?!\p{L})/u.test(
    text,
  );
}
