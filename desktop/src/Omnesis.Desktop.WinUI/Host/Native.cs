// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.InteropServices;
using Windows.Graphics;
using Windows.System;

namespace Omnesis.Desktop.WinUI.Host;

/// <summary>What only the older interface of Windows offers.</summary>
internal static partial class Native
{
    /// <summary>The comma of every keyboard layout, which the newer interface has no name for.</summary>
    public const VirtualKey CommaKey = (VirtualKey)0xBC;

    [LibraryImport("shell32.dll", StringMarshalling = StringMarshalling.Utf16)]
    public static partial int SetCurrentProcessExplicitAppUserModelID(string id);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static partial bool AllowSetForegroundWindow(uint process);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static partial bool SetForegroundWindow(nint window);

    [LibraryImport("user32.dll")]
    public static partial uint GetDpiForWindow(nint window);

#if AUTOMATION
    [LibraryImport("user32.dll")]
    public static partial nint GetForegroundWindow();

    /// <summary>Where the content of the window starts on the screen.</summary>
    public static unsafe PointInt32 ContentOrigin(nint window)
    {
        PointInt32 origin = default;
        ClientToScreen(window, &origin);
        return origin;
    }

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static unsafe partial bool ClientToScreen(nint window, PointInt32* point);
#endif

    /// <summary>Where the window is, or returns to when it is no longer maximized.</summary>
    public static RectInt32 RestoredPlace(nint window)
    {
        Placement placement = new() { Length = Marshal.SizeOf<Placement>() };
        GetWindowPlacement(window, ref placement);
        Rectangle place = placement.Normal;
        return new RectInt32(place.Left, place.Top, place.Right - place.Left, place.Bottom - place.Top);
    }

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GetWindowPlacement(nint window, ref Placement placement);

    [StructLayout(LayoutKind.Sequential)]
    private struct Rectangle
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Placement
    {
        public int Length;
        public int Flags;
        public int Show;
        public int MinimizedX;
        public int MinimizedY;
        public int MaximizedX;
        public int MaximizedY;
        public Rectangle Normal;
    }
}
