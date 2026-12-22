// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;

namespace Omnesis.Desktop.Gnome.Host;

/// <summary>What an object on the bus does. Values are written in GVariant's text format.</summary>
internal interface IBusObject
{
    /// <returns>The answer as a tuple, or null for a method that has none.</returns>
    /// <exception cref="NotSupportedException">The object has no such method.</exception>
    string? Call(string method, GLib.Variant parameters);

    string Property(string name);
}

/// <summary>
/// Puts objects on the session bus. The bindings only offer the variant of this function that takes
/// closures, which cannot tell the caller's method apart from their own.
/// </summary>
internal static unsafe partial class Bus
{
    private const string Gio = "libgio-2.0.so.0";
    private const string GLibrary = "libglib-2.0.so.0";
    private static readonly Dictionary<nint, IBusObject> Objects = [];
    private static nint nextObject;

    [StructLayout(LayoutKind.Sequential)]
    private struct InterfaceTable
    {
        public delegate* unmanaged[Cdecl]<nint, nint, nint, nint, nint, nint, nint, nint, void> Call;
        public delegate* unmanaged[Cdecl]<nint, nint, nint, nint, nint, nint*, nint, nint> Get;
        public nint Set;
        public fixed long Padding[8];
    }

    [LibraryImport(Gio, EntryPoint = "g_dbus_node_info_new_for_xml", StringMarshalling = StringMarshalling.Utf8)]
    private static partial nint ParseNode(string xml, nint error);

    [LibraryImport(Gio, EntryPoint = "g_dbus_node_info_lookup_interface", StringMarshalling = StringMarshalling.Utf8)]
    private static partial nint FindInterface(nint node, string name);

    [LibraryImport(Gio, EntryPoint = "g_dbus_connection_register_object", StringMarshalling = StringMarshalling.Utf8)]
    private static partial uint RegisterObject(
        nint connection, string path, nint description, InterfaceTable* table, nint data, nint free, nint error);

    [LibraryImport(Gio, EntryPoint = "g_dbus_method_invocation_return_value")]
    private static partial void ReturnValue(nint invocation, nint value);

    [LibraryImport(Gio, EntryPoint = "g_dbus_method_invocation_return_dbus_error", StringMarshalling = StringMarshalling.Utf8)]
    private static partial void ReturnError(nint invocation, string name, string message);

    [LibraryImport(GLibrary, EntryPoint = "g_variant_parse", StringMarshalling = StringMarshalling.Utf8)]
    private static partial nint ParseVariant(nint type, string text, nint limit, nint end, nint error);

    [LibraryImport(GLibrary, EntryPoint = "g_variant_ref")]
    private static partial nint RefVariant(nint value);

    // GIO reads the table for as long as the object is registered.
    private static readonly InterfaceTable* Table = NewTable();

    public static uint Register(Gio.DBusConnection connection, string path, string interfaceName, string xml, IBusObject target)
    {
        nint description = FindInterface(ParseNode(xml, 0), interfaceName);
        if (description == 0) throw new InvalidOperationException($"{interfaceName} is not described.");
        nint data = ++nextObject;
        Objects[data] = target;
        uint id = RegisterObject(connection.Handle.DangerousGetHandle(), path, description, Table, data, 0, 0);
        return id != 0 ? id : throw new InvalidOperationException($"{path} is taken.");
    }

    public static GLib.Variant Value(string text) => GLib.Variant.Parse(null, text, null, null);

    /// <summary>A string for the text format.</summary>
    public static string Quote(string text)
    {
        StringBuilder quoted = new("'");
        foreach (char character in text)
        {
            quoted.Append(character switch
            {
                '\'' => "\\'",
                '\\' => "\\\\",
                '\n' => "\\n",
                < ' ' => " ",
                _ => character.ToString(),
            });
        }

        return quoted.Append('\'').ToString();
    }

    private static InterfaceTable* NewTable()
    {
        InterfaceTable* table = (InterfaceTable*)NativeMemory.AllocZeroed((nuint)sizeof(InterfaceTable));
        table->Call = &Called;
        table->Get = &Asked;
        return table;
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
    private static void Called(nint connection, nint sender, nint path, nint interfaceName, nint method, nint parameters, nint invocation, nint data)
    {
        string name = Marshal.PtrToStringUTF8(method)!;
        try
        {
            using GLib.Variant arguments = new(new GLib.Internal.VariantOwnedHandle(RefVariant(parameters)));
            string? answer = Objects[data].Call(name, arguments);
            ReturnValue(invocation, answer is null ? 0 : Parse(answer));
        }
        catch (Exception error)
        {
            // Nothing above this frame can handle it: the caller is GLib.
            string kind = error is NotSupportedException ? "org.freedesktop.DBus.Error.UnknownMethod" : "org.freedesktop.DBus.Error.Failed";
            ReturnError(invocation, kind, error.Message);
        }
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
    private static nint Asked(nint connection, nint sender, nint path, nint interfaceName, nint property, nint* error, nint data)
    {
        try
        {
            return Parse(Objects[data].Property(Marshal.PtrToStringUTF8(property)!));
        }
        catch (Exception problem)
        {
            Console.Error.WriteLine(problem);
            return 0;
        }
    }

    private static nint Parse(string text)
    {
        nint value = ParseVariant(0, text, 0, 0, 0);
        return value != 0 ? value : throw new FormatException($"Not a value: {text}");
    }
}
