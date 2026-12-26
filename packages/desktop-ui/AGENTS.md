# Desktop interface

`@omnesis/desktop-ui` is the interface of the Linux and Windows applications: every page, its wording,
its state and its use of the gateway. It runs in the Node runtime each application bundles
(`omnesis desktop ui`) and describes pages as a tree of **meanings**, not of controls. The two
applications under `desktop/` turn that tree into libadwaita and WinUI controls, so a page written
here once is native on both. The macOS application is SwiftUI; `surfaces/`
says which of its files, and of the portal's and the phones', do the same journey as a page here.

    src/protocol/   the vocabulary: node kinds, shapes, events, host calls. Edit, then `npm run desktop:protocol`
    src/runtime/    tree diffing, events, assets, `Model`
    src/app/        session (setup and lifecycle), navigation, words, formats
    src/library/    the open library: HTTP client and data shared by several pages
    src/screens/    one folder for each area; a screen is a `Screen` with a `render()`
    src/gallery/    every kind with everything it can carry; run `scripts/gallery.ts`
    src/testing/    `openTestApp()`: drives the real application without a window

`journeys/` drives both applications with a real pointer and keyboard; see its README.

`scripts/preview.ts` runs the real pages over a running library: `npx tsx
packages/desktop-ui/scripts/preview.ts sources` prints a page as an outline, and with no argument it
speaks the protocol to an application. Use an instance from `scripts/dev-instance.sh`.

## Writing a page

- A page is a class extending `Screen`. It owns its state, calls `this.changed()` after changing it,
  and draws from it in `render()`. `render()` is pure and cheap: no requests, no timers, no dates
  read from the clock beyond formatting.
- Register background work with `this.own(...)`, `this.every(...)` or `this.adopt(child)`, so it ends
  with the page. Requests take `this.app.library.api`; ignore `isAbort` errors, and check
  `this.disposed` after an `await` before touching the state.
- Validate every answer from the gateway with a small zod schema beside the code that reads it.
  Ask only for the fields the page uses, and use `looseObject` so newer gateways keep working.
- Pages keep themselves current. There is no Refresh button.
- Data that two areas need belongs in a model under `src/library/`, reached through `Library`.
- Each area under `src/screens/` exports its first pages from `index.ts`. A page of another area is
  opened through `src/screens/links.ts`, never by importing that area.
- Give every control a person acts on a stable `name` (`sources-add`, `person-merge`). Tests, the
  journeys under `journeys/` and assistive technology use it. A name is unique in the window.
- Give repeated siblings a `key` or a `name`.
- Use `app.words` for the computer and its parts, never "Mac", "PC" or a system's own terms in a page.
- Use `app.formats` for dates, numbers and sizes.
- No source-specific code: names, icons and links come from the source registry the gateway serves.

## How a page must feel

- A clicked control changes at once. Only the part that waits shows that it is waiting: `busy` on the
  control, or a `skeleton` where content will be. Never replace a page the owner is reading.
- A failure is a `statusCard`: its title says in plain words what the owner can do. Details stay
  behind `expanded`.
- One suggested button on a page. Destructive actions go through `nav.confirm` with `destructive`.
- Say things once. No text that repeats a title, no status that says all is well, no second entry
  point to the same page, no internal words (gateway, collector, token, identifiers).
- Match the portal's structure and wording for assistants, access levels, policies, audit, models,
  sources and citations; match the macOS application for everything about this computer.

## Extending the vocabulary

Prefer composing existing kinds. When a page needs a new meaning, add it to `protocol/nodes.ts`, show
it in the gallery (a test fails until every property, event and slot appears there), run
`npm run desktop:protocol`, and implement it in both applications: neither compiles until you do.
Never add a property that names a look ("blue", "14px"); say what it means.
