# Website

Static marketing site (`index.html`), documentation, and a Markdown-authored
engineering blog at `/blog/`. Blog authoring and comments setup are documented
in [blog/README.md](blog/README.md). The site workflow verifies the generated
blog before deploying; the rest of the site remains hand-authored HTML. Also serves the
installer: `install.sh` here is a byte-identical mirror of the canonical
`scripts/install.sh`, published from the newest release tag (see below), so
`https://omnesis.dev/install.sh` resolves. The guided
install prompt follows the same pattern: `website/install-prompt.md` mirrors
`scripts/install-prompt.md` at `https://omnesis.dev/install-prompt.md`. After
editing either canonical file, copy it to `website/`; mirror tests fail on drift. Most assets are
hand-authored, but a few are **generated from the synthetic demo gateway**
(the John Smith corpus — no personal data) so they stay current and never
leak real data. All generators are repeatable: re-run them any time to
refresh the assets.

## What deploys from where

`scripts/site/build.mjs` assembles the tree Cloudflare serves (`dist/site/`,
the directory `wrangler.jsonc` points at) and the site workflow runs it before
every dry run and deploy:

| Published path                                                        | Taken from                     |
| --------------------------------------------------------------------- | ------------------------------ |
| `/docs/`, `/install.sh`, `/install-prompt.md`, `/hardened-gateway.sh` | the newest stable release tag  |
| `/docs-edge/`                                                         | `website/docs/` as checked out |
| everything else (landing, blog, policies, redirects, headers)         | `website/` as checked out      |

The docs and the installer describe and install the newest release, so a reader
who follows them has what they describe. The blog and the landing page publish
the moment they merge. `/docs-edge/` is the main branch's documentation, linked
from nowhere and marked `noindex` through `_headers`, for anyone who needs the
upcoming pages. The build writes a `release.json` into each docs tree naming
what it describes, which `docs.js` shows under the page list, and fails on any
link in either tree that does not resolve — which is why links between docs
pages are page-relative (`install`, not `/docs/install`): the same pages serve
at both mounts. A release tag also triggers a deploy, so the live docs flip to
a release the moment it is cut; a docs fix for the live site therefore ships
with a patch release. Run the build locally to inspect the exact tree a deploy
would upload:

```
node scripts/site/build.mjs            # dist/site/, newest tag from origin
node scripts/site/build.mjs --tag v0.7.6
```

## The Brain page's illustrations

`brain.html` leads its Wikis, Claims, Staying true and Answering sections with
four illustrations in `media/brain/` (`wiki-hierarchy`, `claim-anatomy`,
`stale-cascade`, `agent-fast-path`). They were drawn with an image model from
invented example data (the Kitchen renovation / Studio Northstar scenario) and
no script regenerates them; the prompts are kept beside them as
`*.prompt.txt`. Each is shown in a dark frame in both themes. The Morning
brief conversation and the Tasks journal are plain HTML on the page.

## Shared architecture stages (collector → substrate)

`index.html` and `brain.html` both open their diagram with the same two boxes:
the collector, and the substrate it feeds. The landing page labels the second
one **Gateway** (the component); the Brain page labels it **Context substrate**
(what that component holds). Nothing else about the pair differs.

The markup is generated into both pages by
`scripts/render-arch-substrate.mjs`, between the markers

```html
<!-- arch-substrate:start LABEL -->
<!-- arch-substrate:end -->
```

so **do not hand-edit between those markers** — edit the template in the script
and re-render:

```
node scripts/render-arch-substrate.mjs
```

`--check` reports drift instead of writing, and
`scripts/render-arch-substrate.test.mjs` runs the same comparison in CI, so a
template edit that is never rendered reddens the build. The styling half lives
in `website/arch-substrate.css`, which both pages link.

## "Manage from anywhere" showcase — regenerating the three surfaces

The showcase shows the same Sources view across three surfaces. Each is
produced from the synthetic demo gateway and lands in `media/` (dark) +
`media/light/` (light) — except the CLI, which is inlined HTML.

