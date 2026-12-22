// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Numerics;
using Microsoft.UI.Composition;
using Microsoft.UI.Xaml.Hosting;
using Windows.UI.ViewManagement;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>The few movements the application makes itself. None while the owner has animations turned off.</summary>
internal static class Motion
{
    private static readonly UISettings Settings = new();
    private static readonly TimeSpan Quick = TimeSpan.FromMilliseconds(167);
    private static readonly TimeSpan Usual = TimeSpan.FromMilliseconds(250);

    public static bool Enabled => Settings.AnimationsEnabled;

    /// <summary>Lets an element arrive from a small distance.</summary>
    public static void Enter(UIElement element, float x = 0, float y = 0)
    {
        if (!Enabled) return;
        Compositor compositor = CompositionTarget.GetCompositorForCurrentThread();
        CompositionEasingFunction decelerate = compositor.CreateCubicBezierEasingFunction(new Vector2(0.1f, 0.9f), new Vector2(0.2f, 1));
        if (x != 0 || y != 0)
        {
            Vector3KeyFrameAnimation move = compositor.CreateVector3KeyFrameAnimation();
            // Its height over what is behind it, which gives it a shadow, stays.
            move.InsertKeyFrame(0, element.Translation + new Vector3(x, y, 0));
            move.InsertKeyFrame(1, element.Translation, decelerate);
            move.Duration = Usual;
            move.Target = "Translation";
            element.StartAnimation(move);
        }

        ScalarKeyFrameAnimation fade = compositor.CreateScalarKeyFrameAnimation();
        fade.InsertKeyFrame(0, 0);
        fade.InsertKeyFrame(1, 1);
        fade.Duration = Quick;
        fade.Target = "Opacity";
        element.StartAnimation(fade);
    }

    /// <summary>Dims and brightens an element for as long as it exists, a little later for each one after it.</summary>
    public static void Pulse(UIElement element, float low, TimeSpan period, TimeSpan delay = default)
    {
        if (!Enabled) return;
        Visual visual = ElementCompositionPreview.GetElementVisual(element);
        ScalarKeyFrameAnimation pulse = visual.Compositor.CreateScalarKeyFrameAnimation();
        pulse.InsertKeyFrame(0, 1);
        pulse.InsertKeyFrame(0.5f, low);
        pulse.InsertKeyFrame(1, 1);
        pulse.Duration = period;
        pulse.DelayTime = delay;
        pulse.IterationBehavior = AnimationIterationBehavior.Forever;
        visual.StartAnimation("Opacity", pulse);
    }

    public static void Stop(UIElement element)
    {
        Visual visual = ElementCompositionPreview.GetElementVisual(element);
        visual.StopAnimation("Opacity");
        visual.Opacity = 1;
    }
}
