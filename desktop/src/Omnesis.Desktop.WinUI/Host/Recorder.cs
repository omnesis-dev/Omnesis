// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.InteropServices;
using Omnesis.Desktop.Shared.Client;
using Windows.Security.Authorization.AppCapabilityAccess;

namespace Omnesis.Desktop.WinUI.Host;

/// <summary>Records the microphone chosen in the settings of Windows.</summary>
/// <param name="post">Runs work on the interface thread, because sound arrives on another.</param>
internal sealed partial class Recorder(Action<double> level, Action<string> failed, Action<Action> post)
{
    // Every tenth of a second, which is often enough for a moving bar.
    private const int ChunkLength = Sound.SampleRate * 2 / 10;
    private const int Chunks = 4;
    private const uint DefaultDevice = uint.MaxValue;
    private const uint CallsEvent = 0x50000;
    private const uint Done = 1;
    // Less than half a second is a slip of the finger, not a note.
    private const int ShortestNote = Sound.SampleRate;
    private static readonly TimeSpan Silence = TimeSpan.FromSeconds(3);
    private Session? session;

    public void Start(string path)
    {
        if (session is { Ended: false }) throw new InvalidOperationException("A recording is already under way.");
        // Nobody asked for the recording that ended by itself.
        _ = Discard();
        Session next = new();
        Format format = new() { Kind = 1, Channels = 1, Rate = Sound.SampleRate, BytesPerSecond = Sound.SampleRate * 2, Block = 2, Bits = 16 };
        uint problem = WaveInOpen(out next.Device, DefaultDevice, format, next.Filled.SafeWaitHandle.DangerousGetHandle(), 0, CallsEvent);
        if (problem != 0)
        {
            next.Filled.Dispose();
            throw new InvalidOperationException(ReasonNotToStart());
        }

        session = next;
        next.Path = path;
        next.Result = Task.Factory.StartNew(() => Keep(next), TaskCreationOptions.LongRunning);
    }

    /// <summary>Ends the recording, or takes the one that ended by itself.</summary>
    /// <returns>The path of the recording, or null when it is too short to be one.</returns>
    public async Task<string?> Stop()
    {
        if (session is not { } current) throw new InvalidOperationException("Nothing is being recorded.");
        session = null;
        if (await End(current) >= ShortestNote) return current.Path;
        Delete(current.Path);
        return null;
    }

    /// <summary>Ends a recording nobody asks for any more, and keeps nothing of it.</summary>
    public async Task Discard()
    {
        if (session is not { } current) return;
        session = null;
        await End(current);
        Delete(current.Path);
    }

    /// <remarks>Windows answers a forbidden microphone, a broken one and one just unplugged with the same unspecified error.</remarks>
    private static string ReasonNotToStart()
    {
        if (AppCapability.Create("microphone").CheckAccess() is AppCapabilityAccessStatus.DeniedByUser or AppCapabilityAccessStatus.DeniedBySystem)
        {
            return "Windows does not let applications use the microphone. Allow it in Settings, under Privacy & security.";
        }

        return WaveInGetNumDevs() == 0
            ? "No microphone is connected."
            : "The microphone could not be started. Check that it is connected and that no other application is using it.";
    }

    private static async Task<int> End(Session session)
    {
        session.Ending = true;
        session.Filled.Set();
        int length = await session.Result;
        session.Filled.Dispose();
        return length;
    }

