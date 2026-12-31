// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import android.content.ContextWrapper
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.SourceRemediation
import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.ListedSource
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInReturn
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsEntry
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsSpec
import dev.omnesis.android.transport.sourcesetup.SourceFormField
import dev.omnesis.android.transport.sourcesetup.SourceHost
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.sources.add.AddSourceCatalogue
import dev.omnesis.android.ui.sources.add.AddSourceFlow
import dev.omnesis.android.ui.sources.add.AddSourceFlowContent
import dev.omnesis.android.ui.sources.add.AddSourceFrame
import dev.omnesis.android.ui.sources.add.AddedSources
import dev.omnesis.android.ui.sources.add.AttentionNames
import dev.omnesis.android.ui.sources.add.CredentialsAsk
import dev.omnesis.android.ui.sources.add.CredentialsWizard
import dev.omnesis.android.ui.sources.add.ReconnectGroup
import dev.omnesis.android.ui.sources.add.RemediationGroup
import dev.omnesis.android.ui.sources.add.FakeSignInBrowser
import dev.omnesis.android.ui.sources.add.ScriptedSetupGateway
import dev.omnesis.android.ui.sources.add.SetupCatalogue
import dev.omnesis.android.ui.sources.add.SetupPage
import dev.omnesis.android.ui.sources.add.SignInAgainContent
import dev.omnesis.android.ui.sources.add.SignInAgainFlow
import dev.omnesis.android.ui.sources.add.SignInAgainGroup
import dev.omnesis.android.ui.sources.add.SourceAttention
import dev.omnesis.android.ui.sources.add.SourceAttentionSection
import dev.omnesis.android.ui.sources.add.SourceMoment
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowLooper

