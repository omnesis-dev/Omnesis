// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Shared.Protocol;

/// <summary>
/// The text of a field the user types in, as the field and the shared code last agreed on it.
/// </summary>
/// <remarks>
/// A text box can report a key a little after it shows it, so the shared code's answer to an earlier
/// key may arrive while the box already shows a later one that it has not reported yet. Comparing the
/// box with that answer would put the earlier text back and lose the later key. The box is written
/// only when the shared code says something other than what was last agreed, which it does when it
/// changes the text itself or refuses an edit.
/// </remarks>
public sealed class TypedText
{
    /// <summary>What the field and the shared code last agreed the text is.</summary>
    public string Agreed { get; private set; } = "";

    /// <summary>The text to put in the box for the value the shared code sent, or null to leave the box alone.</summary>
    public string? Show(string value, string inBox)
    {
        if (value == Agreed) return null;
        Agreed = value;
        return value == inBox ? null : value;
    }

    /// <summary>Whether the box holds text the shared code has not been told; it is agreed from then on.</summary>
    public bool Take(string inBox)
    {
        if (inBox == Agreed) return false;
        Agreed = inBox;
        return true;
    }
}
