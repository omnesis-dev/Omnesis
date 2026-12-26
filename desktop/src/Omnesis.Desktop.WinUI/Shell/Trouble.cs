// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.WinUI.Shell;

/// <summary>Everything that went wrong without ending the application, for its error stream and the journey suite.</summary>
internal static class Trouble
{
    private static readonly List<string> Found = [];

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
            // XAML hands an error of its own on as a bare number, without the call it came from.
            if (failure.Exception?.StackTrace is null) problem = $"{problem}\n{DateTime.UtcNow:HH:mm:ss.fff}\n{Environment.StackTrace}";
#endif
            Report(problem);
        };
        AppDomain.CurrentDomain.UnhandledException += (_, failure) => Report($"{failure.ExceptionObject}");
        TaskScheduler.UnobservedTaskException += (_, failure) => Report($"{failure.Exception}");
    }

    public static void Report(string problem)
    {
        lock (Found) Found.Add(problem);
        Console.Error.WriteLine(problem);
    }
}
