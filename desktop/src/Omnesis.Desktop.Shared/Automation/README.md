# Automation build

`dotnet build -p:OmnesisAutomation=true` builds an application that describes what it shows, so the
journey suite knows where to point. It never accepts input: the pointer and the keyboard come from
outside, through the virtual machine. A release build does not contain this folder's code.

The application listens on the Unix domain socket named by `OMNESIS_DESKTOP_AUTOMATION`, or on a
loopback address such as `127.0.0.1:17800`, which an SSH tunnel out of Windows needs. Each line is one JSON object, and each request gets one answer with its `id`:

    {"id":1,"method":"snapshot"}
    {"id":1,"window":{...},"nodes":[...]}

| Method     | Parameters                                        | Answer                                                          |
| ---------- | ------------------------------------------------- | --------------------------------------------------------------- |
| `snapshot` |                                                   | `window` and `nodes`, once no animation is about to move them   |
| `events`   | `after`: skip this many                           | `events`: every event reported so far, `{node,kind,name,value}` |
| `problems` |                                                   | `problems`: every warning and error the toolkit logged          |
| `notices`  |                                                   | `notices`: `{title, body}` of each notification not taken back  |
| `window`   | `state`: `normal`, `maximized`; `width`, `height` | `window`, after the change was asked for                        |

The Windows application answers `notices`. On Linux the desktop itself is asked, so the list stays empty.

A failed request answers `{"id":1,"error":"…"}`.

`window` is `{state, active, width, height, scale, screenWidth, screenHeight}` in logical pixels. Its
`state` is `hidden` while the application runs with its window closed.
Wayland does not tell an application where its window is. A maximized window ends at the bottom right
corner of the screen, so its origin is the screen size minus the window size; the suite maximizes first.
`x` and `y` say where the window is, where the application knows better.

A node is `{id, kind, name, parent, slot, props, bounds, visible, enabled, focused, parts}`.
`props` are the node's current properties, including what the user typed. `bounds` is `{x, y, width,
height}` from the top left corner of the window, absent while the node is not on screen. `visible`
is false for a node that is hidden, scrolled away or on a page behind the one in front.

A sidebar that a narrow window hides has the part `open`: the button that shows it. Each of its
places has the part `entry`, whose `selected` says how the place is drawn, not what `props` ask for.

`parts` are the places inside a node that act on their own and have no node: an alert's answers, the
entries of an open menu, chips, tabs, a table's rows and headings, a composer's buttons. Each is
`{id, title, bounds, enabled, selected}`, and its `id` is the value its event reports where there is
one (`delete`, a tab's id), or the event's name (`send`, `stop`, `remove:mail`, `sort:name`). The part
`menu` is the button that opens a node's menu. A table's row puts its id in front: `row-1:delete`.
A link in a text is `link:` and what it opens (`link:document:race`), a list's `search` is the
button that shows its search field, and a slider's track is `slider`.
