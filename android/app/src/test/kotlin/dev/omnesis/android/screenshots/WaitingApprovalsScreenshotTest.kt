// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.ui.home.PendingDecisions
import dev.omnesis.android.ui.home.WaitingApprovals
import dev.omnesis.android.ui.home.WaitingApprovalsContent
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The page that lists what waits for the owner. Invented data. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class WaitingApprovalsScreenshotTest {
    private val everyKind = WaitingApprovals(devices = 1, access = 2, decisions = PendingDecisions(3, 1, 1, 1))

    private fun capture(name: String, dark: Boolean, waiting: WaitingApprovals, fontScale: Float = 1f) =
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            CompositionLocalProvider(
                LocalInspectionMode provides true,
                LocalDensity provides Density(LocalDensity.current.density, fontScale),
            ) {
                OmnesisTheme(darkTheme = dark) { WaitingApprovalsContent(waiting) }
            }
        }

    @Test fun everyKind() {
        capture("approvals-waiting-light", dark = false, everyKind)
        capture("approvals-waiting-dark", dark = true, everyKind)
    }

    @Test fun nothing() = capture("approvals-waiting-empty", dark = true, WaitingApprovals())

    @Test fun unread() {
        val unread = WaitingApprovals(decisions = PendingDecisions(failed = true))
        capture("approvals-waiting-unread-light", dark = false, unread)
        capture("approvals-waiting-unread-dark", dark = true, unread)
        capture("approvals-waiting-some-unread-light", dark = false, everyKind.copy(failed = true))
        capture("approvals-waiting-some-unread-dark", dark = true, everyKind.copy(failed = true))
    }

    @Test fun largeText() = capture("approvals-waiting-large-text", dark = false, everyKind, fontScale = 2f)

    @Test
    @Config(qualifiers = "de-w411dp-h891dp-xxhdpi")
    fun german() = capture("approvals-waiting-german", dark = false, everyKind)
}
