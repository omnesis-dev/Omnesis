// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Text;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Gnome.Views;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Host;

/// <summary>
/// The icon in the panel, for desktops whose shell shows such icons (StatusNotifierItem). GNOME shows
/// none by itself, so nothing here may be the only way to do something.
/// </summary>
internal sealed class Tray
{
    private const string Watcher = "org.kde.StatusNotifierWatcher";
    private const string WatcherPath = "/StatusNotifierWatcher";
    private const string ItemPath = "/StatusNotifierItem";
    private const string MenuPath = "/MenuBar";
    private const string ItemInterface = "org.kde.StatusNotifierItem";
    private const string MenuInterface = "com.canonical.dbusmenu";
    private readonly Gio.DBusConnection? connection;
    private readonly string iconFolder;
    private readonly Action<bool> changed;
    private TrayProps? shown;
    private TrayEvents? events;
    private readonly Dictionary<(string Item, bool Separator), int> numbers = [];
    private uint revision = 1;
    private bool exported;

    /// <param name="changed">Told when the desktop starts or stops showing tray icons.</param>
    public Tray(Gio.DBusConnection? connection, string iconFolder, Action<bool> changed)
    {
        this.connection = connection;
        this.iconFolder = iconFolder;
        this.changed = changed;
        if (connection is null) return;
        IsAvailable = HasHost(connection);
        // The panel can start after this application, or start again.
        Bus.Listen(
            connection, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameOwnerChanged",
            _ =>
            {
                Look();
                if (shown is not null) Announce();
            },
            argument: Watcher);
        foreach (string change in new[] { "StatusNotifierHostRegistered", "StatusNotifierHostUnregistered" })
        {
            Bus.Listen(connection, Watcher, WatcherPath, Watcher, change, _ => Look());
        }
    }

    /// <summary>Whether the desktop shows tray icons now.</summary>
    public bool IsAvailable { get; private set; }

    public void Show(TrayProps props, TrayEvents listener)
    {
        bool first = shown is null;
        bool menuChanged = first || !shown!.Items.SequenceEqual(props.Items);
        bool statusChanged = first || shown!.Status.Kind != props.Status.Kind;
        shown = props;
        events = listener;
        if (connection is null) return;
        if (!exported)
        {
            exported = true;
            Bus.Register(connection, ItemPath, ItemInterface, ItemXml, new Item(this));
            Bus.Register(connection, MenuPath, MenuInterface, MenuXml, new Menu(this));
        }

        if (first)
        {
            Announce();
            return;
        }

        Emit(ItemPath, ItemInterface, "NewToolTip", null);
        if (statusChanged)
        {
            Emit(ItemPath, ItemInterface, "NewStatus", $"({StatusName},)");
            Emit(ItemPath, ItemInterface, "NewIcon", null);
        }

        if (!menuChanged) return;
        revision++;
        Emit(MenuPath, MenuInterface, "LayoutUpdated", $"(uint32 {revision}, 0)");
    }

    public void Hide()
    {
        shown = null;
        events = null;
        // The panel has no way to be told that an item is gone while its owner stays on the bus.
        if (exported) Emit(ItemPath, ItemInterface, "NewStatus", "('Passive',)");
    }

    private bool NeedsAttention => shown?.Status.Kind is StatusKind.Attention or StatusKind.Failed;

    private string StatusName => shown is null ? "'Passive'" : NeedsAttention ? "'NeedsAttention'" : "'Active'";

    private void Look()
    {
        bool now = HasHost(connection!);
        if (now == IsAvailable) return;
        IsAvailable = now;
        changed(now);
    }

    private static bool HasHost(Gio.DBusConnection connection)
    {
        try
        {
            GLib.Variant answer = connection.CallSync(
                Watcher, WatcherPath, "org.freedesktop.DBus.Properties", "Get",
                Bus.Value($"('{Watcher}', 'IsStatusNotifierHostRegistered')"), null, Gio.DBusCallFlags.NoAutoStart, 500, null);
            return answer.Print(false).Contains("true", StringComparison.Ordinal);
        }
        catch (GLib.GException)
        {
            return false;
        }
    }

