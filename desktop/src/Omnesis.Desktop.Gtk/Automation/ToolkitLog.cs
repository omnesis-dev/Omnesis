// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if AUTOMATION
using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace Omnesis.Desktop.Gnome.Automation;

/// <summary>Everything GTK and its libraries complain about.</summary>
internal static unsafe partial class ToolkitLog
{
    private const int Serious = (1 << 2) | (1 << 3) | (1 << 4);
    private const int HandledOutput = 1;
    private const string GLibrary = "libglib-2.0.so.0";
    private static readonly ConcurrentQueue<string> Messages = new();

    public static IReadOnlyList<string> Problems => [.. Messages];

    [LibraryImport(GLibrary, EntryPoint = "g_log_set_writer_func")]
    private static partial void SetWriter(delegate* unmanaged[Cdecl]<int, nint, nuint, nint, int> writer, nint data, nint free);

    [LibraryImport(GLibrary, EntryPoint = "g_log_writer_format_fields")]
    private static partial nint Format(int level, nint fields, nuint count, int color);

    [LibraryImport(GLibrary, EntryPoint = "g_log_writer_standard_streams")]
    private static partial int WriteStreams(int level, nint fields, nuint count, nint data);

    [LibraryImport(GLibrary, EntryPoint = "g_free")]
    private static partial void Free(nint memory);

    public static void Collect()
    {
        SetWriter(&Write, 0, 0);
        AppDomain.CurrentDomain.UnhandledException += (_, error) => Add(error.ExceptionObject.ToString()!);
        TaskScheduler.UnobservedTaskException += (_, error) => Add(error.Exception.ToString());
    }

    public static void Add(string problem) => Messages.Enqueue(problem);

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
    private static int Write(int level, nint fields, nuint count, nint data)
    {
        if ((level & Serious) == 0) return HandledOutput;
        nint text = Format(level, fields, count, 0);
        Add(Marshal.PtrToStringUTF8(text)!);
        Free(text);
        return WriteStreams(level, fields, count, data);
    }
}
#endif
