// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.CompilerServices;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

[Collection(Toolkit.Name)]
public sealed class ReleaseGuardTests
{
    private const int Rounds = 60;
    private const int Objects = 200;
    private const int Handlers = 50;
    private static int released;

    [Fact]
    public void Releases_objects_with_signal_handlers_while_the_main_loop_runs()
    {
        // Without the guard GLib ends the whole process here, usually within the first rounds.
        for (int round = 1; round <= Rounds; round++)
        {
            LeaveBehind();
            GC.Collect();
            int enough = (round - 1) * Objects;
            Assert.True(SpinWait.SpinUntil(() => TurnMainLoop() >= enough, TimeSpan.FromSeconds(20)), $"Only {released} of {enough} objects were released.");
            for (int turn = 0; turn < 200; turn++) TurnMainLoop();
        }
    }

    private static int TurnMainLoop()
    {
        GLib.MainContext.Default().Iteration(false);
        return Volatile.Read(ref released);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void LeaveBehind()
    {
        for (int index = 0; index < Objects; index++)
        {
            Gtk.Adjustment unused = Gtk.Adjustment.New(0, 0, 1, 0, 0, 0);
            for (int handler = 0; handler < Handlers; handler++)
            {
                // A handler of its own each time: the same one would be connected again, not added.
                int number = handler;
                unused.OnValueChanged += (_, _) => _ = number;
            }

            _ = new Released();
        }
    }

    /// <summary>Is finalized among the native handles of the same collection.</summary>
    private sealed class Released : System.Runtime.ConstrainedExecution.CriticalFinalizerObject
    {
        ~Released() => Interlocked.Increment(ref released);
    }
}
