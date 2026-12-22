// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Host;
using Xunit;

namespace Omnesis.Desktop.Shared.Tests;

public sealed class SafeLinkTests
{
    [Theory]
    [InlineData("https://example.com/tide?day=2#noon")]
    [InlineData("http://localhost:7000/portal/")]
    [InlineData("mailto:maya.reeves@example.com?subject=Tide")]
    [InlineData("tel:+15550100123")]
    [InlineData("ms-outlook://compose?to=maya.reeves@example.com")]
    [InlineData("obsidian://open?vault=Harbour")]
    public void OpensWhatPeopleFollow(string address) => Assert.Equal(address, SafeLink.Check(address));

    [Fact]
    public void GivesABrowserTheAddressThatWasChecked() =>
        Assert.Equal("https://example.com/low%20tide", SafeLink.Check("HTTPS://EXAMPLE.com/low tide"));

    [Theory]
    [InlineData("file:///etc/passwd")]
    [InlineData("FILE:///etc/passwd")]
    [InlineData(" file:///etc/passwd")]
    [InlineData("/etc/passwd")]
    [InlineData("data:text/html,hello")]
    [InlineData("javascript:alert(1)")]
    [InlineData("vbscript:msgbox")]
    [InlineData("search-ms:query=tide")]
    [InlineData("shell:startup")]
    [InlineData("smb://example.com/share")]
    [InlineData("ldap://example.com/")]
    [InlineData("ms-settings:privacy")]
    [InlineData("ms-msdt:/id")]
    [InlineData("MS-Appinstaller:?source=https://example.com/a")]
    [InlineData("ms-outlook-other:x")]
    [InlineData("https://example.com@example.org/")]
    [InlineData("https://example.com\\@example.org/")]
    [InlineData("https://maya:secret@example.com/")]
    [InlineData("example.com/tide")]
    [InlineData("obsidian://open?vault=Harbour\n--flag")]
    [InlineData("")]
    public void RefusesWhatReachesTheComputerItself(string address) => Assert.Null(SafeLink.Check(address));
}
