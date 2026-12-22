// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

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
        if (!Gtk.Functions.InitCheck()) throw new InvalidOperationException("These tests need a display.");
        Adw.Functions.Init();
    }
}

[CollectionDefinition(Toolkit.Name)]
public sealed class ToolkitCollection : ICollectionFixture<Toolkit>;
