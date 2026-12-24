// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Diagnostics;
using Omnesis.Desktop.Gnome.Host;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

[Collection(Toolkit.Name)]
public sealed class BusTests
{
    private const string Path = "/org/example/Harbour";
    private const string Interface = "org.example.Harbour";

    [Fact]
    public void HearsTheSignalsItListensTo()
    {
        Gio.DBusConnection bus = Gio.Functions.BusGetSync(Gio.BusType.Session, null);
        List<bool> all = [];
        List<string> low = [];
        Bus.Listen(bus, null, Path, Interface, "Moving", values => all.Add(values.GetChildValue(0).GetBoolean()));
        Bus.Listen(bus, null, Path, Interface, "Tide", values => low.Add(values.GetChildValue(0).GetString(out _)), argument: "low");
        bus.EmitSignal(null, Path, Interface, "Tide", Bus.Value("('high',)"));
        bus.EmitSignal(null, Path, Interface, "Tide", Bus.Value("('low',)"));
        bus.EmitSignal(null, Path, Interface, "Moving", Bus.Value("(true,)"));
        bus.EmitSignal(null, Path, Interface, "Moving", Bus.Value("(false,)"));
        for (Stopwatch waited = Stopwatch.StartNew(); all.Count < 2 && waited.Elapsed < TimeSpan.FromSeconds(10);)
        {
            if (!GLib.MainContext.Default().Iteration(false)) Thread.Sleep(5);
        }

        Assert.Equal([true, false], all);
        Assert.Equal(["low"], low);
    }
}
