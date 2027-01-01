# Journeys

The same journeys drive the Linux and the Windows application the way their owner does: with a real
pointer and keyboard, on a real desktop, against a real library. They find controls by name through the
application's automation build (`desktop/src/Omnesis.Desktop.Shared/Automation`), which only describes
what is shown and cannot act. A control that is covered, off screen, disabled or dead fails the journey,
and so does any warning the native toolkit logs. On Windows a notification shows over the application's
corner for a few seconds, unless the computer happens to be set to Do Not Disturb. A click there waits
for it to leave, as a person would, and the run prints what was in the way.

    npx tsx packages/desktop-ui/journeys/run.ts --list
    npx tsx packages/desktop-ui/journeys/run.ts --target target.json --output /tmp/journeys [journey…]
    npx tsx packages/desktop-ui/journeys/run.ts --target target.json --output /tmp/journeys --window 520x780

On a Linux computer, `local.sh` plays them with the application built from this checkout, and
`scripts/desktop/linux/session.sh` gives it a display, a session bus, a keyring, and a panel that holds
its tray icon and its notifications (`panel.py`, which needs `python3-gi`):

    (cd desktop && dotnet build src/Omnesis.Desktop.Gtk -p:OmnesisAutomation=true)
    OMNESIS_DEV_MODE=1 scripts/dev-instance.sh start
    eval "$(scripts/dev-instance.sh info | grep '^export')"
    scripts/desktop/linux/session.sh packages/desktop-ui/journeys/local.sh /tmp/journeys [journey…]

The `pictures` journeys need a library of their own, with invented pictures and scripted models. They
are one journey in steps: each starts where the last one left the library, so play all of them, on a
new library each time. The first one turns Image Understanding on in Omnesis Lab, which the others need:

    scripts/picture-gateway.sh start /tmp/pictures
    OMNESIS_PICTURES=/tmp/pictures scripts/desktop/linux/session.sh \
      packages/desktop-ui/journeys/local.sh /tmp/journeys --starts pictures
    scripts/picture-gateway.sh stop /tmp/pictures

`--starts library` plays every journey with that start instead of named ones, and can be repeated. A
journey asked for in either way fails when this computer cannot play it; without a choice it is skipped.

The `account` journeys need more around the application, and `own-network.sh` gives it to them (see
"Roles"). It takes Chromium, `iproute2` and unprivileged user namespaces, and no root:

    scripts/desktop/linux/own-network.sh scripts/desktop/linux/session.sh \
      packages/desktop-ui/journeys/local.sh /tmp/journeys --starts account

On a Windows computer, `local-windows.ts` does the same from its signed-in desktop. Windows has no
network for one program alone, so a journey on a new computer keeps Omnesis's own names on 127.0.0.1 in
the hosts file until it ends. It does so only on a hosted runner, or with `OMNESIS_JOURNEYS_DISPOSABLE=1`
on a computer that is thrown away afterwards:

    node scripts/ci/build-windows-sqlite.mjs
    node scripts/ci/build-windows-usearch.mjs
    cd desktop; dotnet build src/Omnesis.Desktop.WinUI -p:OmnesisAutomation=true; cd ..
    node --import tsx packages/desktop-ui/journeys/local-windows.ts C:\journeys [journey…]

For the `pictures` journeys, start their library from Git's bash in a folder below `%LOCALAPPDATA%`, set
`OMNESIS_PICTURES` to it and read its `env` file before the last command.

The `account` journeys change whom the computer trusts, which program opens links, and need the resolver
of `scripts/ci/production-network.sh`, so `OMNESIS_JOURNEYS_ROLES=1` offers them on a hosted runner only.

Pull requests that touch an application run all of its journeys this way (`linux-desktop.yml`,
`windows-desktop.yml`) and keep the pictures for a week.

Every journey keeps numbered pictures in its folder. Look at them: a journey proves that something
works, not that it looks right. On Linux, `local.sh` writes the running application's output to
`running/application.log` in the output folder and moves it into the journey's folder when the journey
stops, so a journey that never stops still leaves that log, and those of its library, in `running/`.
In CI, `scripts/ci/hang-watch.sh` ends a journey step that outlives its limit after recording every
process's stack beside the pictures.

## Target

A target file says how to reach one application:

    {
      "name": "ubuntu",
      "automation": "/tmp/omnesis-automation.sock",
      "input": { "type": "qmp", "socket": "/path/to/qmp.sock", "width": 1440, "height": 900 },
      "start": { "fresh": ["./start.sh", "fresh"], "library": ["./start.sh", "library"], "gallery": ["./start.sh", "gallery"] },
      "stop": ["./stop.sh"],
      "desk": { "type": "panel", "socket": "/tmp/panel.sock" },
      "shortcut": ["./start.sh", "shortcut"]
    }

- `automation` is a socket's path or `host:port`. Forward it from a virtual machine with `ssh -L`.
- `input` is `qmp` for a QEMU virtual machine, `x` for the X display in `DISPLAY` (needs `xdotool`
  and ImageMagick), or `windows` for the Windows desktop the runner itself runs in.
