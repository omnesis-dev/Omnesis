// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { explicitContextLimit } from "./optional-context-limits.js";

// These optional reads happen before there is a model to understand
// the request. Respect explicit requests for a context-free answer where
// recognized. Source restrictions and Lab permissions remain independent.
export function withoutOwnerContext(message: string) {
  if (message.length > 65_536) return true;
  const text = message
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘ʼ]/gu, "'")
    .replace(/\s+/gu, " ");
  // Explicit source bounds can omit any mention of memory. An ordinary
  // request for "only the date" or "just my notes" is different.
  if (
    /(?<!\p{L})(?:memory off|no (?:personal )?lookups?|(?:do not|don'?t|never) (?:look anything up|search anything))(?!\p{L})/u.test(
      text,
    )
  )
    return true;
  // An explicit wiki-only scope should not trigger unrelated automatic
  // reads before the agent can choose the requested page. Require the
  // restriction on the source, not just on the detail being requested.
  if (
    /(?:^|[.!?]) *(?:please,? )?(?:the )?wiki(?: pages?)? only *(?=$|[.,!?:—–-])/u.test(text) ||
    /(?<!\p{L})(?:(?:only|solely|exclusively) (?:use|consult|search|open|read|check|from|on)|(?:use|using|consult|search|open|read|check|from|on) (?:only|solely|exclusively)) [^.!?]{0,96}(?<!\p{L})wiki(?!\p{L})/u.test(
      text,
    ) ||
    /(?<!\p{L})(?:use|using|consult|search|open|read|check) [^.!?]{0,96}(?<!\p{L})wiki(?: page)? (?:alone|and nothing else|only(?=[,.!?]|$))(?!\p{L})/u.test(
      text,
    )
  )
    return true;
  // Find the source first so "only the time" cannot reach across a
  // sentence to an unrelated "this message". Check both word orders.
  for (const scope of text.matchAll(
    /(?<!\p{L})(?:(?:this|my current) (?:chat|conversation|message)|the (?:supplied|provided|attached|following|given) (?:material|information|data|notes)|(?:this|the (?:following|supplied|given|pasted|provided|attached)) sentence|(?:this |the (?:(?:following|supplied|given|pasted|provided|attached) )?)(?:text|message|prompt|passage|excerpt|paragraph|input|note)|(?:the )?(?:text|message|paragraph|sentence|passage|excerpt|note) (?:itself|below|above|here)|(?:what|the (?:facts|details|information|data|words|material|notes|context|text|content|evidence)(?: that)?) i(?:'ve| have)? (?:just )?(?:wrote|written|pasted|provided|sent|included|given|give|provide)(?: here| below| above)?)(?!\p{L})/gu,
  )) {
    const before = text.slice(Math.max(0, scope.index - 96), scope.index);
    const end = scope.index + scope[0].length;
    if (
      /(?<!\p{L})(?:only|solely|just|exclusively|stick to|limit yourself to|nothing (?:beyond|outside|but)) (?:(?:from|on|to|use|using|with) )?(?:(?:(?:the )?(?:facts|details|information|data|words|material|notes|content|context|evidence) (?:(?:given|supplied|provided|included|contained) )?|what(?:'s| is) )(?:in|from|of|within) )?$/u.test(
        before,
      ) ||
      /^ (?:only|alone|and nothing else)(?!\p{L})/u.test(text.slice(end, end + 24))
    )
      return true;
  }
  if (
    /(?<!\p{L})(?:as (?:if|though) (?:you )?(?:(?:knew|know) nothing about|(?:didn't|don't|did not|do not) know(?: anything about)?) (?:me|us)|no (?:prior|personal|previous) (?:context|information|knowledge) (?:of|about) (?:me|us))(?!\p{L})/u.test(
      text,
    )
  )
    return true;
  if (
    /(?<!\p{L})(?:keep|leave) (?:my|our) [^.!?]{1,48} (?:alone|out of (?:it|this|your answer))(?!\p{L})/u.test(
      text,
    )
  )
    return true;
  if (explicitContextLimit(text)) return true;
  return /(?<!\p{L})no (?:originals|records(?=[.!?]|$)|wiki context|brain context|personal (?:data|details|information|records|context|history)|private (?:data|records)|memory(?! of\b))(?!\p{L})/u.test(
    text,
  );
}
