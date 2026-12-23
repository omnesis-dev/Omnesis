// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation

/// A volume with room to spare, so code-copy tests never depend on the test host's free disk space.
let ampleSpace: DesktopVolumeCapacity.Probe = { _ in 1 << 40 }
