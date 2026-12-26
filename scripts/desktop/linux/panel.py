#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

"""The panel of the desktop session that session.sh makes: it takes tray icons and notifications as a
desktop's own panel does, draws neither, and lets the journeys use them.

    panel.py <socket>

Each line that arrives on the socket is one request as JSON, answered by one line:
    {"do": "icons"}                         every tray icon with its tooltip, status and menu
    {"do": "activate", "icon": id}          a click on an icon
    {"do": "choose", "icon": id, "title"}   a click on an entry of its menu
    {"do": "notifications"}                 every notification that is still there
    {"do": "open", "notification": number}  a click on a notification
"""

import json
import os
import socketserver
import sys
import threading

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib  # noqa: E402

WATCHER = "org.kde.StatusNotifierWatcher"
ITEM = "org.kde.StatusNotifierItem"
MENU = "com.canonical.dbusmenu"
PROPERTIES = "org.freedesktop.DBus.Properties"
NOTIFICATIONS = "org.freedesktop.Notifications"
ANSWER_MS = 5000
CLICKED = 2
CLOSED_BY_SENDER = 3

WATCHER_XML = f"""
<node><interface name="{WATCHER}">
  <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
  <method name="RegisterStatusNotifierHost"><arg type="s" direction="in"/></method>
  <property name="RegisteredStatusNotifierItems" type="as" access="read"/>
  <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
  <property name="ProtocolVersion" type="i" access="read"/>
  <signal name="StatusNotifierHostRegistered"/>
</interface></node>"""

NOTIFICATIONS_XML = f"""
<node><interface name="{NOTIFICATIONS}">
  <method name="Notify">
    <arg type="s" direction="in"/><arg type="u" direction="in"/><arg type="s" direction="in"/>
    <arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="as" direction="in"/>
    <arg type="a{{sv}}" direction="in"/><arg type="i" direction="in"/><arg type="u" direction="out"/>
  </method>
  <method name="CloseNotification"><arg type="u" direction="in"/></method>
  <method name="GetCapabilities"><arg type="as" direction="out"/></method>
  <method name="GetServerInformation">
    <arg type="s" direction="out"/><arg type="s" direction="out"/>
    <arg type="s" direction="out"/><arg type="s" direction="out"/>
  </method>
  <signal name="NotificationClosed"><arg type="u"/><arg type="u"/></signal>
  <signal name="ActionInvoked"><arg type="u"/><arg type="s"/></signal>
</interface></node>"""


