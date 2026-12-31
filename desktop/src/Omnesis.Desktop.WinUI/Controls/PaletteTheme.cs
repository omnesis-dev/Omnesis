// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Microsoft.UI;
using Omnesis.Desktop.Shared.Protocol;
using Windows.Foundation;
using Windows.UI;

namespace Omnesis.Desktop.WinUI.Controls;

/// <summary>
/// Gives Windows' controls the colours of Omnesis. The controls of WinUI name a small set of shared brushes,
/// so painting those reaches every control in both themes. The contrast themes of Windows keep the system's colours.
/// </summary>
internal static class PaletteTheme
{
    private static readonly PaletteColor Clear = default;

    /// <summary>Paints the controls of WinUI and fills the light and dark themes of Omnesis's own resources.</summary>
    public static void Paint(ResourceDictionary controls, ResourceDictionary own)
    {
        PaintTheme((ResourceDictionary)controls.ThemeDictionaries["Light"], Fill(own, "Light"), color => color.Light, edgeOpacity: 0.2);
        PaintTheme((ResourceDictionary)controls.ThemeDictionaries["Default"], Fill(own, "Default"), color => color.Dark, edgeOpacity: 0.55);
    }

    public static Color ColorOf(uint rgb, double opacity = 1) =>
        Color.FromArgb((byte)Math.Round(255 * opacity), (byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb);

    private static ResourceDictionary Fill(ResourceDictionary own, string theme)
    {
        ResourceDictionary filled = [];
        own.ThemeDictionaries[theme] = filled;
        return filled;
    }

    /// <param name="edgeOpacity">How dark a start page gets at its edges. On a light page more would read as grey.</param>
    private static void PaintTheme(ResourceDictionary controls, ResourceDictionary own, Func<PaletteColor, uint> pick, double edgeOpacity)
    {
        foreach ((string name, PaletteColor color) in Shared())
        {
            ((SolidColorBrush)controls[name]).Color = Solid(color);
        }

        foreach ((string name, PaletteColor color, double opacity) in Tints())
        {
            ((SolidColorBrush)controls[name]).Color = ColorOf(pick(color), opacity);
        }

        // Pop-ups and tips are solid, because a blur of what is behind them would tint them.
        foreach (string name in (string[])["AcrylicBackgroundFillColorDefaultBrush", "AcrylicInAppFillColorDefaultBrush", "AcrylicBackgroundFillColorBaseBrush", "AcrylicInAppFillColorBaseBrush"])
        {
            AcrylicBrush acrylic = (AcrylicBrush)controls[name];
            acrylic.FallbackColor = Solid(Palette.Elevated);
            acrylic.AlwaysUseFallback = true;
        }

        foreach ((string name, PaletteColor edge, PaletteColor inner) in Edges())
        {
            GradientStopCollection stops = ((LinearGradientBrush)controls[name]).GradientStops;
            stops[0].Color = Solid(edge);
            stops[1].Color = Solid(inner);
        }

        foreach (string name in AccentSteps) own[name] = Solid(Palette.Accent);
        foreach ((string name, PaletteColor color) in Animated()) own[name] = Solid(color);
        foreach ((string name, PaletteColor color) in OfControls()) own[name] = new SolidColorBrush(Solid(color));
        foreach ((string name, PaletteColor color, double opacity) in Own()) own[name] = new SolidColorBrush(ColorOf(pick(color), opacity));
        own["OmnesisBrandBrush"] = Brand();
        own["OmnesisLandingLiftBrush"] = Lift();
        own["OmnesisLandingHaloBrush"] = Halo();
        own["OmnesisLandingEdgeBrush"] = Edge();

        Color Solid(PaletteColor color) => color == Clear ? Colors.Transparent : ColorOf(pick(color));

        LinearGradientBrush Lift() => new()
        {
            StartPoint = new Point(0, 0),
            EndPoint = new Point(0, 1),
            GradientStops = { Stop(0, Palette.LandingBase, 1), Stop(0.4, Palette.LandingLift, 1), Stop(0.92, Palette.LandingBase, 1) },
        };

        RadialGradientBrush Halo()
        {
            RadialGradientBrush brush = new() { Center = new Point(0.5, 0.5), GradientOrigin = new Point(0.5, 0.5), RadiusX = 0.5, RadiusY = 0.5 };
            foreach ((double at, double opacity) in ((double, double)[])[(0, 0.34), (0.34, 0.10), (0.62, 0.018), (1, 0)])
            {
                brush.GradientStops.Add(Stop(at, Palette.LandingHalo, opacity));
            }

            return brush;
        }

        RadialGradientBrush Edge()
        {
            RadialGradientBrush brush = new() { Center = new Point(0.5, 0.5), GradientOrigin = new Point(0.5, 0.5), RadiusX = 0.78, RadiusY = 0.78 };
            brush.GradientStops.Add(Stop(0.48, Palette.LandingEdge, 0));
            brush.GradientStops.Add(Stop(1, Palette.LandingEdge, edgeOpacity));
            return brush;
        }

        GradientStop Stop(double at, PaletteColor color, double opacity) => new() { Offset = at, Color = ColorOf(pick(color), opacity) };
    }

    /// <summary>The mark has the same blues on a light and on a dark window.</summary>
    private static LinearGradientBrush Brand() => new()
    {
        StartPoint = new Point(0, 0),
        EndPoint = new Point(1, 1),
        GradientStops =
        {
            new GradientStop { Offset = 0, Color = ColorOf(Palette.Accent.Dark) },
            new GradientStop { Offset = 0.52, Color = ColorOf(Palette.LandingHalo.Light) },
            new GradientStop { Offset = 1, Color = ColorOf(Palette.LandingHalo.Dark) },
        },
    };

    // The accent of the owner would come back wherever WinUI names it or one of its steps.
    private static readonly string[] AccentSteps =
    [
        "SystemAccentColor",
        "SystemAccentColorLight1", "SystemAccentColorLight2", "SystemAccentColorLight3",
        "SystemAccentColorDark1", "SystemAccentColorDark2", "SystemAccentColorDark3",
    ];

    /// <summary>The brushes that WinUI's controls share.</summary>
    private static IEnumerable<(string Name, PaletteColor Color)> Shared() =>
    [
        ("TextFillColorPrimaryBrush", Palette.Ink),
        ("TextFillColorSecondaryBrush", Palette.Secondary),
        ("TextFillColorTertiaryBrush", Palette.Tertiary),
        ("TextFillColorDisabledBrush", Palette.Decorative),
        ("AccentTextFillColorPrimaryBrush", Palette.Accent),
        ("AccentTextFillColorSecondaryBrush", Palette.AccentHover),
        ("AccentTextFillColorTertiaryBrush", Palette.AccentPressed),
        ("AccentTextFillColorDisabledBrush", Palette.Decorative),
        ("TextOnAccentFillColorSelectedTextBrush", Palette.AccentForeground),
        ("TextOnAccentFillColorPrimaryBrush", Palette.AccentForeground),
        ("TextOnAccentFillColorSecondaryBrush", Palette.AccentForeground),
        ("TextOnAccentFillColorDisabledBrush", Palette.Decorative),
        ("ControlFillColorDefaultBrush", Palette.Elevated),
        ("ControlFillColorSecondaryBrush", Palette.Hover),
        ("ControlFillColorTertiaryBrush", Palette.Pressed),
        ("ControlFillColorDisabledBrush", Palette.Surface),
        ("ControlFillColorInputActiveBrush", Palette.Elevated),
        ("ControlStrongFillColorDefaultBrush", Palette.StrongBorder),
        ("ControlStrongFillColorDisabledBrush", Palette.Decorative),
        ("ControlSolidFillColorDefaultBrush", Palette.Elevated),
        ("SubtleFillColorSecondaryBrush", Palette.Hover),
        ("SubtleFillColorTertiaryBrush", Palette.Pressed),
        ("ControlAltFillColorSecondaryBrush", Palette.Elevated),
        ("ControlAltFillColorTertiaryBrush", Palette.Hover),
        ("ControlAltFillColorQuarternaryBrush", Palette.Pressed),
        ("AccentFillColorSelectedTextBackgroundBrush", Palette.Accent),
        ("AccentFillColorDefaultBrush", Palette.Accent),
        ("AccentFillColorSecondaryBrush", Palette.AccentHover),
        ("AccentFillColorTertiaryBrush", Palette.AccentPressed),
        ("AccentFillColorDisabledBrush", Palette.Selected),
        ("ControlStrokeColorDefaultBrush", Palette.Border),
        ("ControlStrokeColorSecondaryBrush", Palette.Border),
        ("CardStrokeColorDefaultBrush", Palette.Border),
        ("CardStrokeColorDefaultSolidBrush", Palette.Border),
        ("ControlStrongStrokeColorDefaultBrush", Palette.StrongBorder),
        ("ControlStrongStrokeColorDisabledBrush", Palette.Decorative),
        ("SurfaceStrokeColorDefaultBrush", Palette.Border),
        ("SurfaceStrokeColorFlyoutBrush", Palette.Border),
        ("DividerStrokeColorDefaultBrush", Palette.Separator),
        ("FocusStrokeColorOuterBrush", Palette.Accent),
        ("FocusStrokeColorInnerBrush", Palette.AccentForeground),
        ("CardBackgroundFillColorDefaultBrush", Palette.Elevated),
        ("CardBackgroundFillColorSecondaryBrush", Palette.Surface),
        ("CardBackgroundFillColorTertiaryBrush", Palette.Hover),
        ("LayerFillColorDefaultBrush", Palette.Canvas),
        ("LayerFillColorAltBrush", Palette.Elevated),
        ("SolidBackgroundFillColorBaseBrush", Palette.Canvas),
        ("SolidBackgroundFillColorSecondaryBrush", Palette.Sidebar),
        ("SolidBackgroundFillColorTertiaryBrush", Palette.Elevated),
        ("SolidBackgroundFillColorQuarternaryBrush", Palette.Elevated),
        ("SystemFillColorAttentionBrush", Palette.Accent),
        ("SystemFillColorSuccessBrush", Palette.Success),
        ("SystemFillColorCautionBrush", Palette.Warning),
        ("SystemFillColorCriticalBrush", Palette.Danger),
        ("SystemFillColorNeutralBrush", Palette.StrongBorder),
        ("SystemFillColorCautionBackgroundBrush", Palette.WarningSurface),
        ("SystemFillColorCriticalBackgroundBrush", Palette.DangerSurface),
        ("SystemFillColorNeutralBackgroundBrush", Palette.Selected),
    ];

    private static IEnumerable<(string Name, PaletteColor Color, double Opacity)> Tints() =>
    [
        ("SystemFillColorAttentionBackgroundBrush", Palette.Accent, 0.12),
        ("SystemFillColorSuccessBackgroundBrush", Palette.Success, 0.12),
    ];

    /// <summary>The outlines of controls, which WinUI draws darker at the bottom.</summary>
    private static IEnumerable<(string Name, PaletteColor Edge, PaletteColor Inner)> Edges() =>
    [
        ("ControlElevationBorderBrush", Palette.Border, Palette.Border),
        ("CircleElevationBorderBrush", Palette.Border, Palette.Border),
        ("AccentControlElevationBorderBrush", Clear, Clear),
        ("TextControlElevationBorderBrush", Palette.StrongBorder, Palette.Border),
        ("TextControlElevationBorderFocusedBrush", Palette.Accent, Palette.Border),
    ];

    /// <summary>Single controls whose colour differs from the brush they share with others.</summary>
    private static IEnumerable<(string Name, PaletteColor Color)> OfControls() =>
    [
        ("ButtonBackground", Palette.Surface),
        ("MenuFlyoutPresenterBackground", Palette.Elevated),
        ("ExpanderHeaderBackground", Palette.Grouped),
        ("ExpanderContentBackground", Palette.Grouped),
        ("ContentDialogTopOverlay", Palette.Elevated),
        ("NavigationViewExpandedPaneBackground", Palette.Sidebar),
        ("NavigationViewDefaultPaneBackground", Palette.Sidebar),
        ("NavigationViewItemBackgroundSelected", Palette.Selected),
        ("NavigationViewItemBackgroundSelectedPointerOver", Palette.Selected),
        ("NavigationViewItemBackgroundSelectedPressed", Palette.Pressed),
        ("ListViewItemBackgroundSelected", Palette.Selected),
        ("ListViewItemBackgroundSelectedPointerOver", Palette.Selected),
        ("ListViewItemBackgroundSelectedPressed", Palette.Pressed),
        // WinUI gives these a color of its own and no shared brush.
        ("AccentButtonForegroundDisabled", Palette.Decorative),
        ("ToggleButtonForegroundCheckedDisabled", Palette.Decorative),
        ("RadioButtonCheckGlyphFillDisabled", Palette.Decorative),
        ("TextControlForegroundDisabled", Palette.Decorative),
        ("ProgressBarBackground", Palette.StrongBorder),
        ("OmnesisDestructiveBackground", Palette.Danger),
        ("OmnesisDestructiveBackgroundPointerOver", Palette.DangerHover),
        ("OmnesisDestructiveBackgroundPressed", Palette.DangerPressed),
        ("OmnesisDestructiveBackgroundDisabled", Palette.Selected),
        ("OmnesisDestructiveForeground", Palette.DangerInk),
        ("OmnesisDestructiveForegroundPointerOver", Palette.DangerInk),
        ("OmnesisDestructiveForegroundPressed", Palette.DangerInk),
        ("OmnesisDestructiveForegroundDisabled", Palette.Decorative),
        ("OmnesisDestructiveBorderBrush", Clear),
        ("OmnesisDestructiveBorderBrushPointerOver", Clear),
        ("OmnesisDestructiveBorderBrushPressed", Clear),
        ("OmnesisDestructiveBorderBrushDisabled", Clear),
    ];

    /// <summary>What WinUI animates by its color. A brush under these names draws nothing.</summary>
    private static IEnumerable<(string Name, PaletteColor Color)> Animated() =>
    [
        ("ToggleSwitchFillOffPointerOver", Palette.Hover),
        ("ToggleSwitchFillOffPressed", Palette.Pressed),
        ("ToggleSwitchStrokeOffPointerOver", Palette.StrongBorder),
        ("ToggleSwitchStrokeOffPressed", Palette.StrongBorder),
        ("ToggleSwitchStrokeOffDisabled", Palette.Decorative),
    ];

    /// <summary>The words of a state are a little nearer to the ink than its sign, to be readable on its tint.</summary>
    private static PaletteColor Darker(PaletteColor tone)
    {
        return new(Mix(tone.Light, Palette.Ink.Light), Mix(tone.Dark, Palette.Ink.Dark));

        static uint Mix(uint from, uint to) => Part(from, to, 16) | Part(from, to, 8) | Part(from, to, 0);

        static uint Part(uint from, uint to, int shift) =>
            (uint)Math.Round((((from >> shift) & 0xFF) * 0.85) + (((to >> shift) & 0xFF) * 0.15)) << shift;
    }

    /// <summary>What Omnesis draws itself. The contrast themes have the same names in Theme.xaml.</summary>
    private static IEnumerable<(string Name, PaletteColor Color, double Opacity)> Own() =>
    [
        ("OmnesisWindowBrush", Palette.Canvas, 1),
        ("OmnesisSidebarBrush", Palette.Sidebar, 1),
        ("OmnesisRowBrush", Palette.Grouped, 1),
        ("OmnesisChoiceBrush", Palette.Surface, 1),
        ("OmnesisSelectedBrush", Palette.Selected, 1),
        ("OmnesisChosenPlaceBrush", Palette.Accent, 1),
        ("OmnesisAccentWordsBrush", Darker(Palette.Accent), 1),
        ("OmnesisSuccessWordsBrush", Darker(Palette.Success), 1),
        ("OmnesisWarningWordsBrush", Darker(Palette.Warning), 1),
        ("OmnesisDangerWordsBrush", Darker(Palette.Danger), 1),
        ("OmnesisAccentBorderBrush", Palette.Accent, 0.45),
        ("OmnesisSuccessBorderBrush", Palette.Success, 0.55),
        ("OmnesisHighlightBrush", Palette.Accent, 0.16),
        ("OmnesisAddedBrush", Palette.Success, 0.28),
        ("OmnesisRemovedBrush", Palette.Danger, 0.28),
        ("OmnesisBandBrush", Palette.Accent, 0.07),
        ("OmnesisDangerBorderBrush", Palette.Danger, 0.55),
        ("OmnesisWarningBorderBrush", Palette.Warning, 0.55),
        ("OmnesisTileBrush", Palette.Accent, 0.1),
        ("OmnesisVioletTileBrush", Palette.Violet, 0.12),
        ("OmnesisMintTileBrush", Palette.Mint, 0.12),
        ("OmnesisRoseTileBrush", Palette.Rose, 0.12),
        ("OmnesisWarningTileBrush", Palette.Warning, 0.14),
        ("OmnesisDangerTileBrush", Palette.Danger, 0.12),
        ("OmnesisOwnWordsBrush", Palette.Accent, 0.1),
        ("OmnesisOwnBubbleBrush", Palette.Accent, 0.18),
        ("OmnesisActivityBrush", Palette.Accent, 0.08),
        ("OmnesisActivityEdgeBrush", Palette.Accent, 0.5),
        ("OmnesisComposerBorderBrush", Palette.Border, 1),
        ("OmnesisAccentEdgeBrush", Palette.Accent, 1),
        ("OmnesisLandingBaseBrush", Palette.LandingBase, 1),
        ("OmnesisLandingComposerBrush", Palette.LandingComposer, 1),
        ("OmnesisLandingComposerBorderBrush", Palette.Accent, 0.26),
        ("OmnesisPart0Brush", Palette.Accent, 1),
        ("OmnesisPart1Brush", Palette.Mint, 1),
        ("OmnesisPart2Brush", Palette.Warning, 1),
        ("OmnesisPart3Brush", Palette.Violet, 1),
        ("OmnesisPart4Brush", Palette.Rose, 1),
        ("OmnesisPart5Brush", Palette.Teal, 1),
        ("OmnesisPart6Brush", Palette.Magenta, 1),
        ("OmnesisPart7Brush", Palette.Tertiary, 1),
    ];
}
