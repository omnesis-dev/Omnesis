# Mac app design contract

Omnesis for Mac is an operating interface for non-technical people. A person opens it, sees at once
whether everything is working, and does the one thing that needs them. It follows macOS conventions
for windows, sidebars, toolbars, menus and keyboard, and carries the brand through restraint: neutral
adaptive surfaces, one blue accent, real source icons and careful type.

## Window and navigation

- **One window.** The app has one `Window` scene. There is no separate Settings window, and no
  sheet that reads as a second window. ⌘, opens the Settings page in the main window.
- **Sidebar:** Ask, Search, Sources, People, Tell Omnesis, Devices, Assistants, Audit and Setup, then
  Settings at the bottom. Assistants carries a badge while an answer or a connection waits for the
  person, and the app posts a notification when a new one arrives. The sidebar footer shows the
  library's state as a coloured dot and two or three words.
- **Detail pages push inside the content area.** Opening a source, a document, adding a source,
  repairing access or reviewing a backup pushes a page onto the content area's navigation stack
  (`desktopPage(isPresented:)` / `desktopPage(item:)`), with a back button in the toolbar. Use these
  in place of `.sheet`.
- **Confirmations** for destructive or irreversible actions use a native alert
  (`.confirmationDialog` or `.alert`), naming the action on the button.

## Page anatomy

Every page uses `DesktopPage`:

1. A title (`Typography.pageTitle`) naming the place, plus an optional one-line subtitle.
2. One trailing primary action, if the page has one.
3. A status line or hero status card when the page has health to report, before anything else.
4. Content in the reading width (`Layout.generalWidth` for lists and grids, `Layout.formWidth` for
   forms).

## Status

- State is shown with `DesktopStatusBadge` (icon and colour together, never colour alone):
  ready (green check), working (blue spinner or arrows), needs you (amber exclamation),
  failed (red), paused (grey pause), off (grey dash).
- A problem that blocks a person is a `DesktopStatusCard`: an icon, a one-line title saying what is
  wrong in plain words, at most one sentence of explanation, and one primary action that fixes it.
  Diagnostics never appear in the card.

## Source and provider identity

Sources and model providers always show their real icon (`DesktopSourceIcon`, from the descriptor's
`icon.imageDataUri` or `url`, falling back to its SF Symbol and colour), at 20pt in rows, 28pt in
tiles and 40pt in page headers.

## Lists and grids

- Collections people choose from (add a source, choose a model provider) are a searchable grid of
  icon tiles: icon, name, and a check or state when already set up.
- Collections people monitor (devices, assistants) are rows: icon, name, one quiet detail line, a
  status badge, and a trailing actions menu (`ellipsis.circle`). Selecting a row opens its detail
  page.
- Sources is a table with the browser's columns (source, state, items, searchable, last collected,
  newest item, collected by) in a stable order, with the same actions menu on each row and on a
  right click. Narrow windows drop the least needed columns first.

## Copy

- Plain words a non-technical person already knows. Say "this Mac", "your library", "AI model",
  "connected", "needs your permission". Never "gateway", "collector", "local store", device IDs,
  role names, HTTP codes, file paths or command output.
- Buttons name the action in title case ("Add a Source", "Give Access", "Sign In with ChatGPT");
  titles, headings, choices and a button that asks a question stay in sentence case. One primary
  button per page section.
- An error says what happened and what to do, in one sentence. The raw error goes to the log.

## Behaviour

- **Nothing to refresh.** Pages keep themselves current: subscribe to events where the gateway
  offers them, otherwise poll at a sensible interval while visible and re-check when the app
  becomes active. No "Refresh", "Check again" or "Check connection" buttons. A retry button is
  allowed only for an action the person started that failed, and only if it does not retry itself.
- **No collapsible sections.** No `DisclosureGroup`, "Advanced ›" or "Show more" toggles. Detail
  that most people never need moves to its own page, reached by a clearly named row.
- Loading uses a quiet placeholder in the shape of the content, not a centred spinner on a blank page.

## Theme

`DesktopTheme` owns both palettes (adaptive neutral surfaces, restrained blue accent, semantic
success/warning/danger). `DesktopDesignTokens` owns type, spacing, radius and control sizes. Add to
these roles rather than introducing local literals. Cards use `omnesisCard()`; never nest cards.

## Verification

Render every affected state in light and dark with the render tests, look at each image, and fix
what it shows before handoff: populated, empty, loading, error and offline. Compare each page with
its web portal counterpart; the Mac page must be at least as clear.
