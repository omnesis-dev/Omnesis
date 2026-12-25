// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Application;
using Xunit;

[assembly: CollectionBehavior(DisableTestParallelization = true)]

namespace Omnesis.Desktop.Gnome.Tests;

/// <summary>GTK, started once. These tests need a display, which `xvfb-run` gives.</summary>
public sealed class Toolkit
{
    public const string Name = "Toolkit";

    public Toolkit()
    {
        Adw.Module.Initialize();
        // Objects no longer in use are released on the main loop. With no owner of it, the garbage
        // collector's thread releases them itself, in the middle of whatever a test is doing.
        if (!GLib.MainContext.Default().Acquire()) throw new InvalidOperationException("Another thread owns the main loop.");
        if (!Gtk.Functions.InitCheck()) throw new InvalidOperationException("These tests need a display.");
        Adw.Functions.Init();
        ReleaseGuard.Start();
    }
}

[CollectionDefinition(Toolkit.Name)]
public sealed class ToolkitCollection : ICollectionFixture<Toolkit>;
