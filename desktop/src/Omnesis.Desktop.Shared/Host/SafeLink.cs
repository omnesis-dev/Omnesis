// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Shared.Host;

/// <summary>
/// The last check before the system opens an address. An address can come from a document somebody
/// else wrote, and the system starts whatever program claims its scheme.
/// </summary>
public static class SafeLink
{
    private const string Outlook = "ms-outlook";

    // These open files, run code or sign in to a server somebody else chose.
    private static readonly HashSet<string> Refused =
    [
        "file", "data", "javascript", "vbscript", "search", "search-ms", "shell", "smb", "ldap", "ldaps",
    ];

    /// <returns>The address to open, or null when it must not be opened.</returns>
    public static string? Check(string address)
    {
        if (!Uri.TryCreate(address, UriKind.Absolute, out Uri? link)) return null;
        // The scheme is in lower case whatever was written.
        if (Refused.Contains(link.Scheme)) return null;
        // Windows gives its own parts such schemes: settings, installers, troubleshooters.
        if (link.Scheme.StartsWith("ms-", StringComparison.Ordinal) && link.Scheme != Outlook) return null;
        // A name before the host makes one site look like another. In a mail address it is the recipient.
        if (link.UserInfo.Length > 0 && link.Scheme != Uri.UriSchemeMailto) return null;
        // A browser may read an odd web address differently, so it gets the one that was checked. Another
        // program decides what its own addresses mean and gets them as they were written.
        if (link.Scheme == Uri.UriSchemeHttps || link.Scheme == Uri.UriSchemeHttp) return link.AbsoluteUri;
        return address.Any(char.IsControl) ? null : address.Trim();
    }
}
