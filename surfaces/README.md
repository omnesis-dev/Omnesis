# One change, every application

Omnesis has five interfaces, each native to where it runs: the web portal, the iPhone app, the Android
app, the Mac app, and the Linux and Windows apps, which draw the same pages with their own controls. No
code is shared between them, so nothing but this folder remembers that a change to one is a change to
the others.

A **journey** is something a person comes to do: add a source, approve a request, merge two people.
`journeys/` holds one file for each group of journeys, and says for each journey which files do it in
each application, and where it belongs. `npm run surfaces -- list` prints the whole map.

## Changing a journey

1. `npm run surfaces -- show <file you are changing>` names the journey, and its files in the other
   applications.
2. Make the change in all of them, in the same pull request, each in its own idiom. The words, the steps and
   what the person can decide stay the same; layout and controls are the platform's.
3. `npm run surfaces` compares your branch with `origin/main`. It runs on every pull request and fails
   when a journey changed in one application and not in another it belongs in. Comments, blank lines, styles
   and tests do not count.

Sometimes the others need nothing: a layout bug, or a repair of something only one of them had wrong.
Open the matching page first and look. Then record what you found:

    npm run surfaces -- answer sources/add --not-needed phones "The phones already offer Try again after a refused sign-in."

And sometimes the work cannot be finished now. Say exactly what is missing:

    npm run surfaces -- answer sources/add --owed macos,linux-windows "Offer Try again after a refused sign-in."

Several journeys go together separated by commas, and an answer for a journey covers those inside it.
`all` stands for every journey, for a mechanical change across the code. `phones` and `desktop` stand for both of
theirs. An answer is a file in `answers/`, committed with the change, and covers that pull request only. The
next answer anyone writes removes those that are already on `main`.

What is owed stays, and every run repeats it. Whoever does the work deletes its file in the same pull request,
which also tells the check that the other applications had the change before.

## A new journey

A file with no place in the map fails the check. If it is part of a journey that exists, add it there.
If it is something new for a person to do, decide where it belongs **before building it**:

1. **It goes where its parent goes.** A new page inside Debug is in the portal only, because Debug is. A
   journey says only what differs from the one around it.
2. **Otherwise it goes everywhere.** The portal, both phones and the desktop applications.
3. **Except when what it is about is somewhere else:**
   - Looking inside a gateway (raw data, SQL, metrics, jobs, configuration as JSON) is for the portal. It needs a
     large screen and an owner who knows what a gateway is.
   - What a phone is, has or collects (its permissions, its sensors, its watch, its home screen) is for the phones.
   - What a computer does for the library (running it, backing it up, restoring it, updating it, removing it) is
     for the desktop applications.
   - Experimental features are for the portal and the phones. They reach the desktop applications once they are no
     longer experimental.
4. **The two phones are the same, and the desktop applications are the same.** Only something the system
   itself lacks makes a difference between them, and the reason names it.
5. **The desktop applications may be `simpler`.** They are for people who are not technical. The application may
   run the library on this computer, only collect for a library elsewhere, or only show one, so a page must make
   sense in all three. Leave out internal words, addresses and choices that have a good default, and leave the
   rest to the portal, which they can open.

If these rules do not settle it, or you would leave an application out for any other reason, **ask the maintainer
you work for**, with your recommendation and what each choice costs. Until there is an answer, write `ask: <the
question>` as the place: the check stays red so that it cannot be forgotten. Changing `yes` to `no` for a
journey that exists is the maintainer's decision too.

## The files

`journeys/<name>.json` is one journey, with others inside it under `journeys`:

```json
{
  "title": "Privacy policies",
  "where": {
    "all": "yes",
    "desktop": "simpler: One page with the rules in plain words.",
    "android": "no: Why Android cannot have it."
  },
  "files": {
    "portal": ["views/policies.js", "views/policies/"],
    "ios": ["Omnesis/UI/PrivacyPolicy*.swift"]
  }
}
```

- `where` gives each application `yes`, `simpler`, `no` or `ask`. All but `yes` say why. The narrower name
  wins: one application over `phones` or `desktop`, and those over `all`. What is not given comes from the journey
  around it.
- `files` are relative to the application's folder in `surfaces.json`, or to the repository when they start with
  `/`. `*` matches within a folder and a trailing `/` everything below. The most precise pattern decides, so a
  journey can take single files out of a folder that belongs to a wider one.
- `aloneOnly` marks text kept apart from its pages: it counts only when nothing else of that application changed.
- `plumbing.json` lists interface files that are part of no journey, with the reason: drawing, requests, keys. A
  file with words or steps a person meets does not belong there.

`desktop/parity/` compares the Mac app with the Linux and Windows apps more closely, down to each control and
colour. `scripts/check-parity.mjs` compares constants that several applications declare.
