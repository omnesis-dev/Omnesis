# Keeping the desktop applications the same

Omnesis has a macOS application (SwiftUI, `macos-experimental/`) and applications for Linux (GTK) and
Windows (WinUI). The Linux and Windows applications draw the same screens, written once in
`packages/desktop-ui`; the macOS application has its own. A change to one is a change to all three:
whoever makes it finishes it everywhere, in the same pull request.

`npm run desktop:parity` checks this, and every pull request runs it. It fails when:

- **One side changed alone.** `areas.json` maps the files that do the same job. A pull request that
  changes one side of an area changes the other side too, or says in a note why it does not. The two
  native renderers, `desktop/src/Omnesis.Desktop.Gtk` and `.WinUI`, are such a pair as well. Comments,
  blank lines and tests do not count.
- **A macOS control is missing.** Every `accessibilityIdentifier` in the macOS application is also the
  `name` of a node in `packages/desktop-ui`. `controls.json` lists the few that have another name, or
  none, with the reason.
- **The colours differ.** `desktop/palette.json` holds the palette of the Linux and Windows
  applications. Every colour in `DesktopTheme.swift` is in it with the same light and dark value.
  `npm run desktop:protocol` then writes it for both native applications.
- **A macOS file is in no area.** A new file is added to its area, or to `macosOnly` with the reason.

A new node kind or property needs no rule here: the generated C# interfaces do not compile until both
native applications draw it.

## Notes

When the other side is right as it is, or cannot be finished now, add `notes/<short-name>.json`:

```json
{
  "area": "sources",
  "changed": "macos",
  "status": "settled",
  "reason": "The button overlapped the scroll bar in SwiftUI only; the shared page has no such layout."
}
```

`changed` is the side that changed: `macos` or `shared`, or `gtk` or `winui` for the area `renderers`.
`settled` means that the other side needs nothing. `pending` means that it still does: the reason says
exactly what is missing, and every run of the check repeats it until the work is done and the note is
deleted. A note only covers changes in the pull request that adds or edits it, so delete a settled one
that has already been merged.

Before writing a note, open the matching page on the other side and look. "It is only for macOS" is a
reason when the file is about something Linux and Windows do not have, not when it was edited there first.
