// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.InteropServices;
using Microsoft.Win32;
using Omnesis.Desktop.WinUI.Shell;

namespace Omnesis.Desktop.WinUI.Host;

/// <summary>The icon beside the clock with its menu, and what it says when there is no notification centre.</summary>
internal sealed partial class Tray : IDisposable
{
    private const string ClassName = "OmnesisTray";
    private const uint FromIcon = 0x8001;
    private const uint ContextMenu = 0x007B;
    private const uint Selected = 0x0400;
    private const uint KeySelected = 0x0401;
    private const uint BalloonClicked = 0x0405;
    private const uint SettingChanged = 0x001A;
    private const uint DpiChanged = 0x02E0;
    private const int LongestTooltip = 127;
    private readonly WindowProcedure procedure;
    private readonly Action open;
    private readonly nint window;
    private readonly uint taskbarCreated;
    private TrayProps? shown;
    private TrayEvents? events;
    private Action? clicked;
    private nint icon;
    private string? iconFile;
    private bool added;

    /// <param name="open">What a click does while the shared code offers nothing.</param>
    public Tray(Action open)
    {
        this.open = open;
        procedure = Handle;
        taskbarCreated = RegisterWindowMessage("TaskbarCreated");
        nint module = GetModuleHandle(null);
        nint name = Marshal.StringToHGlobalUni(ClassName);
        _ = RegisterClassEx(new WindowClass
        {
            Size = (uint)Marshal.SizeOf<WindowClass>(),
            Procedure = Marshal.GetFunctionPointerForDelegate(procedure),
            Instance = module,
            Name = name,
        });
        Marshal.FreeHGlobal(name);
        // A window for messages alone would not hear that the taskbar started again or changed its colour.
        window = CreateWindowEx(0, ClassName, "", 0, 0, 0, 0, 0, 0, 0, module, 0);
        AllowDarkMenus();
    }

    public void Show(TrayProps props, TrayEvents listener)
    {
        shown = props;
        events = listener;
        Refresh();
    }

    public void Hide()
    {
        shown = null;
        events = null;
        if (added) Shell(2, NewData(0));
        added = false;
    }

    /// <summary>Shows a message at the icon.</summary>
    public void Tell(string title, string text, Action answered)
    {
        clicked = answered;
        IconData data = NewData(0x10);
        data.InfoTitle = Shortened(title, 63);
        data.Info = Shortened(text.Length > 0 ? text : " ", 255);
        if (added) Shell(1, data);
    }

    /// <summary>Takes the message at the icon back.</summary>
    public void Silence()
    {
        clicked = null;
        // Windows removes a message that is replaced by an empty one.
        if (added) Shell(1, NewData(0x10));
    }

    public void Dispose()
    {
        Hide();
        DestroyWindow(window);
        if (icon != 0) DestroyIcon(icon);
        icon = 0;
    }

    private void Refresh()
    {
        if (shown is null) return;
        // The files are named after the colour of the ring.
        string file = Path.Combine(Folders.Assets, $"Tray{(TaskbarIsLight() ? "Dark" : "Light")}{(shown.Status.Kind is StatusKind.Attention or StatusKind.Failed ? "Attention" : "")}.ico");
        int side = GetSystemMetricsForDpi(49, GetDpiForWindow(window));
        string wanted = $"{file} {side}";
        nint before = 0;
        if (iconFile != wanted)
        {
            before = icon;
            icon = LoadImage(0, file, 1, side, side, 0x10);
            iconFile = wanted;
        }

        IconData data = NewData(0x1 | 0x2 | 0x4 | 0x80);
        data.Message = FromIcon;
        data.Icon = icon;
        data.Tooltip = Shortened(shown.Tooltip, LongestTooltip);
        if (!added)
        {
            added = Shell(0, data);
            data.Version = 4;
            Shell(4, data);
        }
        else
        {
            Shell(1, data);
        }

        if (before != 0) DestroyIcon(before);
    }

    private nint Handle(nint target, uint message, nint first, nint second)
    {
        if (message == FromIcon)
        {
            switch ((uint)(second & 0xFFFF))
            {
                case Selected or KeySelected:
                    if (events is { } listener) listener.Activate();
                    else open();
                    break;
                case ContextMenu:
                    ShowMenu((short)(first & 0xFFFF), (short)((first >> 16) & 0xFFFF));
                    break;
                case BalloonClicked:
                    clicked?.Invoke();
                    break;
            }

            return 0;
        }

        if (message == taskbarCreated)
        {
            added = false;
            Refresh();
        }
        else if (message is SettingChanged or DpiChanged)
        {
            FlushMenuThemes();
            Refresh();
        }

        return DefWindowProc(target, message, first, second);
    }