class Panel:
    def __init__(self, bus):
        self.bus = bus
        self.items = []
        self.notifications = {}
        self.last = 0
        for path, xml, call, read in (
            ("/StatusNotifierWatcher", WATCHER_XML, self.watcher, self.watched),
            ("/org/freedesktop/Notifications", NOTIFICATIONS_XML, self.notifier, None),
        ):
            interface = Gio.DBusNodeInfo.new_for_xml(xml).interfaces[0]
            bus.register_object(path, interface, call, read, None)
        for name in (WATCHER, NOTIFICATIONS):
            answer = self.call(
                "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus",
                "RequestName", GLib.Variant("(su)", (name, 4)),
            )
            if answer != (1,):
                raise SystemExit(f"{name} is taken: this session has a panel of its own.")
        # An icon goes away with the program that showed it.
        bus.signal_subscribe(
            "org.freedesktop.DBus", "org.freedesktop.DBus", "NameOwnerChanged",
            "/org/freedesktop/DBus", None, Gio.DBusSignalFlags.NONE, self.left,
        )

    def call(self, name, path, interface, method, parameters=None):
        return self.bus.call_sync(
            name, path, interface, method, parameters, None, Gio.DBusCallFlags.NONE, ANSWER_MS, None
        ).unpack()

    def left(self, _bus, _sender, _path, _interface, _signal, parameters):
        name, _before, now = parameters.unpack()
        if not now:
            self.items = [item for item in self.items if item != name]
            self.notifications = {
                number: shown
                for number, shown in self.notifications.items()
                if shown["sender"] != name
            }

    def watcher(self, _bus, sender, _path, _interface, method, parameters, invocation):
        if method == "RegisterStatusNotifierItem":
            (service,) = parameters.unpack()
            # Some programs name the object instead of themselves.
            owner = sender if service.startswith("/") else service
            if owner not in self.items:
                self.items.append(owner)
        invocation.return_value(None)

    def watched(self, _bus, _sender, _path, _interface, name):
        return {
            "RegisteredStatusNotifierItems": GLib.Variant("as", self.items),
            "IsStatusNotifierHostRegistered": GLib.Variant("b", True),
            "ProtocolVersion": GLib.Variant("i", 0),
        }[name]

    def notifier(self, _bus, sender, _path, _interface, method, parameters, invocation):
        if method == "Notify":
            _app, replaced, _icon, title, body, actions, _hints, _expires = parameters.unpack()
            self.last += 1
            number = replaced or self.last
            self.notifications[number] = {
                "sender": sender, "title": title, "body": body, "actions": actions[::2],
            }
            invocation.return_value(GLib.Variant("(u)", (number,)))
        elif method == "CloseNotification":
            invocation.return_value(None)
            self.close(parameters.unpack()[0], CLOSED_BY_SENDER)
        elif method == "GetCapabilities":
            invocation.return_value(GLib.Variant("(as)", (["actions", "body", "persistence"],)))
        else:
            invocation.return_value(GLib.Variant("(ssss)", ("panel", "Omnesis", "1", "1.2")))

    def close(self, number, reason):
        if self.notifications.pop(number, None) is None:
            return
        self.tell("NotificationClosed", GLib.Variant("(uu)", (number, reason)))

    def tell(self, signal, parameters):
        self.bus.emit_signal(
            None, "/org/freedesktop/Notifications", NOTIFICATIONS, signal, parameters
        )

    def icon(self, owner):
        (facts,) = self.call(
            owner, "/StatusNotifierItem", PROPERTIES, "GetAll", GLib.Variant("(s)", (ITEM,))
        )
        return {
            "icon": owner,
            "id": facts["Id"],
            "status": facts["Status"],
            "tooltip": facts["ToolTip"][2],
            "menu": [
                {"title": entry["title"], "enabled": entry["enabled"]}
                for entry in self.menu(owner, facts["Menu"])
            ],
            "path": facts["Menu"],
        }

    def menu(self, owner, path):
        self.call(owner, path, MENU, "AboutToShow", GLib.Variant("(i)", (0,)))
        _revision, (_root, _properties, children) = self.call(
            owner, path, MENU, "GetLayout", GLib.Variant("(iias)", (0, -1, []))
        )
        return [
            {
                "number": number,
                # An underscore marks the letter that chooses the entry, and two are an underscore.
                "title": properties["label"].replace("__", "\0").replace("_", "").replace("\0", "_"),
                "enabled": properties.get("enabled", True),
            }
            for number, properties, _children in children
            if properties.get("type") != "separator"
        ]

    def answer(self, request):
        what = request["do"]
        if what == "icons":
            return [self.icon(owner) for owner in self.items]
        if what == "activate":
            self.call(
                request["icon"], "/StatusNotifierItem", ITEM, "Activate",
                GLib.Variant("(ii)", (0, 0)),
            )
            return None
        if what == "choose":
            owner, title = request["icon"], request["title"]
            path = self.icon(owner)["path"]
            for entry in self.menu(owner, path):
                if entry["title"] == title and entry["enabled"]:
                    self.call(
                        owner, path, MENU, "Event",
                        GLib.Variant("(isvu)", (entry["number"], "clicked", GLib.Variant("i", 0), 0)),
                    )
                    return None
            raise ValueError(f'The menu offers no "{title}".')
        if what == "notifications":
            return [
                {"notification": number, "title": shown["title"], "body": shown["body"]}
                for number, shown in self.notifications.items()
            ]
        if what == "open":
            number = request["notification"]
            if "default" not in self.notifications[number]["actions"]:
                raise ValueError("A click on this notification does nothing.")
            self.tell("ActionInvoked", GLib.Variant("(us)", (number, "default")))
            self.close(number, CLICKED)
            return None
        raise ValueError(f"Unknown request {what!r}.")


def serve(panel, place):
    """Answers on threads of their own, which leave the bus to the main loop."""

    class Requests(socketserver.StreamRequestHandler):
        def handle(self):
            for line in self.rfile:
                done = threading.Event()
                answer = {}

                def work(request=line, answer=answer, done=done):
                    try:
                        answer["value"] = panel.answer(json.loads(request))
                    except Exception as error:  # The journey says what went wrong.
                        answer["error"] = str(error)
                    done.set()

                GLib.idle_add(work)
                done.wait()
                self.wfile.write(json.dumps(answer).encode() + b"\n")

    class Server(socketserver.ThreadingUnixStreamServer):
        daemon_threads = True

    server = Server(place, Requests)
    threading.Thread(target=server.serve_forever, daemon=True).start()


if __name__ == "__main__":
    # Whoever waits for the socket finds the panel already on the bus.
    session = Panel(Gio.bus_get_sync(Gio.BusType.SESSION, None))
    staging = sys.argv[1] + ".new"
    serve(session, staging)
    os.rename(staging, sys.argv[1])
    GLib.MainLoop().run()
