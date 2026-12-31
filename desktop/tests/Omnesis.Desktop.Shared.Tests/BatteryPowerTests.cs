// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Host;
using Xunit;

namespace Omnesis.Desktop.Shared.Tests;

public sealed class BatteryPowerTests
{
    private static BatteryPower.Supply Battery(string? status) => new("Battery", null, status, null);
    private static BatteryPower.Supply Adapter(string online, string type = "Mains") => new(type, null, null, online);

    [Theory]
    [InlineData("Discharging", "0", true)]
    [InlineData("Discharging", "1", false)]
    [InlineData("Charging", "1", false)]
    [InlineData("Not charging", "1", false)]
    [InlineData("Full", "0", false)]
    [InlineData("Unknown", "0", null)]
    [InlineData(null, "0", null)]
    public void ReadsTheBatteryAndTheAdapterOfLinux(string? status, string online, bool? expected) =>
        Assert.Equal(expected, BatteryPower.InUse([Adapter(online), Battery(status)]));

    [Fact]
    public void ReadsABatteryWithoutAnAdapter() => Assert.True(BatteryPower.InUse([Battery("Discharging")]));

    [Fact]
    public void ReadsAChargerOnUsb() =>
        Assert.False(BatteryPower.InUse([Adapter("0"), Adapter("1", "USB"), Battery("Discharging")]));

    [Fact]
    public void ReadsTheOneOfTwoBatteriesThatIsUsed() =>
        Assert.True(BatteryPower.InUse([Adapter("0"), Battery("Not charging"), Battery("Discharging")]));

    [Fact]
    public void TakesAMouseForNoBattery()
    {
        BatteryPower.Supply mouse = new("Battery", "Device", "Discharging", null);
        Assert.False(mouse.PowersTheComputer);
        Assert.False(BatteryPower.InUse([mouse]));
    }

    [Theory]
    [InlineData(0, true)]
    [InlineData(1, false)]
    [InlineData(255, null)]
    public void ReadsTheLineOfWindows(byte line, bool? expected) => Assert.Equal(expected, BatteryPower.InUse(line));
}
