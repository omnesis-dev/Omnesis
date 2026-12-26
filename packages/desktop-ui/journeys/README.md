# Journeys

The same journeys drive the Linux and the Windows application the way their owner does: with a real
pointer and keyboard, on a real desktop, against a real library. They find controls by name through the
application's automation build (`desktop/src/Omnesis.Desktop.Shared/Automation`), which only describes
what is shown and cannot act. A control that is covered, off screen, disabled or dead fails the journey,
and so does any warning the native toolkit logs.

    npx tsx packages/desktop-ui/journeys/run.ts --list
    npx tsx packages/desktop-ui/journeys/run.ts --target target.json --output /tmp/journeys [journey…]
    npx tsx packages/desktop-ui/journeys/run.ts --target target.json --output /tmp/journeys --window 520x780

On a Linux computer, `local.sh` plays them with the application built from this checkout, and
`scripts/desktop/linux/session.sh` gives it a display, a session bus and a keyring of its own:

    (cd desktop && dotnet build src/Omnesis.Desktop.Gtk -p:OmnesisAutomation=true)
    scripts/dev-instance.sh start
    eval "$(scripts/dev-instance.sh info | grep '^export')"
    scripts/desktop/linux/session.sh packages/desktop-ui/journeys/local.sh /tmp/journeys [journey…]

The `pictures` journeys need a library of their own, with invented pictures and scripted models. They
are one journey in steps: each starts where the last one left the library, so play all of them, on a
new library each time:

    scripts/picture-gateway.sh start /tmp/pictures
    OMNESIS_PICTURES=/tmp/pictures scripts/desktop/linux/session.sh \
      packages/desktop-ui/journeys/local.sh /tmp/journeys $(npx tsx packages/desktop-ui/journeys/run.ts --list | awk '/\[pictures\]/ { print $1 }')
    scripts/picture-gateway.sh stop /tmp/pictures

On a Windows computer, `local-windows.ts` does the same from its signed-in desktop. Windows has no
network for one program alone, so a journey on a new computer keeps Omnesis's own names on 127.0.0.1 in
the hosts file until it ends. It does so only on a hosted runner, or with `OMNESIS_JOURNEYS_DISPOSABLE=1`
on a computer that is thrown away afterwards:

    node scripts/ci/build-windows-sqlite.mjs
    node scripts/ci/build-windows-usearch.mjs
    cd desktop; dotnet build src/Omnesis.Desktop.WinUI -p:OmnesisAutomation=true; cd ..
    node --import tsx packages/desktop-ui/journeys/local-windows.ts C:\journeys [journey…]

Pull requests that touch an application run all of its journeys this way (`linux-desktop.yml`,
`windows-desktop.yml`) and keep the pictures for a week.

Every journey keeps numbered pictures in its folder. Look at them: a journey proves that something
works, not that it looks right.

## Target

A target file says how to reach one application:

    {
      "name": "ubuntu",
      "automation": "/tmp/omnesis-automation.sock",
      "input": { "type": "qmp", "socket": "/path/to/qmp.sock", "width": 1440, "height": 900 },
      "start": { "fresh": ["./start.sh", "fresh"], "library": ["./start.sh", "library"], "gallery": ["./start.sh", "gallery"] },
      "stop": ["./stop.sh"]
    }

- `automation` is a socket's path or `host:port`. Forward it from a virtual machine with `ssh -L`.
- `input` is `qmp` for a QEMU virtual machine, `x` for the X display in `DISPLAY` (needs `xdotool`
  and ImageMagick), or `windows` for the Windows desktop the runner itself runs in.
- `start` commands leave the application running and return. `fresh` is a computer that never ran
  Omnesis; `library` has an open library with invented records; `pictures` has the open library of
  `scripts/picture-gateway.sh`, whose folder `OMNESIS_PICTURES` also tells the runner; `gallery` runs
  `packages/desktop-ui/scripts/gallery.ts` as the interface's process. A start that is missing skips its
  journeys. Never use a library someone relies on. Journeys in which an
  assistant asks for access also reach it themselves, so the runner needs its `OMNESIS_GATEWAY_URL` and
  `NODE_EXTRA_CA_CERTS`.
- `stop` ends the application. It gets the journey's folder as its last argument, for logs.

## Scenes

The interface's unit tests come to windows that no journey reaches quickly: a sign-in that was refused,
a certificate nobody asked for, a disk that is full. `scenes/` records every window those tests draw and
has the real application draw it again:

    export OMNESIS_SCENES=/tmp/scenes
    npx vitest run --config packages/desktop-ui/scenes/vitest.config.ts
    scripts/desktop/linux/session.sh packages/desktop-ui/journeys/local.sh /tmp/journeys scenes

The journey keeps one picture for each window and fails when the page did not come to the front or the
toolkit complained. `OMNESIS_SCENES_PART=2/4` draws the second quarter. A new state of a page needs
nothing here: its test is enough.

## The gallery

`gallery-events` draws every page of the gallery and causes every event of every kind of node with the
pointer and the keyboard. A new event fails it until the journey causes it.

## Adding one

Add it to the file of its area in `journeys/`, name the journeys of `surfaces/journeys/` it
proves, and wait for what the owner would see, never for time to pass. The runner has no branch for a
platform: a difference between the two belongs in the shared interface or in the applications.
