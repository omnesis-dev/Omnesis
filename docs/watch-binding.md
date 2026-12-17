# Watching someone who hasn’t appeared yet

A watch can match a reported address before the first message arrives. It
doesn’t need a directory entry. When the request is about a known person
across their different addresses, use the existing person ID predicate,
which follows merges.

## An exact address or document

For “Tell me when the billing desk writes”, if the user supplied an address,
a document source can use this filter.

```json
{
  "source": "gmail",
  "event": ["created"],
  "bind": { "role": "sender", "kind": "email", "value": "billing@example.org" }
}
```

- Choose a role the source declares. A name or a mention in free text cannot
  identify a sender. A role needs one holder and one distinct handle of the
  chosen kind. Two recipients make a recipient binding ambiguous, even if one
  address matches. A document-level person predicate for that same role is
  rejected because the graph can’t establish that both assertions refer to the
  same mention.
- On an authored item, use `source.document_item` with role `item_author`.
  A participant in the surrounding conversation can’t stand in for the writer.
  A document that declares items cannot combine a document binding with text
  recall.
- `email` compares the trimmed, lowercased address including any plus tag.
  `phone` takes an international E.164 number. `lid` is a platform handle, case
  sensitive and scoped to the event’s source account. The same local handle on
  two accounts produces two different keys. For a literal `lid` supply
  `bind.sourceId` with the exact account's full source ID as well as `value`.
  The account must be covered by the outer source filter.
- For an exact document, `filter.docId` takes the gateway UUID. A future
  document may have no UUID yet. Use a declared metadata field such as an
  order reference, or a lexical match and a judge when the reference is in
  text. Don’t invent an ID or substitute a similar name.
- The sender in a header is a claim. Matching it does not authenticate a
  person or give a message authority over the watch.

## A role the next event will fill

Suppose official award notices have exactly one recipient, the winner.
To watch for a later invoice from that address, constrain the first source
to the official notices and the second to invoices. Both sources must
provide the same award reference. Here are the projections for a source
that declares `extra.award`.

| Source    | `filter.bind`                         | `output_map`                                             |
| --------- | ------------------------------------- | -------------------------------------------------------- |
| `notice`  | `{"role":"recipient","kind":"email"}` | `{"who":"$e.binding","award":"$e.metadata.extra.award"}` |
| `invoice` | `{"role":"sender","kind":"email"}`    | `{"who":"$e.binding","award":"$e.metadata.extra.award"}` |

Join the two events in journal order with a bounded sequence.

```json
{
  "id": "follow",
  "type": "stateful.sequence",
  "order": ["notice", "invoice"],
  "inputs": {
    "notice": { "role": "arm", "key": { "who": ".who", "award": ".award" } },
    "invoice": { "role": "arm", "key": { "who": ".who", "award": ".award" } }
  },
  "deadline": "30 days",
  "on_collision": "reset"
}
```

When `value` is absent, every outgoing edge must use the projected
`$e.binding` directly in its key or as the member of a collection. For example,
a collection keyed by award can set `member` to `.who` to count distinct
senders within that award. A watch cannot send that source straight
to the sink. Use the same identifier kind on both edges. A missing or
ambiguous handle produces no signal. The award key keeps two wins by the
same person separate.

A sequence ignores an invoice observed before the notice. A new recipient
creates a separate key. It cannot revoke the previous award by itself.
Use an explicit cancellation for a retraction. If the winner appears only
in prose, a recipient binding does not answer the question.

## What the journal retains

The gateway records deterministic SHA-256 equality tokens for supported
roles, using identifiers supplied on that revision. It does not copy an
alias directory into the journal. Treat tokens as private because guessed
addresses can be checked against them. Only the selected token can be
projected with `$e.binding`. Prefer document references for notifications
and judge evidence. A literal address remains in the saved watch definition.

Older events without tokens never match these filters. Replaying them does
not consult today’s directory or assign a current address to an old event.
