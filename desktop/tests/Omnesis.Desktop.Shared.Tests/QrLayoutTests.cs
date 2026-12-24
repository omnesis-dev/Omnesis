// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Shared.Client;
using Xunit;

namespace Omnesis.Desktop.Shared.Tests;

public class QrLayoutTests
{
    [Theory]
    [InlineData(21)]
    [InlineData(53)]
    [InlineData(77)]
    public void EveryModuleIsAWholeNumberOfUnits(int modules)
    {
        int side = QrLayout.Side(modules);
        Assert.Equal(0, side % (modules + (2 * QrLayout.QuietZone)));
        Assert.InRange(side, 220, 330);
    }
}
