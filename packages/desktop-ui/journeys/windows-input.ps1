# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# The pointer, keyboard and screen of the Windows desktop it runs in, for the journeys (input.ts).
# Reads one action as JSON from each line and answers it with `ok` or `error: …`.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class Desk
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Mouse { public int X, Y; public int Data; public uint Flags, Time; public IntPtr Extra; }

    [StructLayout(LayoutKind.Sequential)]
    private struct Key { public ushort Code, Scan; public uint Flags, Time; public IntPtr Extra; }

    [StructLayout(LayoutKind.Explicit)]
    private struct Either { [FieldOffset(0)] public Mouse Mouse; [FieldOffset(0)] public Key Key; }

    [StructLayout(LayoutKind.Sequential)]
    private struct Input { public uint Kind; public Either What; }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, Input[] inputs, int size);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern short VkKeyScanW(char character);

    [DllImport("user32.dll")]
    private static extern uint MapVirtualKeyW(uint code, uint kind);

    public static int Width { get { return GetSystemMetrics(0); } }

    public static int Height { get { return GetSystemMetrics(1); } }

    // Coordinates are the screen's own pixels at every scale.
    public static void UsePixels() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }

    public static void Move(double x, double y)
    {
        if (x < 0 || y < 0 || x >= Width || y >= Height) throw new ArgumentException("(" + x + ", " + y + ") is outside the screen.");
        Point((int)((x + 0.5) * 65536 / Width), (int)((y + 0.5) * 65536 / Height), 0, 0x8001);
    }

    public static void Button(string name, bool down)
    {
        uint flag = name == "left" ? 0x2u : name == "right" ? 0x8u : 0x20u;
        Point(0, 0, 0, down ? flag : flag << 1);
    }

    public static void Wheel(bool down) { Point(0, 0, down ? -120 : 120, 0x800); }

    // The key for a character on this keyboard, with 0x100 for Shift, or -1.
    public static int KeyFor(char character) { return VkKeyScanW(character); }

    public static void Press(int code, bool down)
    {
        // The arrows and their neighbours share scan codes with the number pad.
        bool extended = (code >= 0x21 && code <= 0x2E) || code == 0x5B;
        Input input = new Input { Kind = 1 };
        input.What.Key = new Key { Code = (ushort)code, Scan = (ushort)MapVirtualKeyW((uint)code, 0), Flags = (extended ? 1u : 0u) | (down ? 0u : 2u) };
        Send(input);
    }

    private static void Point(int x, int y, int data, uint flags)
    {
        Input input = new Input { Kind = 0 };
        input.What.Mouse = new Mouse { X = x, Y = y, Data = data, Flags = flags };
        Send(input);
    }

    private static void Send(Input input)
    {
        if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Input))) != 1) throw new Win32Exception();
    }
}
'@
[Desk]::UsePixels()

$named = @{
  Return = 0x0D; Escape = 0x1B; Tab = 0x09; BackSpace = 0x08; Delete = 0x2E; space = 0x20
  Left = 0x25; Up = 0x26; Right = 0x27; Down = 0x28; Home = 0x24; End = 0x23; Page_Up = 0x21; Page_Down = 0x22
  ctrl = 0x11; shift = 0x10; alt = 0x12; super = 0x5B
}
1..12 | ForEach-Object { $named["F$_"] = 0x6F + $_ }
$signs = @{ comma = ','; period = '.'; slash = '/'; minus = '-'; equal = '=' }

function Get-Keys([string]$character) {
  $key = [Desk]::KeyFor($character[0])
  if ($key -lt 0) { throw "This keyboard has no key for '$character'." }
  if ($key -band 0x600) { throw "'$character' needs more than Shift on this keyboard." }
  if ($key -band 0x100) { 0x10 }
  $key -band 0xFF
}

function Send-Combination([int[]]$keys) {
  foreach ($key in $keys) { [Desk]::Press($key, $true) }
  Start-Sleep -Milliseconds 15
  for ($at = $keys.Count - 1; $at -ge 0; $at--) { [Desk]::Press($keys[$at], $false) }
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $action = $line | ConvertFrom-Json
    switch ($action.do) {
      'click' {
        [Desk]::Move($action.x, $action.y)
        Start-Sleep -Milliseconds 50
        for ($turn = 0; $turn -lt $action.count; $turn++) {
          [Desk]::Button($action.button, $true)
          Start-Sleep -Milliseconds 40
          [Desk]::Button($action.button, $false)
          Start-Sleep -Milliseconds 60
        }
      }
      'scroll' {
        [Desk]::Move($action.x, $action.y)
        Start-Sleep -Milliseconds 50
        for ($turn = 0; $turn -lt [Math]::Abs($action.turns); $turn++) {
          [Desk]::Wheel($action.turns -gt 0)
          Start-Sleep -Milliseconds 30
        }
      }
      'type' {
        foreach ($character in $action.text.ToCharArray()) {
          Send-Combination @(Get-Keys $character)
          Start-Sleep -Milliseconds 15
        }
      }
      'press' {
        Send-Combination @($action.keys.Split('+') | ForEach-Object {
            if ($named.ContainsKey($_)) { $named[$_] }
            elseif ($signs.ContainsKey($_)) { Get-Keys $signs[$_] }
            elseif ($_.Length -eq 1) { Get-Keys $_ }
            else { throw "No key is called '$_'." }
          })
      }
      'screenshot' {
        $picture = New-Object System.Drawing.Bitmap ([Desk]::Width), ([Desk]::Height)
        try {
          $canvas = [System.Drawing.Graphics]::FromImage($picture)
          $canvas.CopyFromScreen(0, 0, 0, 0, $picture.Size)
          $canvas.Dispose()
          $picture.Save($action.path, [System.Drawing.Imaging.ImageFormat]::Png)
        }
        finally { $picture.Dispose() }
      }
      default { throw "Unknown action '$($action.do)'." }
    }
    [Console]::Out.WriteLine('ok')
  }
  catch { [Console]::Out.WriteLine('error: ' + ($_.Exception.Message -replace '\s+', ' ')) }
}
