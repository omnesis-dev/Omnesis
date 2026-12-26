// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.sourcesetup.SignInChallenge
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SourceHost
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.ui.sources.add.AddSourceFlow
import dev.omnesis.android.ui.sources.add.AddSourceFlowContent
import dev.omnesis.android.ui.sources.add.AddSourceFrame
import dev.omnesis.android.ui.sources.add.FakeSignInBrowser
import dev.omnesis.android.ui.sources.add.ScriptedSetupGateway
import dev.omnesis.android.ui.sources.add.SetupCatalogue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The help under a sign-in's page, with another way to sign in. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class SignInOtherWayScreenshotTest {
    @get:Rule val compose = createComposeRule()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)

    @After
    fun stop() = scope.cancel()

    @Test
    fun `another way is offered under the help, and taken`() {
        val provider = SourceOffer.Provider("example-mail", "Example Mail")
        val mail = SourceOffer("example-mail", "Example Mail", provider, hasAuthFlow = true, hosts = listOf(SourceHost("dev-studio", "Studio desktop")))
        val challenge = SignInChallenge(
            "redirect", "Sign in to Example Mail", "Choose the account to read, then allow access.",
            url = "https://accounts.example.com/authorize?state=example", via = "gateway", otherWay = listOf("example"), catchable = true,
        )
        val catalogue = SetupCatalogue(offers = listOf(mail))
        val gateway = ScriptedSetupGateway(catalogue).apply {
            records = listOf(Result.success(SignInRecord("awaiting", pendingChallenge = SignInRecord.Pending("q", challenge))))
        }
        val flow = AddSourceFlow(mail, catalogue, gateway, scope, scope, FakeSignInBrowser()).apply { start() }
        var isDark by mutableStateOf(true)
        compose.setContent {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = isDark) { AddSourceFrame(mail.name, {}) { AddSourceFlowContent(flow, null, {}, {}, {}, {}, {}) } }
            }
        }
        compose.onNodeWithText("Didn’t come back by itself?").performClick()
        for (dark in listOf(true, false)) {
            compose.runOnIdle { isDark = dark }
            compose.onRoot().captureRoboImage("src/test/roborazzi/sign_in_other_way-${if (dark) "dark" else "light"}.png")
        }
        compose.onNodeWithText("Sign in another way").performClick()
        compose.waitUntil { gateway.signInRequests.size == 2 }
        assertEquals(listOf("example"), gateway.signInRequests.last().returns.skip)
        flow.leave()
    }
}