/** Adding a source, and signing in to one again. Every source, account and device is invented. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class AddSourceScreenshotTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)

    /**
     * The flows change snapshot state, and Compose queues one message on the main thread to apply
     * it. A message still queued when the test ends is dropped while Compose goes on waiting for
     * it, and no later Compose test in this process is ever idle.
     */
    @After
    fun stop() {
        scope.cancel()
        ShadowLooper.idleMainLooper()
    }

    private fun capture(name: String, content: @Composable () -> Unit) {
        for (dark in listOf(true, false)) {
            captureRoboImage(filePath = "src/test/roborazzi/$name-${if (dark) "dark" else "light"}.png") {
                CompositionLocalProvider(LocalInspectionMode provides true) {
                    OmnesisTheme(darkTheme = dark) { content() }
                }
            }
        }
    }

    // The invented corpus

    private val studio = SourceHost("dev-studio", "Studio desktop")
    private val laptop = SourceHost("dev-laptop", "Travel laptop")

    private fun offer(id: String, name: String, summary: String) =
        SourceOffer(id = id, name = name, summary = summary, provider = SourceOffer.Provider(id, name), hosts = listOf(studio, laptop))

    private val credentials = SourceCredentialsSpec(
        fileKey = "example-app",
        required = true,
        fields = listOf(
            SourceCredentialsSpec.Field("clientId", "Client ID", placeholder = "example-client"),
            SourceCredentialsSpec.Field("clientSecret", "Client secret", secret = true),
        ),
        intro = "Example Mail needs an app of your own before anyone can sign in. You create it **once**.",
        why = "The app belongs to you, so nobody else can read what it is allowed to.",
        estMinutes = 5,
        steps = listOf(
            SourceCredentialsSpec.Step(
                "Create the app",
                "Open the developer page, choose **New app** and add this address:\n\n`{gatewayOrigin}/auth/callback`",
                "https://developer.example.com/apps",
            ),
        ),
    )

    private fun credentialsEntry(configured: Boolean) = SourceCredentialsEntry("example-app", "Example Mail", configured, credentials)

    private val mail = offer("example-mail", "Example Mail", "Messages, attachments and labels from Example Mail.")
        .copy(hasAuthFlow = true, authType = "oauth", hosts = listOf(studio))

    private val notes = offer("example-notes", "Example Notes", "Notes kept in a folder of Markdown files.").copy(
        authType = "local",
        hosts = listOf(studio),
        params = listOf(
            SourceFormField("path", "Notes folder", "path", isMemberScoped = true, required = true, placeholder = "~/Notes"),
            SourceFormField(
                "layout", "Layout", "select",
                options = listOf(SourceFormField.Option("flat", "One folder"), SourceFormField.Option("tree", "Nested folders")),
            ),
        ),
        frameworkSettings = listOf(SourceSettingField("syncInterval", "number", label = "Minutes between syncs", owner = "omnesis")),
    )

    private val tasks = offer("example-tasks", "Example Tasks", "Projects, lists and completed tasks.").copy(singleInstance = true, hosts = listOf(studio))

    private val chat = offer("example-chat", "Example Chat", "Conversations from a linked phone.")
        .copy(singleInstance = true, multiDeviceMode = "handoff", hosts = listOf(studio))

    private val catalogue = SetupCatalogue(
        offers = listOf(mail, notes, tasks, chat, offer("example-bank", "Example Bank", "Accounts and transactions.").copy(experimental = true)),
        sources = listOf(
            ListedSource("example-mail:david@example.com", deviceId = studio.id),
            ListedSource("example-mail:team@example.org", deviceId = laptop.id),
            ListedSource("example-tasks:local", deviceId = studio.id),
            ListedSource("example-chat:local", deviceId = studio.id, multiDeviceMode = "handoff"),
        ),
        devices = listOf(
            HostDevice(studio.id, studio.name, "collector", online = true, appliesSettings = true),
            HostDevice(laptop.id, laptop.name, "collector", online = true),
        ),
    )

    private fun record(json: String) = Result.success(checkNotNull(SignInRecord.from(OmnesisJson.parseToJsonElement(json).jsonObject)))

    private fun asking(challenge: String) = record("""{"state":"awaiting","pendingChallenge":{"id":"q","expectsAnswer":true,"challenge":$challenge}}""")

    /** A sign-in that ends on this phone. */
    private val returning = asking(
        """{"kind":"redirect","title":"Sign in to Example Mail","instructions":"Choose the account to read, then allow access.","via":"loopback","catchable":true,
        "url":"https://accounts.example.com/authorize?state=example&redirect_uri=http%3A%2F%2Flocalhost%3A3103%2Fcallback"}""",
    )

    private val refusedCredentials = record(
        """{"state":"error","errorMessage":"Example Mail did not accept this client ID or secret.",
        "errorDetail":{"code":"credential-rejected","remedy":"Copy both again from the app's Keys tab."}}""",
    )

    private fun page(via: String) = asking(
        """{"kind":"redirect","title":"Sign in to Example Mail","instructions":"Choose the account to read, then allow access.",
        "url":"https://accounts.example.com/authorize?client_id=example","via":"$via"}""",
    )

    /** Starts adding [offer] and leaves the flow where the scripted gateway takes it. */
    private fun flow(offer: SourceOffer, browser: FakeSignInBrowser = FakeSignInBrowser(), script: ScriptedSetupGateway.() -> Unit = {}): AddSourceFlow {
        val gateway = ScriptedSetupGateway(catalogue).apply(script)
        return AddSourceFlow(offer, catalogue, gateway, scope, scope, browser).apply { start() }
    }

    private fun captureFlow(name: String, flow: AddSourceFlow) {
        capture(name) { AddSourceFrame(flow.offer.name, {}) { AddSourceFlowContent(flow, null, {}, {}, {}, {}, {}) } }
        flow.leave()
    }

    @Test
    fun `the catalogue`() {
        for ((name, shown) in listOf("add_source_catalogue" to catalogue, "add_source_catalogue_empty" to SetupCatalogue())) {
            capture(name) { AddSourceFrame("Add a source", {}) { AddSourceCatalogue(Loadable.Content(shown), "", {}, {}, {}, {}, {}, {}, {}) } }
        }
    }

    @Test
    fun `no computer can collect`() = captureFlow("add_source_no_computer", flow(mail.copy(hosts = emptyList())))

    @Test
    fun `the accounts of a type that has several`() {
        val mailbox = catalogue.sources.first()
        val shown = catalogue.copy(sources = catalogue.sources + mailbox.copy(id = "example-mail:archive@example.net", accountId = "archive@example.net", enabled = false))
        capture("add_source_added_accounts") { AddSourceFrame(mail.name, {}) { AddedSources(mail, shown, {}, {}) } }
    }

    @Test
    fun `choosing where and what`() {
        captureFlow("add_source_pick_computer", flow(mail.copy(hosts = listOf(studio, laptop))))
        captureFlow("add_source_join", flow(chat))
        captureFlow("add_source_exclusive", flow(tasks))
        captureFlow(
            "add_source_form",
            flow(notes) { objections = mapOf("path" to "There is no such folder on this computer.") }.apply {
                editValue("path", "~/Missing")
                submitForm()
            },
        )
        captureFlow(
            "add_source_credentials",
            flow(mail.copy(credentials = credentials)) {
                credentials = listOf(credentialsEntry(configured = false))
            },
        )
    }

    @Test
    fun `the addresses a provider may send people back to`() {
        val gateway = "https://omnesis.example.org/oauth/callback"
        val steps = mapOf(
            "list" to SourceCredentialsSpec.Step(
                "Create the client",
                "Under **Return addresses**, add every address in this list:\n  • `http://localhost:3103/callback`\n  • `$gateway`\n" +
                    "  • `https://signin.example.com/return`\n\nOmnesis picks the one that works from the browser you are using.",
                "https://developer.example.com/apps",
            ),
            "choice" to SourceCredentialsSpec.Step("Create the app", "**Callback domain**: `omnesis.example.org`, with no scheme or path.", "https://developer.example.com/apps", choose = "domain"),
        )
        val domain = SourceCredentialsSpec.Field(
            "domain", "Callback domain", defaultValue = "omnesis.example.org", hidden = true,
            options = listOf(
                SourceFormField.Option("omnesis.example.org", "omnesis.example.org (your gateway)"),
                SourceFormField.Option("signin.example.com", "signin.example.com (the sign-in page)"),
            ),
        )
        for ((name, step) in steps) {
            val ask = CredentialsAsk(mail.name, credentials.copy(fields = credentials.fields + domain, steps = listOf(step)), studio.name)
            capture("add_source_credentials_$name") {
                AddSourceFrame(mail.name, {}) { SetupPage { CredentialsWizard(ask, isSaving = false, problem = null, initialPage = 0) {} } }
            }
        }
    }

    @Test
    fun `every step of a sign-in`() {
        val steps = mapOf(
            "page" to page("gateway"),
            "loopback" to page("loopback"),
            "scan" to asking("""{"kind":"qr","title":"Link this computer","instructions":"In Example Chat, open **Linked devices**.","data":"example-pairing-payload-0001"}"""),
            "code" to asking("""{"kind":"code","title":"Enter the code","instructions":"Example Chat sent six digits to +1 (555) 010-0142."}"""),
            "fields" to asking(
                """{"kind":"fields","title":"Connect your server","instructions":"Use an app password, not the one you sign in with.",
                "fields":[{"name":"server","label":"Server","required":true,"placeholder":"mail.example.com"},
                {"name":"password","label":"App password","type":"secret","required":true}]}""",
            ),
            "waiting" to asking("""{"kind":"wait","title":"Reading your account"}"""),
            "widget" to asking("""{"kind":"widget","title":"Connect your bank","renderer":"example","payload":{}}"""),
            "unsupported" to asking("""{"kind":"hologram","title":"Look at the camera"}"""),
        )
        for ((name, record) in steps) captureFlow("sign_in_$name", flow(mail) { records = listOf(record) })
    }

    @Test
    fun `a sign-in that comes back to this phone`() {
        val waiting = flow(mail) { records = listOf(returning) }
        (waiting.stage as AddSourceFlow.Stage.SigningIn).signIn.run {
            openPage()
            runBlocking { show(checkNotNull(opening), ContextWrapper(null)) }
        }
        captureFlow("sign_in_returns_waiting", waiting)
        for ((name, back) in listOf("opens" to null, "code_sent" to SignInReturn.Code("example", null), "declined" to SignInReturn.Refused(denied = true))) {
            val browser = FakeSignInBrowser()
            val flow = flow(mail, browser) { records = listOf(returning) }
            if (back != null) {
                (flow.stage as AddSourceFlow.Stage.SigningIn).signIn.openPage()
                browser.comeBackWith!!(back)
            }
            captureFlow("sign_in_returns_$name", flow)
        }
    }

    @Test
    fun `what a sign-in comes to`() {
        val finished = record(
            """{"state":"completed","resolvedAccountIds":["maya@example.com","team@example.org","sarah@example.com","david@example.com"],
            "resolvedAccountStates":{"maya@example.com":{"status":"connected","expiresAt":"2030-01-01T00:00:00.000Z"}},
            "resolvedNotices":[{"title":"History is partial","detail":"Example Mail only supplied the last two years."}]}""",
        )
        captureFlow("add_source_accounts", flow(mail) { records = listOf(finished) })
        captureFlow(
            "add_source_report",
            flow(mail) { records = listOf(finished) }.apply { add(listOf("maya@example.com", "team@example.org")) },
        )
        captureFlow(
            "add_source_failed",
            flow(mail.copy(credentials = credentials)) {
                credentials = listOf(credentialsEntry(configured = true))
                records = listOf(refusedCredentials)
            },
        )
        captureFlow("add_source_added", flow(mail) { records = listOf(record("""{"state":"completed","resolvedAccountId":"maya@example.com"}""")) })
        captureFlow("add_source_renewed", flow(mail) { records = listOf(record("""{"state":"completed","resolvedAccountId":"david@example.com"}""")) })
        val again = CredentialsAsk(mail.name, credentials, studio.name, opensOnFields = true)
        capture("add_source_credentials_again") {
            AddSourceFrame(mail.name, {}) { SetupPage { CredentialsWizard(again, isSaving = false, problem = null) {} } }
        }
    }

    @Test
    fun `signing in again`() {
        val group = SignInAgainGroup("example-mail", "maya@example.com", studio.id, listOf("example-mail:maya@example.com"), "example-mail")
        val names = AttentionNames(
            mapOf("example-mail:maya@example.com" to "Example Mail", "example-notes:local" to "Example Notes"),
            mapOf(studio.id to studio.name, "dev-laptop" to "Travel laptop"),
        )
        val attention = SourceAttention(
            reconnects = listOf(
                ReconnectGroup(DeviceRecord("dev-laptop", "Travel laptop", "collector", revokedAt = 1, needsPairing = true), listOf("example-notes:local")),
            ),
            lapsed = listOf(group),
            expiring = listOf(group.copy(providerType = "example-bank", isExpiring = true, expiresAt = SourceMoment.instant("2030-03-01"))),
            remediations = listOf(
                RemediationGroup(
                    studio.id,
                    SourceRemediation(
                        "Allow access to files",
                        listOf("Open **System Settings**.", "Choose **Privacy & Security**, then **Full Disk Access**."),
                        executable = "/usr/local/bin/example-collector",
                        restartRequired = true,
                    ),
                    listOf("example-notes:local"),
                ),
            ),
        )
        for ((name, open) in listOf("sign_in_again_attention" to false, "sign_in_again_attention_open" to true)) {
            capture(name) {
                Box(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary).padding(16.dp)) {
                    SourceAttentionSection(attention, names, mapOf("example-mail" to "Example Mail", "example-bank" to "Example Bank"), startOpen = open) {}
                }
            }
        }
        val records = mapOf(
            "page" to page("loopback"),
            "wrong_account" to record("""{"state":"completed","resolvedAccountId":"jamie@example.com"}"""),
            "done" to record("""{"state":"completed","resolvedAccountId":"maya@example.com"}"""),
            "refused_credentials" to refusedCredentials,
        )
        for ((name, record) in records) {
            val gateway = ScriptedSetupGateway(catalogue.copy(offers = listOf(mail.copy(credentials = credentials)))).also { it.records = listOf(record) }
            val flow = SignInAgainFlow(group, studio.name, gateway, scope, scope, FakeSignInBrowser()).apply { start() }
            capture("sign_in_again_$name") { SignInAgainContent(flow, "Example Mail, Example Calendar", null) {} }
            flow.leave()
        }
    }
}
