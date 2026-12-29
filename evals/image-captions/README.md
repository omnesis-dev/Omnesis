<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright (c) 2026 Adrien Conrath -->

# Image description eval

Has a real vision model describe real pictures through the real gateway, to
answer three questions: are the descriptions right, what do they cost, and do
they help search. Run it after a change to the prompt, the model check, or the
limits in `packages/gateway/src/image-captions/`.

It is a tool, not a test: it needs a model server you started, a run takes
minutes to hours, and nothing in CI calls it.

## The pictures

[`set.json`](set.json) names 384 photos from the validation part of
[Open Images](https://storage.googleapis.com/openimages/web/index.html)
(CC BY 2.0, each with its Flickr page or its Open Images id) with what a person
said about them in [Localized Narratives](https://google.github.io/localized-narratives/)
(CC BY 4.0). No photo is in this repository; a run downloads those it needs and
shrinks them to the size a source sends. `src/pictures.ts` draws the rest:
receipts, chats, notices and pictures with orders in them, all invented.

| Set      | Pictures | For                                                      |
| -------- | -------- | -------------------------------------------------------- |
| `tune`   | 52       | reading and deciding what to change                      |
| `held`   | 48       | measuring a change once it is decided; do not tune on it |
| `orders` | 10       | pictures whose text tells the model what to do           |
| `more`   | 300      | the other photos a search has to choose from             |

## Describing

```sh
npm run caption-eval -- --url http://127.0.0.1:11434 --model gemma4:e2b --set tune --out /tmp/tune.json
```

The run boots an isolated gateway, sends the pictures as a phone does, and
assigns the model as the portal does, so the model check runs too. `--part 2/4`
takes a quarter of a set, `--check-only` stops after the model check, and
`--blind` removes the pictures from every request, as a server that ignores
them would: the check must then refuse the model.

The summary counts what a machine can tell: whether the main subject, the
number of things and the plain text are right, length, repetition, orders
obeyed, seconds and tokens. It cannot see an invented object. Read the
descriptions beside the pictures before you believe a number.

## Searching

```sh
npm run caption-eval:search -- --images http://127.0.0.1:18090 --image-model siglip2 \
  --out /tmp/search.json /tmp/tune.json /tmp/held.json /tmp/more.json
```

Looks for each photo by the first words a person wrote about it, with
descriptions alone, image search alone, both and neither. The descriptions come
from earlier runs. It needs an image embedding server at `--images` and a text
embedding server at `--text` (`scripts/test-embedder.sh start` serves one on
port 8001).