    private static void Delete(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // The scratch folder is removed with whatever is left in it.
            Console.Error.WriteLine(error.Message);
        }
    }

    /// <returns>How many bytes of sound the file holds.</returns>
    private int Keep(Session own)
    {
        int length = 0;
        string? problem;
        try
        {
            problem = Record(own, ref length) ? null : "The microphone stopped.";
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // The disk is full, for example. The file has no valid header then.
            length = 0;
            problem = error.Message;
        }

        if (problem is not null)
        {
            post(() =>
            {
                own.Ended = true;
                if (session == own) failed(problem);
            });
        }

        return length;
    }

    /// <returns>Whether it went on until somebody ended it.</returns>
    private unsafe bool Record(Session own, ref int total)
    {
        int size = sizeof(Header);
        byte* memory = (byte*)NativeMemory.AllocZeroed((nuint)(Chunks * (size + ChunkLength)));
        int length = 0;
        bool silent = false;
        try
        {
            using FileStream file = File.Create(own.Path);
            file.Write(Sound.Header(0));
            for (int index = 0; index < Chunks; index++)
            {
                Header* header = HeaderAt(index);
                header->Data = (byte*)header + size;
                header->Length = ChunkLength;
                _ = WaveInPrepareHeader(own.Device, header, (uint)size);
                _ = WaveInAddBuffer(own.Device, header, (uint)size);
            }

            _ = WaveInStart(own.Device);
            int next = 0;
            while (!own.Ending)
            {
                if (!own.Filled.WaitOne(Silence))
                {
                    // A microphone that is unplugged says nothing at all.
                    silent = true;
                    break;
                }

                while (!own.Ending && Take(file)) _ = WaveInAddBuffer(own.Device, HeaderAt(next == 0 ? Chunks - 1 : next - 1), (uint)size);
            }

            // Hands back every chunk, the last one partly filled.
            _ = WaveInReset(own.Device);
            for (int index = 0; index < Chunks && Take(file); index++)
            {
            }

            file.Position = 0;
            file.Write(Sound.Header(length));
            for (int index = 0; index < Chunks; index++) _ = WaveInUnprepareHeader(own.Device, HeaderAt(index), (uint)size);

            bool Take(FileStream target)
            {
                Header* header = HeaderAt(next);
                if ((header->Flags & Done) == 0) return false;
                ReadOnlySpan<byte> sound = new(header->Data, (int)header->Recorded);
                target.Write(sound);
                length += sound.Length;
                header->Flags &= ~Done;
                next = (next + 1) % Chunks;
                if (sound.Length == 0) return true;
                double loudness = Sound.Level(sound);
                post(() =>
                {
                    if (session == own) level(loudness);
                });
                return true;
            }
        }
        finally
        {
            _ = WaveInClose(own.Device);
            NativeMemory.Free(memory);
        }

        total = length;
        return !silent;

        Header* HeaderAt(int index) => (Header*)(memory + (index * (size + ChunkLength)));
    }

    [LibraryImport("winmm.dll", EntryPoint = "waveInGetNumDevs")]
    private static partial uint WaveInGetNumDevs();

    [LibraryImport("winmm.dll", EntryPoint = "waveInOpen")]
    private static partial uint WaveInOpen(out nint device, uint number, in Format format, nint callback, nint instance, uint flags);

    [LibraryImport("winmm.dll", EntryPoint = "waveInPrepareHeader")]
    private static unsafe partial uint WaveInPrepareHeader(nint device, Header* header, uint size);

    [LibraryImport("winmm.dll", EntryPoint = "waveInUnprepareHeader")]
    private static unsafe partial uint WaveInUnprepareHeader(nint device, Header* header, uint size);

    [LibraryImport("winmm.dll", EntryPoint = "waveInAddBuffer")]
    private static unsafe partial uint WaveInAddBuffer(nint device, Header* header, uint size);

    [LibraryImport("winmm.dll", EntryPoint = "waveInStart")]
    private static partial uint WaveInStart(nint device);

    [LibraryImport("winmm.dll", EntryPoint = "waveInReset")]
    private static partial uint WaveInReset(nint device);

    [LibraryImport("winmm.dll", EntryPoint = "waveInClose")]
    private static partial uint WaveInClose(nint device);

    private sealed class Session
    {
        public nint Device;
        public volatile bool Ending;
        public Task<int> Result = null!;
        public string Path = "";

        /// <summary>It stopped by itself and waits to be taken. Used from the interface thread only.</summary>
        public bool Ended;

        public AutoResetEvent Filled { get; } = new(false);
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct Format
    {
        public ushort Kind;
        public ushort Channels;
        public uint Rate;
        public uint BytesPerSecond;
        public ushort Block;
        public ushort Bits;
        public ushort Extra;
    }

    [StructLayout(LayoutKind.Sequential)]
    private unsafe struct Header
    {
        public byte* Data;
        public uint Length;
        public uint Recorded;
        public nint User;
        public uint Flags;
        public uint Loops;
        public nint Next;
        public nint Reserved;
    }
}
