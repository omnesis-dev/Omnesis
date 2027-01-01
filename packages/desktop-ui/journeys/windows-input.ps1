# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# The pointer, keyboard and screen of the Windows desktop it runs in, for the journeys (input.ts).
# Reads one action as JSON from each line and answers it with `ok`, `ok` and a value as JSON, or `error: …`.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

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

    [StructLayout(LayoutKind.Sequential)]
    private struct Area { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindowW(string kind, string title);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string kind, string title);

    [DllImport("user32.dll")]
    private static extern bool PostMessageW(IntPtr window, uint message, IntPtr first, IntPtr second);

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr first, IntPtr second);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);

    [DllImport("user32.dll")]
    private static extern bool AllowSetForegroundWindow(uint process);

    [DllImport("user32.dll")]
    private static extern int GetMenuItemCount(IntPtr menu);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetMenuStringW(IntPtr menu, uint item, StringBuilder text, int size, uint flags);

    [DllImport("user32.dll")]
    private static extern uint GetMenuState(IntPtr menu, uint item, uint flags);

    [DllImport("user32.dll")]
    private static extern bool GetMenuItemRect(IntPtr window, IntPtr menu, uint item, out Area area);

    [StructLayout(LayoutKind.Sequential)]
    private struct Place { public int X, Y; }

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(Place place);

    // The program whose window is at this place instead of the application's, such as the one that
    // shows notifications. Null where the application is, or while it does not run.
    public static string Cover(double x, double y)
    {
        IntPtr tray = FindWindowW("OmnesisTray", null);
        IntPtr window = WindowFromPoint(new Place { X = (int)x, Y = (int)y });
        if (tray == IntPtr.Zero || window == IntPtr.Zero) return null;
        uint application, owner;
        GetWindowThreadProcessId(tray, out application);
        GetWindowThreadProcessId(window, out owner);
        if (owner == application) return null;
        try { using (Process process = Process.GetProcessById((int)owner)) return process.ProcessName; }
        catch (ArgumentException) { return null; }
    }

    // Tells the application what the taskbar tells it when its icon is used: 0x400 for a click, 0x7B for
    // one of the right button, 0x405 for one on a message of the icon.
    public static uint TellTray(int what)
    {
        IntPtr tray = FindWindowW("OmnesisTray", null);
        if (tray == IntPtr.Zero) throw new InvalidOperationException("The application has no icon in the tray.");
        // The taskbar lets the program whose icon was clicked come to the front.
        uint process;
        GetWindowThreadProcessId(tray, out process);
        AllowSetForegroundWindow(process);
        int place = ((Height - 60) << 16) | (Width - 60);
        PostMessageW(tray, 0x8001, new IntPtr(place), new IntPtr(what));
        return process;
    }

    // The menu this process shows. Windows keeps hidden menu windows of other programs around.
    private static IntPtr FindMenu(uint owner)
    {
        for (IntPtr window = IntPtr.Zero; (window = FindWindowExW(IntPtr.Zero, window, "#32768", null)) != IntPtr.Zero;)
        {
            uint process;
            GetWindowThreadProcessId(window, out process);
            if (process == owner && IsWindowVisible(window)) return SendMessageW(window, 0x1E1, IntPtr.Zero, IntPtr.Zero);
        }
        return IntPtr.Zero;
    }

    public static IntPtr OpenTrayMenu()
    {
        // A page that takes the keyboard while it appears closes the menu again, so it is asked for more than once.
        for (int click = 0; click < 10; click++)
        {
            uint owner = TellTray(0x7B);
            for (int turn = 0; turn < 20; turn++)
            {
                Thread.Sleep(50);
                IntPtr menu = FindMenu(owner);
                if (menu != IntPtr.Zero) return menu;
            }
        }
        throw new InvalidOperationException("The menu of the icon did not open.");
    }

    public static int CountEntries(IntPtr menu) { return GetMenuItemCount(menu); }

    // Empty for a line between entries.
    public static string EntryTitle(IntPtr menu, int item)
    {
        StringBuilder text = new StringBuilder(512);
        GetMenuStringW(menu, (uint)item, text, text.Capacity, 0x400);
        return text.ToString().Replace("&&", "&");
    }

    public static bool EntryIsEnabled(IntPtr menu, int item) { return (GetMenuState(menu, (uint)item, 0x400) & 3) == 0; }

    // Whether the menu is still there and has the pointer on this entry.
    public static bool EntryIsUnderPointer(IntPtr menu, int item)
    {
        for (int turn = 0; turn < 20; turn++)
        {
            Thread.Sleep(50);
            uint state = GetMenuState(menu, (uint)item, 0x400);
            if (state != 0xFFFFFFFF && (state & 0x80) != 0) return true;
        }
        return false;
    }

    // Null once the menu is gone.
    public static int[] EntryPlace(IntPtr menu, int item)
    {
        Area area;
        if (!GetMenuItemRect(IntPtr.Zero, menu, (uint)item, out area)) return null;
        return new[] { (area.Left + area.Right) / 2, (area.Top + area.Bottom) / 2 };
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

# The entries of the open menu, without the lines between them.
function Get-Entries([IntPtr]$menu) {
  for ($at = 0; $at -lt [Desk]::CountEntries($menu); $at++) {
    $title = [Desk]::EntryTitle($menu, $at)
    if ($title) { @{ title = $title; enabled = [Desk]::EntryIsEnabled($menu, $at); at = $at } }
  }
}

# Clicks an entry of the icon's menu. A menu that closed before the click is opened again.
function Select-Entry([string]$title) {
  for ($turn = 0; $turn -lt 5; $turn++) {
    $menu = [Desk]::OpenTrayMenu()
    $entry = Get-Entries $menu | Where-Object { $_.title -ceq $title -and $_.enabled } | Select-Object -First 1
    $place = if ($entry) { [Desk]::EntryPlace($menu, $entry.at) }
    if ($place) {
      # A menu that opens under a resting pointer waits for it to move.
      [Desk]::Move($place[0] - 8, $place[1])
      Start-Sleep -Milliseconds 30
      [Desk]::Move($place[0], $place[1])
      if ([Desk]::EntryIsUnderPointer($menu, $entry.at)) {
        [Desk]::Button('left', $true)
        Start-Sleep -Milliseconds 40
        [Desk]::Button('left', $false)
        # A chosen entry closes the menu; one that stays open did not take the click.
        $closed = $false
        for ($wait = 0; $wait -lt 20 -and -not $closed; $wait++) {
          Start-Sleep -Milliseconds 50
          $closed = $null -eq [Desk]::EntryPlace($menu, $entry.at)
        }
        return ConvertTo-Json -Compress -InputObject @{ tries = $turn + 1; closed = $closed }
      }
    }
    Send-Combination @(0x1B)
    Start-Sleep -Milliseconds 200
  }
  throw "The menu offers no '$title'."
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $action = $line | ConvertFrom-Json
    $answer = 'ok'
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
      'uncover' {
        $by = [Desk]::Cover($action.x, $action.y)
        $waited = [Diagnostics.Stopwatch]::StartNew()
        if ($by) {
          # A notification stays for as long as the pointer rests on it.
          [Desk]::Move(0, 0)
          while ([Desk]::Cover($action.x, $action.y) -and $waited.ElapsedMilliseconds -lt 15000) {
            Start-Sleep -Milliseconds 100
          }
          $answer = 'ok ' + (ConvertTo-Json -Compress -InputObject @{ by = $by; ms = $waited.ElapsedMilliseconds })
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
      'brightness' {
        $picture = New-Object System.Drawing.Bitmap ([Desk]::Width), ([Desk]::Height)
        try {
          $canvas = [System.Drawing.Graphics]::FromImage($picture)
          $canvas.CopyFromScreen(0, 0, 0, 0, $picture.Size)
          $canvas.Dispose()
          $sum = 0.0
          $count = 0
          for ($x = 8; $x -lt $picture.Width; $x += 16) {
            for ($y = 8; $y -lt $picture.Height; $y += 16) {
              $sum += $picture.GetPixel($x, $y).GetBrightness()
              $count++
            }
          }
          $answer = 'ok ' + ($sum / $count).ToString([Globalization.CultureInfo]::InvariantCulture)
        }
        finally { $picture.Dispose() }
      }
      'tray-activate' { [void][Desk]::TellTray(0x400) }
      'tray-message' { [void][Desk]::TellTray(0x405) }
      'tray-menu' {
        $menu = [Desk]::OpenTrayMenu()
        $entries = @(Get-Entries $menu | ForEach-Object { @{ title = $_.title; enabled = $_.enabled } })
        Send-Combination @(0x1B)
        # The console's code page may lack a character of a title.
        $json = [regex]::Replace((ConvertTo-Json -Compress -InputObject $entries), '[^\x20-\x7e]', {
            param($found) '\u{0:x4}' -f [int][char]$found.Value
          })
        $answer = "ok $json"
      }
      'tray-choose' {
        $answer = "ok $(Select-Entry $action.title)"
      }
      default { throw "Unknown action '$($action.do)'." }
    }
    [Console]::Out.WriteLine($answer)
  }
  catch { [Console]::Out.WriteLine('error: ' + ($_.Exception.Message -replace '\s+', ' ')) }
}
