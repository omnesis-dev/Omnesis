// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Views;

/// <summary>What the window shows until the shared code draws its first page, which looks the same.</summary>
internal sealed class StartingPage : IDisposable
{
    private readonly ViewTree tree;

    public StartingPage(Kit kit, INodeViewFactory factory)
    {
        tree = new ViewTree(factory, (_, _, _) => 0);
        tree.RootChanged += view => Widget = ((GtkView?)view)?.Widget ?? Widget;
        tree.Applied += kit.PatchApplied;
        tree.Apply(StartingPatch.Create(), seen: 0);
    }

    public Gtk.Widget Widget { get; private set; } = null!;

    public void Dispose() => tree.Clear();
}
