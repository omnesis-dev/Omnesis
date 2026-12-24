// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;

namespace Omnesis.Desktop.Gnome.Host;

/// <summary>
/// Offers to ask Omnesis from the search of GNOME Shell. The shell starts this without the
/// application, so typing in the overview neither opens the interface nor waits for it.
/// </summary>
internal sealed class SearchProvider : IBusObject
{
    public const string Argument = "--search-provider";
    private const string Name = $"{Program.AppId}.SearchProvider";
    private const string ObjectPath = "/dev/omnesis/Omnesis/SearchProvider";
    private const string Interface = "org.gnome.Shell.SearchProvider2";

    // One or two letters are the start of an application's name, not of a question.
    private const int ShortestQuestion = 3;
    private static readonly TimeSpan IdleTime = TimeSpan.FromSeconds(60);
    private readonly Gio.DBusConnection connection;
    private readonly GLib.MainLoop loop = GLib.MainLoop.New(null, false);
    private Action? pendingExit;

    private SearchProvider(Gio.DBusConnection connection) => this.connection = connection;

    public static int Run()
    {
        Gio.Module.Initialize();
        Gio.DBusConnection connection = Gio.Functions.BusGetSync(Gio.BusType.Session, null);
        SearchProvider provider = new(connection);
        Bus.Register(connection, ObjectPath, Interface, Xml, provider);
        connection.CallSync(
            "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName",
            Bus.Value($"('{Name}', uint32 4)"), null, Gio.DBusCallFlags.None, -1, null);
        provider.WaitForMore();
        provider.loop.Run();
        return 0;
    }

    public string? Call(string method, GLib.Variant parameters)
    {
        WaitForMore();
        switch (method)
        {
            case "GetInitialResultSet":
                return Results(Question(parameters.GetChildValue(0)));
            case "GetSubsearchResultSet":
                return Results(Question(parameters.GetChildValue(1)));
            case "GetResultMetas":
                return $"(@aa{{sv}} [{string.Join(", ", Strings(parameters.GetChildValue(0)).Select(Description))}],)";
            case "ActivateResult":
                Ask(parameters.GetChildValue(0).GetString(out _), parameters.GetChildValue(2).GetUint32());
                return null;
            case "LaunchSearch":
                Ask(Question(parameters.GetChildValue(0)), parameters.GetChildValue(1).GetUint32());
                return null;
            default:
                throw new NotSupportedException(method);
        }
    }

    public string Property(string name) => throw new NotSupportedException(name);

    // The question is the identifier of its result, so nothing has to be remembered.
    private static string Results(string question) => question.Length < ShortestQuestion ? "(@as [],)" : $"([{Bus.Quote(question)}],)";

    private static string Description(string question) =>
        $"@a{{sv}} {{'id': <{Bus.Quote(question)}>, 'name': <'Ask Omnesis'>, 'description': <{Bus.Quote(question)}>, 'gicon': <'{Program.AppId}'>}}";

    private static string Question(GLib.Variant terms) => string.Join(' ', Strings(terms)).Trim();

    private static IEnumerable<string> Strings(GLib.Variant list) =>
        Enumerable.Range(0, (int)list.NChildren()).Select(index => list.GetChildValue((nuint)index).GetString(out _));

    private void Ask(string question, uint time)
    {
        // The time of the click lets the window come to the front.
        string startup = $"{{'desktop-startup-id': <'_TIME{time}'>}}";
        connection.CallSync(
            Program.AppId, Program.ObjectPath, "org.freedesktop.Application", "ActivateAction",
            Bus.Value($"('ask', [<{Bus.Quote(question)}>], {startup})"), null, Gio.DBusCallFlags.None, 10_000, null);
    }

    private void WaitForMore()
    {
        pendingExit?.Invoke();
        pendingExit = MainLoop.After(IdleTime, loop.Quit);
    }

    private const string Xml = """
        <node><interface name="org.gnome.Shell.SearchProvider2">
          <method name="GetInitialResultSet"><arg type="as" direction="in"/><arg type="as" direction="out"/></method>
          <method name="GetSubsearchResultSet"><arg type="as" direction="in"/><arg type="as" direction="in"/><arg type="as" direction="out"/></method>
          <method name="GetResultMetas"><arg type="as" direction="in"/><arg type="aa{sv}" direction="out"/></method>
          <method name="ActivateResult"><arg type="s" direction="in"/><arg type="as" direction="in"/><arg type="u" direction="in"/></method>
          <method name="LaunchSearch"><arg type="as" direction="in"/><arg type="u" direction="in"/></method>
        </interface></node>
        """;
}
