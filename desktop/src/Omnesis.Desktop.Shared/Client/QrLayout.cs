// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Shared.Client;

/// <summary>How large a code is drawn, so that a camera reads it from an ordinary distance.</summary>
public static class QrLayout
{
    /// <summary>The empty modules a reader needs around a code.</summary>
    public const int QuietZone = 4;

    private const int SmallestSide = 220;

    /// <summary>The side of a code and its quiet zone, a whole number of units for each module.</summary>
    public static int Side(int modules)
    {
        int across = modules + (2 * QuietZone);
        return across * (int)Math.Ceiling((double)SmallestSide / across);
    }
}