    private void Announce()
    {
        _ = Register();

        async Task Register()
        {
            try
            {
                await connection!.CallAsync(Watcher, WatcherPath, Watcher, "RegisterStatusNotifierItem", Bus.Value($"({Bus.Quote(connection.GetUniqueName()!)},)"));
            }
            catch (GLib.GException)
            {
                // No panel shows such icons, which is the usual state of GNOME.
            }
        }
    }

    private void Emit(string path, string interfaceName, string signal, string? value) =>
        connection!.EmitSignal(null, path, interfaceName, signal, value is null ? null : Bus.Value(value));

    private sealed class Item(Tray tray) : IBusObject
    {
        public string? Call(string method, GLib.Variant parameters)
        {
            switch (method)
            {
                case "Activate":
                case "SecondaryActivate":
                    tray.events?.Activate();
                    return null;
                case "ContextMenu":
                case "Scroll":
                    return null;
                default:
                    throw new NotSupportedException(method);
            }
        }

        public string Property(string name) => name switch
        {
            "Category" => "'ApplicationStatus'",
            "Id" => $"'{Program.AppId}'",
            "Title" => "'Omnesis'",
            "Status" => tray.StatusName,
            "WindowId" => "0",
            "IconThemePath" => Bus.Quote(tray.iconFolder),
            "IconName" => tray.NeedsAttention ? $"'{Program.AppId}-attention-symbolic'" : $"'{Program.AppId}-symbolic'",
            "AttentionIconName" => $"'{Program.AppId}-attention-symbolic'",
            "ToolTip" => $"('', @a(iiay) [], {Bus.Quote(tray.shown?.Tooltip ?? "Omnesis")}, '')",
            "ItemIsMenu" => "false",
            "Menu" => $"objectpath '{MenuPath}'",
            _ => throw new NotSupportedException(name),
        };
    }

    private sealed class Menu(Tray tray) : IBusObject
    {
        public string? Call(string method, GLib.Variant parameters)
        {
            switch (method)
            {
                case "GetLayout":
                    return $"(uint32 {tray.revision}, {Layout(parameters.GetChildValue(0).GetInt32())})";
                case "GetGroupProperties":
                    GLib.Variant ids = parameters.GetChildValue(0);
                    IEnumerable<int> wanted = ids.NChildren() == 0
                        ? [0, .. Entries().Select(entry => entry.Number)]
                        : Enumerable.Range(0, (int)ids.NChildren()).Select(index => ids.GetChildValue((nuint)index).GetInt32());
                    return $"(@a(ia{{sv}}) [{string.Join(", ", wanted.Select(id => $"({id}, {Properties(id)})"))}],)";
                case "GetProperty":
                    return "(<''>,)";
                case "Event":
                    Choose(parameters.GetChildValue(0).GetInt32(), parameters.GetChildValue(1).GetString(out _));
                    return null;
                case "EventGroup":
                    GLib.Variant all = parameters.GetChildValue(0);
                    for (nuint index = 0; index < all.NChildren(); index++)
                    {
                        GLib.Variant one = all.GetChildValue(index);
                        Choose(one.GetChildValue(0).GetInt32(), one.GetChildValue(1).GetString(out _));
                    }

                    return "(@ai [],)";
                case "AboutToShow":
                    return "(false,)";
                case "AboutToShowGroup":
                    return "(@ai [], @ai [])";
                default:
                    throw new NotSupportedException(method);
            }
        }

        public string Property(string name) => name switch
        {
            "Version" => "uint32 3",
            "TextDirection" => "'ltr'",
            "Status" => "'normal'",
            "IconThemePath" => "@as []",
            _ => throw new NotSupportedException(name),
        };

        /// <summary>
        /// The items with their separators, which have no item. An entry keeps its number while others
        /// come and go, so a click on a menu that is out of date never reaches another item.
        /// </summary>
        private List<(int Number, MenuItem? Item)> Entries()
        {
            List<(int, MenuItem?)> entries = [];
            foreach (MenuItem item in tray.shown?.Items ?? [])
            {
                if (item.SectionStart == true && entries.Count > 0) entries.Add((NumberOf(item, separator: true), null));
                entries.Add((NumberOf(item, separator: false), item));
            }

            return entries;
        }

