// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if AUTOMATION
using System.Runtime.InteropServices;
#endif

namespace Omnesis.Desktop.WinUI.Shell;

/// <summary>Everything that went wrong without ending the application, for its error stream and the journey suite.</summary>
internal static class Trouble
{
    private static readonly List<string> Found = [];

#if AUTOMATION
    /// <summary>The last exception of this thread. XAML hands one on as a bare number, without the place it came from.</summary>
    [ThreadStatic]
    private static string? origin;
#endif

    public static IReadOnlyList<string> Problems
    {
        get
        {
            lock (Found) return [.. Found];
        }
    }

    public static void Watch(App application)
    {
        application.DebugSettings.IsBindingTracingEnabled = true;
        application.DebugSettings.BindingFailed += (_, failure) => Report(failure.Message);
        application.DebugSettings.IsXamlResourceReferenceTracingEnabled = true;
        application.DebugSettings.XamlResourceReferenceFailed += (_, failure) => Report(failure.Message);
        application.UnhandledException += (_, failure) =>
        {
            // One control that fails is no reason to take the window away. The shared code holds the state.
            failure.Handled = true;
            string problem = failure.Exception?.ToString() ?? failure.Message;
#if AUTOMATION
            if (failure.Exception is COMException) problem = $"{problem}\nAfter {origin ?? "no other exception"}";
#endif
            Report(problem);
        };
#if AUTOMATION
        AppDomain.CurrentDomain.FirstChanceException += (_, thrown) =>
        {
            if (thrown.Exception is not COMException) origin = $"{thrown.Exception.GetType()}: {thrown.Exception.Message}\n{Environment.StackTrace}";
        };
#endif
        AppDomain.CurrentDomain.UnhandledException += (_, failure) => Report($"{failure.ExceptionObject}");
        TaskScheduler.UnobservedTaskException += (_, failure) => Report($"{failure.Exception}");
    }

    public static void Report(string problem)
    {
        lock (Found) Found.Add(problem);
        Console.Error.WriteLine(problem);
    }
}
