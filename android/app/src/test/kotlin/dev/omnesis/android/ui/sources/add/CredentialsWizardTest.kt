// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsSpec
import dev.omnesis.android.transport.sourcesetup.SourceFormField
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What the setup of a provider's credentials asks for, and what it sends. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class CredentialsWizardTest {
    @get:Rule val compose = createComposeRule()

    private val own = SourceFormField.Option("gateway.example.org", "Your gateway")
    private val page = SourceFormField.Option("signin.example.com", "The sign-in page")
    private val opened = mutableListOf<String>()
    private val sent = mutableListOf<Map<String, String>>()

    private fun show(vararg options: SourceFormField.Option) {
        val spec = SourceCredentialsSpec(
            fileKey = "example-app",
            fields = listOf(
                SourceCredentialsSpec.Field("clientId", "Client ID"),
                SourceCredentialsSpec.Field("domain", "Callback domain", defaultValue = own.value, hidden = true, options = options.toList()),
            ),
            steps = listOf(SourceCredentialsSpec.Step("Create the app", "Enter `gateway.example.org` there.", choose = "domain")),
        )
        compose.setContent {
            OmnesisTheme { CredentialsWizard(CredentialsAsk("Example", spec, "Studio"), isSaving = false, problem = null, initialPage = 0) { sent += it } }
        }
    }

    private fun save() {
        compose.onNodeWithText("Continue").performClick()
        compose.onNodeWithText("Callback domain", substring = true).assertDoesNotExist()
        compose.onNode(hasSetTextAction()).performTextInput(" abc ")
        compose.onNodeWithText("Save credentials").performClick()
    }

    @Test
    fun `the value picked on a step is the one to copy and the one sent`() {
        show(own, page)
        compose.onNodeWithContentDescription("Copy value: gateway.example.org").assertIsDisplayed()
        compose.onNodeWithText("Your gateway").performClick()
        compose.onNodeWithText("The sign-in page").performClick()
        compose.onNodeWithContentDescription("Copy value: signin.example.com").assertIsDisplayed()
        compose.onAllNodesWithContentDescription("Copy value: gateway.example.org").fetchSemanticsNodes().let { assertEquals(0, it.size) }
        save()
        compose.runOnIdle { assertEquals(listOf(mapOf("clientId" to "abc", "domain" to page.value)), sent) }
    }

    @Test
    fun `a single value is sent without being asked about`() {
        show(own)
        compose.onNodeWithText("Callback domain").assertDoesNotExist()
        save()
        compose.runOnIdle { assertEquals(listOf(mapOf("clientId" to "abc", "domain" to own.value)), sent) }
    }

    @Test
    fun `a step opens its page above its instructions, and an address in them is only copied`() {
        val address = "https://gateway.example.org/oauth/callback"
        val step = SourceCredentialsSpec.Step("Create the app", "Add this address:\n`$address`", "https://developer.example.com/apps", choose = "domain")
        val spec = SourceCredentialsSpec(
            fileKey = "example-app",
            fields = listOf(SourceCredentialsSpec.Field("domain", "Callback domain", hidden = true, options = listOf(own, page))),
            steps = listOf(step),
        )
        val pages = object : UriHandler {
            override fun openUri(uri: String) {
                opened += uri
            }
        }
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides pages) {
                OmnesisTheme { CredentialsWizard(CredentialsAsk("Example", spec, "Studio"), isSaving = false, problem = null, initialPage = 0) {} }
            }
        }
        val tops = listOf("Create the app", "Callback domain", "Open the page", "Add this address:", address, "Continue")
            .map { compose.onNodeWithText(it).fetchSemanticsNode().positionInRoot.y }
        assertEquals(tops.sorted(), tops)
        compose.onNodeWithText(address).performClick()
        compose.onNodeWithContentDescription("Copy").performClick()
        compose.runOnIdle { assertEquals(emptyList<String>(), opened) }
        compose.onNodeWithText("Open the page").performClick()
        compose.runOnIdle { assertEquals(listOf("https://developer.example.com/apps"), opened) }
    }
}