    private void ShowMenu(int x, int y)
    {
        if (shown is not { } props || events is not { } listener) return;
        nint menu = CreatePopupMenu();
        for (int index = 0; index < props.Items.Count; index++)
        {
            MenuItem item = props.Items[index];
            if (item.SectionStart == true && index > 0) AppendMenu(menu, 0x800, 0, null);
            uint flags = (item.Disabled == true ? 0x1u : 0) | (item.Checked == true ? 0x8u : 0);
            AppendMenu(menu, flags, (nuint)(index + 1), item.Title.Replace("&", "&&", StringComparison.Ordinal));
        }

        // Without this a click elsewhere would leave the menu open.
        Native.SetForegroundWindow(window);
        int chosen = TrackPopupMenuEx(menu, 0x100 | 0x2, x, y, window, 0);
        PostMessage(window, 0, 0, 0);
        DestroyMenu(menu);
        if (chosen > 0) listener.Choose(props.Items[chosen - 1].Id);
    }

    private static bool TaskbarIsLight()
    {
        using RegistryKey? colours = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
        return colours?.GetValue("SystemUsesLightTheme") is 1;
    }

    /// <summary>Lets the menu follow the theme. Windows offers this to its own programs only by number.</summary>
    private static void AllowDarkMenus()
    {
        try
        {
            _ = SetPreferredAppMode(1);
        }
        catch (EntryPointNotFoundException)
        {
            // The menu stays light.
        }
    }

    private static string Shortened(string text, int length) => text.Length <= length ? text : $"{text[..(length - 1)]}…";

    private IconData NewData(uint flags) => new()
    {
        Size = (uint)Marshal.SizeOf<IconData>(),
        Window = window,
        Id = 1,
        Flags = flags,
        Tooltip = "",
        Info = "",
        InfoTitle = "",
    };

    private static bool Shell(uint message, IconData data) => ShellNotifyIcon(message, ref data);

    private delegate nint WindowProcedure(nint window, uint message, nint first, nint second);

    [DllImport("shell32.dll", EntryPoint = "Shell_NotifyIconW", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ShellNotifyIcon(uint message, ref IconData data);

    [LibraryImport("user32.dll", EntryPoint = "RegisterClassExW")]
    private static partial ushort RegisterClassEx(in WindowClass own);

    [LibraryImport("user32.dll", EntryPoint = "CreateWindowExW", StringMarshalling = StringMarshalling.Utf16)]
    private static partial nint CreateWindowEx(uint extended, string kind, string title, uint style, int x, int y, int width, int height, nint parent, nint menu, nint instance, nint value);

    [LibraryImport("user32.dll", EntryPoint = "DefWindowProcW")]
    private static partial nint DefWindowProc(nint window, uint message, nint first, nint second);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool DestroyWindow(nint window);

    [LibraryImport("user32.dll", EntryPoint = "RegisterWindowMessageW", StringMarshalling = StringMarshalling.Utf16)]
    private static partial uint RegisterWindowMessage(string name);

    [LibraryImport("kernel32.dll", EntryPoint = "GetModuleHandleW", StringMarshalling = StringMarshalling.Utf16)]
    private static partial nint GetModuleHandle(string? name);

    [LibraryImport("user32.dll", EntryPoint = "LoadImageW", StringMarshalling = StringMarshalling.Utf16)]
    private static partial nint LoadImage(nint instance, string name, uint kind, int width, int height, uint flags);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool DestroyIcon(nint icon);

    [LibraryImport("user32.dll")]
    private static partial int GetSystemMetricsForDpi(int metric, uint dpi);

    [LibraryImport("user32.dll")]
    private static partial uint GetDpiForWindow(nint window);

    [LibraryImport("user32.dll")]
    private static partial nint CreatePopupMenu();

    [LibraryImport("user32.dll", EntryPoint = "AppendMenuW", StringMarshalling = StringMarshalling.Utf16)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool AppendMenu(nint menu, uint flags, nuint id, string? title);

    [LibraryImport("user32.dll")]
    private static partial int TrackPopupMenuEx(nint menu, uint flags, int x, int y, nint window, nint around);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool DestroyMenu(nint menu);

    [LibraryImport("user32.dll", EntryPoint = "PostMessageW")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool PostMessage(nint window, uint message, nint first, nint second);

    [LibraryImport("uxtheme.dll", EntryPoint = "#135")]
    private static partial int SetPreferredAppMode(int mode);

    [LibraryImport("uxtheme.dll", EntryPoint = "#136")]
    private static partial void FlushMenuThemes();

    [StructLayout(LayoutKind.Sequential)]
    private struct WindowClass
    {
        public uint Size;
        public uint Style;
        public nint Procedure;
        public int ClassExtra;
        public int WindowExtra;
        public nint Instance;
        public nint Icon;
        public nint Cursor;
        public nint Background;
        public nint Menu;
        public nint Name;
        public nint SmallIcon;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct IconData
    {
        public uint Size;
        public nint Window;
        public uint Id;
        public uint Flags;
        public uint Message;
        public nint Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string Tooltip;
        public uint State;
        public uint StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        public string Info;
        public uint Version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
        public string InfoTitle;
        public uint InfoFlags;
        public Guid Item;
        public nint BalloonIcon;
    }
}