- `start` commands leave the application running and return. `fresh` is a computer that never ran
  Omnesis; `library` has an open library with invented records; `pictures` has the open library of
  `scripts/picture-gateway.sh`, whose folder `OMNESIS_PICTURES` also tells the runner; `gallery` runs
  `packages/desktop-ui/scripts/gallery.ts` as the interface's process; `account` is a new computer
  whose owner has an account and other computers. A start that is missing skips its journeys. Never use a
  library someone relies on. Journeys in which an
  assistant asks for access also reach it themselves, so the runner needs its `OMNESIS_GATEWAY_URL` and
  `NODE_EXTRA_CA_CERTS`.
- `elsewhere` is the module that plays everything around the computer of an `account` journey.
- `desk` is what the desktop shows around the window, for the journeys marked `outside`: `panel` for the
  one of `session.sh`, `windows` for the taskbar of the Windows desktop the runner itself runs in.
- `shortcut` runs an entry of the application's launcher, whose name it gets as its last argument.
- `stop` ends the application. It gets the journey's folder as its last argument, for logs.

## Roles

A computer can keep its owner's library, collect for the library of another one, or only use it. The
journeys of `journeys/roles.ts` set the application up in each of these roles and move it between them:

| Journey             | What it proves                                                                         |
| ------------------- | -------------------------------------------------------------------------------------- |
| `role-alone`        | A new account with a passkey, a library with its certificate, a folder and its note    |
| `role-keep`         | Another computer asks twice, the codes match, and it is in Devices once approved       |
| `role-collect`      | Joining, collecting a folder, changing a privacy policy, then stopping, the note stays |
| `role-use`          | Joining to search, ask and change a privacy policy, no more than that, then collecting |
| `role-leave`        | Erasing Omnesis here leaves the library on the other computer as it was                |
| `folder-denied`     | A folder it may not read is refused by name; losing access later is said, and repaired |
| `library-away`      | The other computer's library stops and comes back; the page and the draft stay         |
| `answers-fail`      | An AI service that refuses its key or breaks off is named, and asking again works      |
| `removed-elsewhere` | A computer removed on another device says so, reconnects, or takes another library     |
| `passkey-change`    | The account opens in the browser; a phone gets its code only after the passkey         |

Such a journey gets an `Elsewhere` (`elsewhere.ts`) next to its stage: the owner's browser and their
other computers. `scripts/desktop/roles-world.mts` provides it with the real relay, a certificate
authority, a browser with a virtual passkey, a real library with a scripted assistant, and a second
computer that runs the applications' own runtime. The application runs its ordinary interface, bridge,
gateway and collector. `scripts/desktop/roles-interface.mts` starts them, and only tells them which relay
and which certificate authority to use, and that no search model is to be downloaded.

On Linux, `scripts/desktop/linux/own-network.sh` puts all of it on a network with only this computer in it,
with its own names and trusted authorities. On Windows and macOS, `scripts/desktop/roles-computer.mts` changes the
runner itself. A question for one of Omnesis's own services fails the journey, or the job on Windows.
`role-keep` is not played on Windows: its second computer is `DesktopRuntimeFixture`, which stands in for
the credential commands of macOS and Linux with shell programs.

The Mac application is not one of these: its own XCUITests in `desktop/src/Omnesis.Desktop.MacOS/Journeys` use
`roles-world.mts` directly.

Each journey starts over with a new account and new computers. Its folder also keeps the logs of the
library and the collector.

## Scenes

The interface's unit tests come to windows that no journey reaches quickly: a sign-in that was refused,
a certificate nobody asked for, a disk that is full. `scenes/` records every window those tests draw and
has the real application draw it again:

    export OMNESIS_SCENES=/tmp/scenes
    npx vitest run --config packages/desktop-ui/scenes/vitest.config.ts
    scripts/desktop/linux/session.sh packages/desktop-ui/journeys/local.sh /tmp/journeys --starts scenes

The journey keeps one picture for each window and fails when the page did not come to the front or the
toolkit complained. `OMNESIS_SCENES_PART=2/4` draws the second quarter. A new state of a page needs
nothing here: its test is enough.

## Every area has a journey

`surfaces/journeys/` maps what each application offers. `areas.test.ts` fails when an area of the Linux or
Windows application is in no journey's `areas` and not in `unplayed.ts`, which says for each area nothing
plays what stands in the way. A reason for an area that is played fails too. It also reads the two
workflows, so that a journey no job asks for fails. Name an area only for a journey that checks its
outcome, in the library or on the page.

## The gallery

`gallery-events` draws every page of the gallery and causes every event of every kind of node with the
pointer and the keyboard. A new event fails it until the journey causes it.

## Adding one

Add it to the file of its area in `journeys/`, name the journeys of `surfaces/journeys/` it
proves, and wait for what the owner would see, never for time to pass. The runner has no branch for a
platform: a difference between the two belongs in the shared interface or in the applications.
