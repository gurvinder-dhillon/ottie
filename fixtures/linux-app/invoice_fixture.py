#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Ottie Linux desktop fixture (PH1-T06): a GTK 3 window with the same controls as the macOS fixture.

Every control sets an AT-SPI accessible id and an accessible name, so `id=` and `role=...[name=...]` locators reach it.
The secret field never shows its value. The app quits by itself after OTTIE_FIXTURE_TTL_SECONDS (default 300).
"""

import os
import sys

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib  # noqa: E402

# Its own application name on the accessibility bus (AT-SPI). Set before GTK starts, because importing Gtk
# initialises it and registers the app on the bus. agent-desktop still names the launched app after the interpreter.
GLib.set_prgname("ottie-linux-fixture")

from gi.repository import Gtk  # noqa: E402


def label_for(widget, accessible_id, name):
    acc = widget.get_accessible()
    if hasattr(acc, "set_accessible_id"):  # ATK 2.34 and later
        acc.set_accessible_id(accessible_id)
    acc.set_name(name)
    widget.set_name(accessible_id)
    return widget


class Fixture(Gtk.Window):
    def __init__(self):
        super().__init__(title="Ottie Linux Fixture")
        self.set_default_size(460, 360)
        self.connect("destroy", Gtk.main_quit)

        outer = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8, margin=16)
        self.add(outer)

        self.holder = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        outer.pack_start(self.holder, True, True, 0)

        form = Gtk.Grid(column_spacing=12, row_spacing=8)
        self.invoice = self._entry(form, 0, "Invoice Number", "invoice-number", "INV-0001")
        self.amount = self._entry(form, 1, "Amount", "invoice-amount", "0.00")
        self.secret = self._entry(form, 2, "API Secret", "api-secret", "Secret token")
        self.secret.set_visibility(False)

        self.approve = label_for(Gtk.CheckButton(label="Auto Approve"), "auto-approve", "Auto Approve")
        form.attach(self.approve, 1, 3, 1, 1)

        buttons = Gtk.Box(spacing=8)
        submit = label_for(Gtk.Button(label="Submit Invoice"), "submit-invoice", "Submit Invoice")
        submit.connect("clicked", self.on_submit)
        reset = label_for(Gtk.Button(label="Reset"), "reset-form", "Reset")
        reset.connect("clicked", self.on_reset)
        buttons.pack_start(submit, False, False, 0)
        buttons.pack_start(reset, False, False, 0)
        form.attach(buttons, 1, 4, 1, 1)

        self.status = label_for(Gtk.Label(label="Ready", xalign=0), "submission-status", "Ready")
        form.attach(self.status, 0, 5, 2, 1)

        # Switch View takes the form out of the window (and the accessibility tree), so a ref taken before goes stale.
        self.form = form
        self.secondary = label_for(
            Gtk.Label(label="Secondary View Active"), "secondary-status", "Secondary View Active"
        )
        self.holder.add(form)

        switch = label_for(Gtk.Button(label="Switch View"), "switch-view", "Switch View")
        switch.connect("clicked", self.on_switch)
        outer.pack_start(switch, False, False, 0)

    def _entry(self, grid, row, text, accessible_id, placeholder):
        grid.attach(Gtk.Label(label=text, xalign=0), 0, row, 1, 1)
        entry = label_for(Gtk.Entry(placeholder_text=placeholder), accessible_id, text)
        grid.attach(entry, 1, row, 1, 1)
        return entry

    def _set_status(self, text):
        self.status.set_text(text)
        self.status.get_accessible().set_name(text)

    def on_submit(self, _button):
        invoice = self.invoice.get_text().strip()
        amount = self.amount.get_text().strip()
        approved = "approved" if self.approve.get_active() else "pending"
        has_secret = "secret-set" if self.secret.get_text() else "no-secret"  # never echo the secret itself
        self._set_status(f"Submitted: {invoice} ({amount}, {approved}, {has_secret})")

    def on_reset(self, _button):
        for entry in (self.invoice, self.amount, self.secret):
            entry.set_text("")
        self.approve.set_active(False)
        self._set_status("Ready")

    def on_switch(self, _button):
        current, other = (self.form, self.secondary) if self.form.get_parent() else (self.secondary, self.form)
        self.holder.remove(current)
        self.holder.add(other)
        other.show_all()


def main():
    GLib.set_application_name("Ottie Linux Fixture")
    ttl = int(os.environ.get("OTTIE_FIXTURE_TTL_SECONDS", "300"))
    GLib.timeout_add_seconds(ttl, Gtk.main_quit)
    win = Fixture()
    win.show_all()
    Gtk.main()
    return 0


if __name__ == "__main__":
    sys.exit(main())
