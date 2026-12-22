// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.InteropServices;

namespace Omnesis.Desktop.WinUI.Host;

/// <summary>The tasks behind a right click on the icon in the taskbar.</summary>
internal static class JumpList
{
    private static readonly (AppCommand Command, string Argument, string Title)[] Tasks =
    [
        (AppCommand.NewConversation, "--new-conversation", "New Conversation"),
        (AppCommand.TellOmnesis, "--tell", "Tell Omnesis"),
        (AppCommand.Find, "--find", "Search Your Library"),
    ];

    /// <summary>The command a task started the application for.</summary>
    public static AppCommand? CommandOf(string arguments)
    {
        foreach ((AppCommand command, string argument, _) in Tasks)
        {
            if (arguments.Contains(argument, StringComparison.Ordinal)) return command;
        }

        return null;
    }

    public static void Show()
    {
        ICustomDestinationList list = (ICustomDestinationList)new DestinationList();
        list.SetAppID(Program.AppId);
        Guid arrayId = typeof(IObjectArray).GUID;
        list.BeginList(out _, ref arrayId, out _);
        IObjectCollection tasks = (IObjectCollection)new EnumerableObjectCollection();
        foreach ((_, string argument, string title) in Tasks) tasks.AddObject(NewLink(argument, title));
        list.AddUserTasks((IObjectArray)tasks);
        list.CommitList();
    }

    public static void Remove() => ((ICustomDestinationList)new DestinationList()).DeleteList(Program.AppId);

    private static object NewLink(string argument, string title)
    {
        IShellLink link = (IShellLink)new ShellLink();
        link.SetPath(Environment.ProcessPath!);
        link.SetArguments(argument);
        link.SetIconLocation(Environment.ProcessPath!, 0);
        IPropertyStore properties = (IPropertyStore)link;
        PropertyKey key = new() { Format = new Guid("F29F85E0-4FF9-1068-AB91-08002B27B3D9"), Id = 2 };
        PropertyText text = new() { Kind = 31, Text = Marshal.StringToCoTaskMemUni(title) };
        try
        {
            properties.SetValue(ref key, ref text);
            properties.Commit();
        }
        finally
        {
            Marshal.FreeCoTaskMem(text.Text);
        }

        return link;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropertyKey
    {
        public Guid Format;
        public uint Id;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropertyText
    {
        public ushort Kind;
        public ushort Reserved1;
        public ushort Reserved2;
        public ushort Reserved3;
        public nint Text;
        public nint Rest;
    }

    [ComImport, Guid("77F10CF0-3DB5-4966-B520-B7C54FD35ED6")]
    private class DestinationList;

    [ComImport, Guid("2D3468C1-36A7-43B6-AC24-D3F02FD9607A")]
    private class EnumerableObjectCollection;

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink;

    [ComImport, Guid("6332DEBF-87B5-4670-90C0-5E57B408A49E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ICustomDestinationList
    {
        void SetAppID([MarshalAs(UnmanagedType.LPWStr)] string id);

        void BeginList(out uint slots, ref Guid kind, [MarshalAs(UnmanagedType.IUnknown)] out object removed);

        void AppendCategory([MarshalAs(UnmanagedType.LPWStr)] string category, IObjectArray items);

        void AppendKnownCategory(int category);

        void AddUserTasks(IObjectArray items);

        void CommitList();

        void GetRemovedDestinations(ref Guid kind, [MarshalAs(UnmanagedType.IUnknown)] out object removed);

        void DeleteList([MarshalAs(UnmanagedType.LPWStr)] string id);
    }

    [ComImport, Guid("92CA9DCD-5622-4BBA-A805-5E9F541BD8C9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IObjectArray
    {
        void GetCount(out uint count);

        void GetAt(uint index, ref Guid kind, [MarshalAs(UnmanagedType.IUnknown)] out object item);
    }

    [ComImport, Guid("5632B1A4-E38A-400A-928A-D4CD63230295"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IObjectCollection
    {
        void GetCount(out uint count);

        void GetAt(uint index, ref Guid kind, [MarshalAs(UnmanagedType.IUnknown)] out object item);

        void AddObject([MarshalAs(UnmanagedType.IUnknown)] object item);
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        void GetCount(out uint count);

        void GetAt(uint index, out PropertyKey key);

        void GetValue(ref PropertyKey key, out PropertyText value);

        void SetValue(ref PropertyKey key, ref PropertyText value);

        void Commit();
    }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLink
    {
        void GetPath(nint path, int length, nint found, uint flags);

        void GetIDList(out nint list);

        void SetIDList(nint list);

        void GetDescription(nint text, int length);

        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);

        void GetWorkingDirectory(nint folder, int length);

        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string folder);

        void GetArguments(nint arguments, int length);

        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string arguments);

        void GetHotkey(out short key);

        void SetHotkey(short key);

        void GetShowCmd(out int command);

        void SetShowCmd(int command);

        void GetIconLocation(nint path, int length, out int index);

        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);

        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);

        void Resolve(nint window, uint flags);

        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }
}
