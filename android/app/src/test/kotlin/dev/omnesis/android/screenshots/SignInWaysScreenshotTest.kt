// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.sourcesetup.SignInChallenge
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInWay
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
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The ways a sign-in can come back, as a list under its page. Every source, address and device is invented. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class SignInWaysScreenshotTest {
    @get:Rule val compose = createComposeRule()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    private val mail = SourceOffer(
        "example-mail", "Example Mail", SourceOffer.Provider("example-mail", "Example Mail"),
        hasAuthFlow = true, hosts = listOf(SourceHost("dev-studio", "Studio desktop")),
    )
    private val gateway = ScriptedSetupGateway(SetupCatalogue(offers = listOf(mail)))
    private var isDark by mutableStateOf(true)
    private var fontScale by mutableStateOf(1f)
    private val opened = mutableListOf<String>()

    @After
    fun stop() = scope.cancel()

    private val url = "https://accounts.example.com/authorize?state=example&redirect_uri=http%3A%2F%2Flocalhost%3A3103%2Fcallback"

    private fun ways(current: SignInWay.Kind) = listOf(
        SignInWay(SignInWay.Kind.LOOPBACK, "http://localhost:3103/callback", listOf("home", "relay", "page")),
        SignInWay(SignInWay.Kind.GATEWAY, "https://studio.example.org/oauth/callback", listOf("localhost", "relay", "page")),
        SignInWay(SignInWay.Kind.GATEWAY, "https://gateway.example.com/oauth/callback", listOf("localhost", "home", "page"), isPassedOver = true),
        SignInWay(SignInWay.Kind.PAGE, "https://signin.example.com/return", listOf("localhost", "home", "relay")),
    ).let { all -> all.map { it.copy(isCurrent = it === all.first { way -> way.kind == current }) } }

    private fun shown(
        via: String,
        ways: List<SignInWay> = emptyList(),
        otherWay: List<String>? = null,
        catchable: Boolean = true,
        browser: FakeSignInBrowser = FakeSignInBrowser(),
    ): AddSourceFlow {
        val challenge = SignInChallenge(
            "redirect", "Sign in to Example Mail", "Choose the account to read, then allow access.",
            url = url, via = via, otherWay = otherWay, ways = ways, catchable = catchable,
        )
        gateway.records = listOf(Result.success(SignInRecord("awaiting", pendingChallenge = SignInRecord.Pending("q", challenge))))
        val flow = AddSourceFlow(mail, gateway.catalogue, gateway, scope, scope, browser).apply { start() }
        compose.setContent {
            val browserPages = object : UriHandler {
                override fun openUri(uri: String) {
                    opened += uri
                }
            }
            CompositionLocalProvider(
                LocalInspectionMode provides true,
                LocalUriHandler provides browserPages,
                LocalDensity provides Density(LocalDensity.current.density, fontScale),
            ) {
                OmnesisTheme(darkTheme = isDark) { AddSourceFrame(mail.name, {}) { AddSourceFlowContent(flow, null, {}, {}, {}, {}, {}) } }
            }
        }
        return flow
    }

    private fun shoot(name: String) {
        for (dark in listOf(true, false)) {
            compose.runOnIdle { isDark = dark }
            compose.onRoot().captureRoboImage("src/test/roborazzi/$name-${if (dark) "dark" else "light"}.png")
        }
    }

    /** What the picked way asks for never comes between two rows. */
    private fun assertBelow(above: String, below: String) {
        val (upper, lower) = listOf(above, below).map { compose.onNodeWithText(it).fetchSemanticsNode().positionInRoot.y }
        assertTrue("$below stands under $above", lower > upper)
    }

    private fun assertTitle(title: String) {
        val titles = listOf("Choose how the sign-in comes back.", "Choose another way for the sign-in to come back.")
        assertEquals(listOf(title), titles.filter { compose.onAllNodesWithText(it).fetchSemanticsNodes().isNotEmpty() })
    }

    private fun openHelp() = compose.onNodeWithText("It did not come back?").performClick()

    @Test
    fun `every way has a row, and picking one starts over on it`() {
        val flow = shown("loopback", ways(SignInWay.Kind.LOOPBACK), otherWay = listOf("localhost"))
        compose.onNodeWithText("Paste it yourself").assertDoesNotExist()
        openHelp()
        compose.onNodeWithText("This phone").assert(hasText("Using this one")).assertHasNoClickAction()
        assertTitle("Choose another way for the sign-in to come back.")
        compose.onNodeWithText("https://gateway.example.com/oauth/callback").assert(hasText("Skipped last time")).assertHasClickAction()
        compose.onAllNodesWithText("Your gateway").assertCountEquals(2)
        compose.onNodeWithText("Open in the browser").assertDoesNotExist()
        shoot("sign_in_ways")
        compose.onNodeWithText("Omnesis sign-in page").performScrollTo().performClick()
        compose.waitUntil { gateway.signInRequests.size == 2 }
        assertEquals(listOf("localhost", "home", "relay"), gateway.signInRequests.last().returns.skip)
        flow.leave()
    }

    @Test
    fun `pasting opens its own button and box, in place of the page's button`() {
        val flow = shown("loopback", ways(SignInWay.Kind.LOOPBACK), otherWay = listOf("localhost"))
        openHelp()
        compose.onNodeWithText("Paste it yourself").performScrollTo().performClick()
        compose.onNodeWithText("Open the sign-in page").assertDoesNotExist()
        compose.onNodeWithText("Open in the browser").performScrollTo().performClick()
        assertEquals(listOf(url), opened)
        compose.onNodeWithText("Continue").performScrollTo()
        shoot("sign_in_ways_paste")
        compose.onNodeWithText("Using this one").assertDoesNotExist()
        compose.onNodeWithText("Paste it yourself").performScrollTo().performClick()
        compose.onNodeWithText("Using this one").assertExists()
        compose.onNodeWithText("Open the sign-in page").assertExists()
        assertEquals(1, gateway.signInRequests.size)
        flow.leave()
    }

    @Test
    fun `without a list there is one other way, and pasting`() {
        val flow = shown("gateway", otherWay = listOf("example"))
        openHelp()
        compose.onNodeWithText("Paste it yourself").assertExists()
        shoot("sign_in_ways_unlisted")
        compose.onNodeWithText("Try another way").performClick()
        compose.waitUntil { gateway.signInRequests.size == 2 }
        assertEquals(listOf("example"), gateway.signInRequests.last().returns.skip)
        flow.leave()
    }

    @Test
    fun `where nothing comes back, the collector's computer and pasting stand side by side`() {
        val flow = shown("loopback", catchable = false)
        compose.onNodeWithText("Studio desktop").assert(hasText("Using this one")).assertHasNoClickAction()
        assertBelow("Paste it yourself", "Copy link")
        assertTitle("Choose how the sign-in comes back.")
        compose.onNodeWithText("Paste it yourself").performScrollTo().performClick()
        compose.onNodeWithText("Copy link").assertDoesNotExist()
        compose.onNodeWithText("Continue").assertExists()
        flow.leave()
    }

    @Test
    fun `a taken address leaves the list on the screen`() {
        val flow = shown("loopback", ways(SignInWay.Kind.LOOPBACK), browser = FakeSignInBrowser().apply { isAddressTaken = true })
        compose.onNodeWithText("Open the sign-in page").performClick()
        compose.onNodeWithText("Studio desktop").assert(hasText("Using this one")).assertHasNoClickAction()
        assertBelow("Paste it yourself", "Copy link")
        assertTitle("Choose how the sign-in comes back.")
        shoot("sign_in_ways_elsewhere")
        flow.leave()
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp-xhdpi")
    fun `large text where the last page loads elsewhere`() {
        val flow = shown("loopback", catchable = false)
        compose.runOnIdle { fontScale = 1.6f }
        compose.onNodeWithText("Copy link").performScrollTo()
        shoot("sign_in_ways_small_elsewhere")
        flow.leave()
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp-xhdpi")
    fun `large text on a small phone`() {
        val flow = shown("loopback", ways(SignInWay.Kind.LOOPBACK), otherWay = listOf("localhost"))
        compose.runOnIdle { fontScale = 1.6f }
        openHelp()
        compose.onNodeWithText("This phone").performScrollTo()
        shoot("sign_in_ways_small")
        compose.onNodeWithText("Paste it yourself").performScrollTo().performClick()
        compose.onNodeWithText("Continue").performScrollTo()
        shoot("sign_in_ways_small_paste")
        flow.leave()
    }
}