| Surface | What it is                             | Regenerate with                       |
| ------- | -------------------------------------- | ------------------------------------- |
| iPhone  | `media/status-ios.png` (+ `light/`)    | `scripts/record-screenshots.sh`       |
| Portal  | `media/status-portal.png` (+ `light/`) | `scripts/record-portal-screenshot.sh` |
| CLI     | inline HTML terminal in `index.html`   | `scripts/record-cli-terminal.sh`      |

Each script boots the demo gateway (`scripts/start-demo-gateway.sh`), waits
for indexing, captures/renders, and stops the gateway. None of them touch a
live Omnesis instance.

- **iPhone** — `record-screenshots.sh` drives the OmnesisDemo app on the iOS
  simulator (Sources tab via `DEMO_INITIAL_TAB`) and `XCUIScreen`-captures it
  in light + dark; `screenshots-to-image.sh` scales the result. The landing
  frames it with the carousel's `--frame-bezel` CSS.
- **Portal** — `record-portal-screenshot.sh` → `scripts/capture-portal.mjs`
  drives the portal headlessly with Playwright (Sources page, "+ Add source"
  modal open, theme forced via the `omnesis.theme` localStorage key) and
  screenshots the viewport (no browser chrome). The landing wraps it in the
  `.browser-win` window frame.
- **CLI** — `record-cli-terminal.sh` → `scripts/render-cli-terminal.mjs` runs
  `omnesis status` against the demo gateway and injects the colourised output
  as an inline `.term` between the `<!-- cli-terminal:start/end -->` markers
  in `index.html` (do not hand-edit between those markers).

The iPhone + portal images swap to their `media/light/` variants on the
landing page's theme toggle; the CLI terminal re-themes automatically because
it's HTML using the page's `.term` tokens.

## Demo carousel (top of the page)

The hero carousel videos under `demos/` are produced by
`scripts/record-demos.sh` + `scripts/demos-to-video.sh`. Record each combination
of `--phone` / `--ipad` and `--dark` / `--light`; each produces MP4s plus PNG
and WebP posters in the matching `demos/` subtree. The nine carousel scenarios
set `speed: 3` in their replay metadata, scaling event and typing delays before
capture. The demo auto-pilot uses matching shorter reading pauses. Encoding
preserves the complete capture and adds a brief final-frame hold; it does not
change playback speed or trim away the opening question.

## Apple Watch clips

`scripts/record-watch-demos.sh` + `scripts/watch-demos-to-video.sh` record the
wrist flow the same way, against the `wrist` universe. Two simulators are
involved because the watch app holds no gateway pairing of its own: it relays
the question to a paired iPhone over WatchConnectivity, and the phone answers
through the replay agent. What is on screen — the activity labels, the
per-source icons, the counters, the spoken read-along — is all live.

Siri cannot be invoked in a simulator, so the recorder injects the question
through `DEMO_WATCH_ASK` exactly where `AskOmnesisIntent` would hand it over.

Output is 416×496, the watch panel's true resolution, so the page renders it at
roughly half that in CSS. watchOS has no light appearance, so unlike the phone
and iPad clips there is no light variant and no theme swap.

`scripts/watch-demo-preview.sh` assembles the clips into a standalone review
page (a watch bezel, one card per clip) and serves it on the local network —
for judging the clips before they are wired into a page.

## Share to Omnesis demo

The silent clip below Sources uses iPhone simulator views and a staged player,
share menu and taps. The source is [NASA’s restored Apollo 11 moonwalk](https://www.youtube.com/watch?v=S9HdPi9Ikhk).
The gateway retrieved English automatic captions with yt-dlp. The clip shows
an excerpt from 02:30 to 04:30, with timestamp links shortened for readability.
The note is fictional. The opening image is the [LRO Moon mosaic](https://science.nasa.gov/resource/moon-mosaic/)
from NASA’s Scientific Visualization Studio. The site serves the MP4 and poster
locally, without embedding a third-party player.
