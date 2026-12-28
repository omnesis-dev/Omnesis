# The controls and colours of the desktop applications

`surfaces/` says which journeys the Mac app (SwiftUI, `desktop/src/Omnesis.Desktop.MacOS/`) shares with the Linux and Windows
apps, whose pages are written once in `packages/desktop-ui`, and checks that a change to one side reaches the
other. `npm run desktop:parity` looks closer, and every pull request runs it. It fails when:

- **A macOS control is missing.** Every `accessibilityIdentifier` in a journey that both sides have is also the
  `name` of a node in `packages/desktop-ui`. `controls.json` lists the few that have another name, or none, with
  the reason.
- **The colours differ.** `desktop/palette.json` holds the palette of the Linux and Windows applications. Every
  colour in `DesktopTheme.swift` is in it with the same light and dark value. `npm run desktop:protocol` then
  writes it for both native applications.

A new node kind or property needs no rule here: the generated C# interfaces do not compile until both
native applications draw it.
