// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Gnome.Application;

/// <summary>
/// Holds the main loop still while the garbage collector's thread gives native objects back.
/// </summary>
/// <remarks>
/// GirCore releases the signal handlers of a collected object on the collector's thread, right
/// after it asked the main loop to let go of the object itself. When both happen at the same
/// moment, GLib finds a handler gone that it was about to remove, and ends the application
/// (`invalid_closure_notify: assertion failed: (handler != NULL)`).
///
/// .NET runs the ordinary finalizers of a collection before those that release native handles.
/// So each collection finds a <see cref="Sentinel"/>, whose finalizer stops the main loop first.
/// </remarks>
internal static class ReleaseGuard
{
    private static readonly Lock State = new();
    private static readonly GLib.SourceFunc Hold = HoldMainLoop;
    private static readonly SemaphoreSlim Holding = new(0);
    private static bool started;
    private static bool held;
    private static bool collectedAgain;

    /// <summary>To be called by the thread that runs the main loop.</summary>
    public static void Start()
    {
        if (started) return;
        started = true;
        _ = new Sentinel();
    }

    private static bool HoldMainLoop()
    {
        Holding.Release();
        while (true)
        {
            GC.WaitForPendingFinalizers();
            lock (State)
            {
                if (!collectedAgain)
                {
                    held = false;
                    return false;
                }

                collectedAgain = false;
            }
        }
    }

    private sealed class Sentinel
    {
        ~Sentinel()
        {
            // For the next collection, which may happen while this one is dealt with.
            _ = new Sentinel();
            lock (State)
            {
                if (held)
                {
                    collectedAgain = true;
                    return;
                }

                held = true;
            }

            GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_HIGH, Hold);
            Holding.Wait();
        }
    }
}
