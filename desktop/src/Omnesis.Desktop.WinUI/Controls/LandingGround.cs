// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Windows.Foundation;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>The ground of a new conversation: light behind the mark, which fades towards the edges.</summary>
internal static class LandingGround
{
    private const int HaloSide = 940;

    public static Grid New()
    {
        Grid ground = new() { IsHitTestVisible = false };
        ground.Wear(null, ("Background", "OmnesisLandingBaseBrush"));
        // Someone who turned transparency off wants plain surfaces.
        if (new Windows.UI.ViewManagement.UISettings().AdvancedEffectsEnabled) ground.Children.Add(NewLight());
        return ground;
    }

    private static Canvas NewLight()
    {
        Border lift = new();
        lift.Wear(null, ("Background", "OmnesisLandingLiftBrush"));
        Border halo = new() { Width = HaloSide, Height = HaloSide };
        halo.Wear(null, ("Background", "OmnesisLandingHaloBrush"));
        Border edge = new();
        edge.Wear(null, ("Background", "OmnesisLandingEdgeBrush"));
        Canvas light = new() { Children = { lift, halo, edge } };
        light.SizeChanged += (_, change) =>
        {
            (double width, double height) = (change.NewSize.Width, change.NewSize.Height);
            lift.Width = edge.Width = width;
            lift.Height = edge.Height = height;
            Canvas.SetLeft(halo, (width - HaloSide) / 2);
            Canvas.SetTop(halo, height * 0.42 - HaloSide / 2.0);
            light.Clip = new RectangleGeometry { Rect = new Rect(0, 0, width, height) };
        };
        return light;
    }
}
