#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""A plain GTK window that holds the focus in CI's otherwise empty Xvfb desktop (PH1-T06).

agent-desktop refuses to launch an app when it cannot read the focused window, because the new window could keep
the focus. A developer's desktop always has one; CI's has none, so the workflow starts this first.
"""

import os

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib  # noqa: E402

# Its own name on the accessibility bus (AT-SPI), not the interpreter's ("python3.x"). Set before GTK starts,
# because importing Gtk initialises it and registers the app on the bus.
GLib.set_prgname("ottie-focus-holder")

from gi.repository import Gtk  # noqa: E402

win = Gtk.Window(title="Ottie focus holder")
win.add(Gtk.Label(label="Holds the focus while the desktop tests run."))
win.connect("destroy", Gtk.main_quit)
GLib.timeout_add_seconds(int(os.environ.get("OTTIE_FIXTURE_TTL_SECONDS", "900")), Gtk.main_quit)
win.show_all()
win.present()
Gtk.main()
