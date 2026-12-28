// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.CompilerServices;

namespace Omnesis.Desktop.Gnome.Controls;

/// <summary>
/// Shows the icons of the theme from paintables the application looks up itself and keeps for as long as it runs.
/// </summary>
/// <remarks>
/// An image given an icon by name looks it up again whenever a style change touches its icon, and asks GTK to
/// load it on a worker thread. That load holds a reference to the icon; when the image let go of the icon first,
/// the load holds the last one, frees the icon on the worker thread, and races the main thread finding the same
/// icon in GTK's icon cache, which crashes the application (#2345, https://gitlab.gnome.org/GNOME/gtk/-/issues/6885).
/// An icon looked up here is never loaded on another thread and is never freed, so it cannot take part in that race.
/// Images that GTK and libadwaita make for themselves still go by name.
/// </remarks>
internal static class ThemeIcons
{
    /// <summary>The side GTK gives an icon whose image names no pixel size.</summary>
    private const int NormalSize = 16;

    /// <summary>The side of the icon of an <see cref="Adw.StatusPage"/>, in libadwaita's style sheet.</summary>
    private const int StatusPageSize = 128;

    private static readonly Dictionary<IconKey, Gtk.IconPaintable> Kept = [];
    private static readonly ConditionalWeakTable<Gtk.Widget, Shown> ShownOn = [];
    private static readonly HashSet<Gtk.IconTheme> Watched = [];

    public static Gtk.Image Image(string name)
    {
        Gtk.Image image = Gtk.Image.New();
        image.ShowIcon(name);
        return image;
    }

    public static Gtk.Button Button(string name)
    {
        Gtk.Button button = Gtk.Button.New();
        button.ShowIcon(name);
        return button;
    }

    /// <summary>Shows an icon at the image's pixel size, and again whenever that size or the screen's scale changes.</summary>
    public static void ShowIcon(this Gtk.Image image, string name) =>
        Show(image, name, () => image.GetPixelSize() > 0 ? image.GetPixelSize() : NormalSize, image.GetPaintable, image.SetFromPaintable);

    /// <summary>Makes a button of the icon alone, as <see cref="Gtk.Button.SetIconName"/> does, drawn from a kept paintable.</summary>
    public static void ShowIcon(this Gtk.Button button, string name)
    {
        button.SetIconName(name);
        ((Gtk.Image)button.GetChild()!).ShowIcon(name);
    }

    /// <summary>Makes a menu button of the icon alone, as <see cref="Gtk.MenuButton.SetIconName"/> does, drawn from a kept paintable.</summary>
    public static void ShowIcon(this Gtk.MenuButton button, string name)
    {
        button.SetIconName(name);
        FirstImageIn(button)!.ShowIcon(name);
    }

    public static void ShowIcon(this Adw.StatusPage page, string name) =>
        Show(page, name, () => StatusPageSize, page.GetPaintable, page.SetPaintable);

    /// <summary>The name of the icon an image, or a button of an icon alone, shows.</summary>
    public static string? NameOn(Gtk.Widget widget) =>
        (widget is Gtk.Button button ? button.GetChild() : widget) is { } shown && ShownOn.TryGetValue(shown, out Shown? icon) && icon.Showing ? icon.Name : null;

    private static void Show(Gtk.Widget owner, string name, Func<int> size, Func<Gdk.Paintable?> current, Action<Gtk.IconPaintable> apply)
    {
        if (!ShownOn.TryGetValue(owner, out Shown? shown))
        {
            shown = new Shown(owner, size, current, apply);
            ShownOn.Add(owner, shown);
            owner.OnNotify += (_, change) =>
            {
                if (change.Pspec.GetName() is "scale-factor" or "pixel-size") shown.Refresh();
            };
            owner.OnDirectionChanged += (_, _) => shown.Refresh();
        }

        shown.Name = name;
        shown.Draw();
    }

    private static Gtk.IconPaintable Lookup(Gtk.Widget owner, string name, int size)
    {
        Gtk.IconTheme theme = Gtk.IconTheme.GetForDisplay(owner.GetDisplay());
        if (Watched.Add(theme)) theme.OnChanged += (_, _) => Redraw(theme);
        IconKey key = new(theme, name, size, Math.Max(1, owner.GetScaleFactor()), owner.GetDirection());
        if (!Kept.TryGetValue(key, out Gtk.IconPaintable? icon))
        {
            // A themed icon gives the names GTK tries for an image's icon, with the variants for the direction.
            // No preload flag: the icon is loaded here when first drawn, and no worker thread ever holds it.
            icon = theme.LookupByGicon(Gio.ThemedIcon.New(name), key.Size, key.Scale, key.Direction, 0);
            Kept[key] = icon;
        }

        return icon;
    }

    /// <summary>Another icon theme, or new icons in it: everything shown is looked up again.</summary>
    private static void Redraw(Gtk.IconTheme theme)
    {
        foreach (IconKey key in Kept.Keys.Where(each => each.Theme == theme).ToList()) Kept.Remove(key);
        foreach (KeyValuePair<Gtk.Widget, Shown> each in (IEnumerable<KeyValuePair<Gtk.Widget, Shown>>)ShownOn) each.Value.Refresh();
    }

    private static Gtk.Image? FirstImageIn(Gtk.Widget widget)
    {
        if (widget is Gtk.Image image) return image;
        for (Gtk.Widget? child = widget.GetFirstChild(); child is not null; child = child.GetNextSibling())
        {
            if (FirstImageIn(child) is { } found) return found;
        }

        return null;
    }

    private readonly record struct IconKey(Gtk.IconTheme Theme, string Name, int Size, int Scale, Gtk.TextDirection Direction);

    private sealed class Shown(Gtk.Widget owner, Func<int> size, Func<Gdk.Paintable?> current, Action<Gtk.IconPaintable> apply)
    {
        private Gtk.IconPaintable? drawn;

        public string Name { get; set; } = "";

        /// <summary>Whether the widget still shows the icon, and not a picture given to it since.</summary>
        public bool Showing => drawn is not null && ReferenceEquals(current(), drawn);

        public void Draw()
        {
            drawn = Lookup(owner, Name, size());
            apply(drawn);
        }

        public void Refresh()
        {
            if (Showing) Draw();
        }
    }
}