        private int NumberOf(MenuItem item, bool separator)
        {
            if (!tray.numbers.TryGetValue((item.Id, separator), out int number))
            {
                number = tray.numbers.Count + 1;
                tray.numbers.Add((item.Id, separator), number);
            }

            return number;
        }

        private string Layout(int id)
        {
            IEnumerable<string> children = id == 0
                ? Entries().Select(entry => $"<({entry.Number}, {Properties(entry.Number)}, @av [])>")
                : [];
            return $"({id}, {Properties(id)}, @av [{string.Join(", ", children)}])";
        }

        private string Properties(int id)
        {
            if (id == 0) return "@a{sv} {'children-display': <'submenu'>}";
            (int number, MenuItem? shown) = Entries().Find(entry => entry.Number == id);
            if (number == 0) return "@a{sv} {}";
            if (shown is not { } item) return "@a{sv} {'type': <'separator'>}";
            StringBuilder properties = new($"@a{{sv}} {{'label': <{Bus.Quote(item.Title.Replace("_", "__", StringComparison.Ordinal))}>");
            // A panel keeps the last value it was told of a property that is left out.
            properties.Append($", 'enabled': <{(item.Disabled == true ? "false" : "true")}>");
            if (item.Checked is { } on) properties.Append($", 'toggle-type': <'checkmark'>, 'toggle-state': <{(on ? 1 : 0)}>");
            return properties.Append('}').ToString();
        }

        private void Choose(int id, string what)
        {
            if (what != "clicked") return;
            if (Entries().Find(entry => entry.Number == id).Item is { } item && item.Disabled != true) tray.events?.Choose(item.Id);
        }
    }

    private const string ItemXml = """
        <node><interface name="org.kde.StatusNotifierItem">
          <property name="Category" type="s" access="read"/><property name="Id" type="s" access="read"/>
          <property name="Title" type="s" access="read"/><property name="Status" type="s" access="read"/>
          <property name="WindowId" type="i" access="read"/><property name="IconThemePath" type="s" access="read"/>
          <property name="IconName" type="s" access="read"/><property name="AttentionIconName" type="s" access="read"/>
          <property name="ToolTip" type="(sa(iiay)ss)" access="read"/><property name="ItemIsMenu" type="b" access="read"/>
          <property name="Menu" type="o" access="read"/>
          <method name="Activate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
          <method name="SecondaryActivate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
          <method name="ContextMenu"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
          <method name="Scroll"><arg type="i" direction="in"/><arg type="s" direction="in"/></method>
          <signal name="NewIcon"/><signal name="NewToolTip"/><signal name="NewStatus"><arg type="s"/></signal>
        </interface></node>
        """;

    private const string MenuXml = """
        <node><interface name="com.canonical.dbusmenu">
          <property name="Version" type="u" access="read"/><property name="TextDirection" type="s" access="read"/>
          <property name="Status" type="s" access="read"/><property name="IconThemePath" type="as" access="read"/>
          <method name="GetLayout"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/>
            <arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/></method>
          <method name="GetGroupProperties"><arg type="ai" direction="in"/><arg type="as" direction="in"/><arg type="a(ia{sv})" direction="out"/></method>
          <method name="GetProperty"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
          <method name="Event"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="u" direction="in"/></method>
          <method name="EventGroup"><arg type="a(isvu)" direction="in"/><arg type="ai" direction="out"/></method>
          <method name="AboutToShow"><arg type="i" direction="in"/><arg type="b" direction="out"/></method>
          <method name="AboutToShowGroup"><arg type="ai" direction="in"/><arg type="ai" direction="out"/><arg type="ai" direction="out"/></method>
          <signal name="ItemsPropertiesUpdated"><arg type="a(ia{sv})"/><arg type="a(ias)"/></signal>
          <signal name="LayoutUpdated"><arg type="u"/><arg type="i"/></signal>
        </interface></node>
        """;
}

/// <summary>The tray node. It has no widget in the window.</summary>
internal sealed class TrayView(TrayEvents events, Tray tray) : GtkView<TrayProps>, IOverlay
{
    private readonly Gtk.Box nothing = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);

    public override Gtk.Widget Widget => nothing;

    public override void Update(TrayProps props, PropertyChanges changes) => tray.Show(props, events);

    public void Open()
    {
    }

    public void Close() => tray.Hide();
}
