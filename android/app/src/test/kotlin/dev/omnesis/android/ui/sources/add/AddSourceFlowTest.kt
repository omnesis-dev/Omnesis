// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.SettingDraft
import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.ListedSource
import dev.omnesis.android.transport.sourcesetup.SignInChallenge
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInRequest
import dev.omnesis.android.transport.sourcesetup.SignInStep
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsEntry
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsSpec
import dev.omnesis.android.transport.sourcesetup.SourceFormField
import dev.omnesis.android.transport.sourcesetup.SourceHost
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/** Adding a source, and signing in to one again, from start to finish. */
@OptIn(ExperimentalCoroutinesApi::class)
class AddSourceFlowTest {
    private val studio = HostDevice("studio", "Studio", "collector", online = true, appliesSettings = true)
    private val laptop = HostDevice("laptop", "Laptop", "collector", online = true)
    private val offer = SourceOffer(
        id = "mail",
        name = "Example Mail",
        provider = SourceOffer.Provider("example", "Example"),
        authType = "oauth",
        hasAuthFlow = true,
        hosts = listOf(SourceHost("studio", "Studio")),
    )
    private val mine = ListedSource("mail:me", deviceId = "studio")

    private fun gateway(offer: SourceOffer = this.offer, vararg sources: ListedSource) =
        ScriptedSetupGateway(SetupCatalogue(listOf(offer), sources.toList(), listOf(studio, laptop)))

    private fun TestScope.flow(gateway: ScriptedSetupGateway, onChange: () -> Unit = {}) =
        AddSourceFlow(gateway.catalogue.offers.first(), gateway.catalogue, gateway, backgroundScope, backgroundScope, FakeSignInBrowser(), onChange)

    private fun finished(vararg accounts: String) = Result.success(SignInRecord("completed", accountIds = accounts.toList()))

    private val AddSourceFlow.report get() = (stage as AddSourceFlow.Stage.Done).report

    /** Long enough for every read a scripted sign-in takes. */
    private fun TestScope.settle() {
        advanceTimeBy(60_000)
        runCurrent()
    }

    @Test
    fun `signs in and adds the account`() = runTest {
        val gateway = gateway()
        gateway.records = listOf(Result.success(SignInRecord()), finished("me"))
        var changes = 0
        val flow = flow(gateway) { changes += 1 }
        flow.start()
        settle()
        assertEquals(listOf("me"), gateway.added.single().accountIds)
        assertEquals("mail", gateway.signInRequests.single().sourceType)
        assertNull(gateway.signInRequests.single().accountId)
        assertEquals(
            AddSourceReport.Line(words(R.string.add_source_added_title, "Example Mail"), words(R.string.add_source_connected_as, "me")),
            flow.report.lines.single(),
        )
        assertEquals(1, changes)
    }

    @Test
    fun `one sign-in for several accounts offers the choice`() = runTest {
        val gateway = gateway(offer, ListedSource("mail:old", deviceId = "studio"))
        gateway.records = listOf(finished("old", "one", "two"))
        val flow = flow(gateway)
        flow.start()
        settle()
        assertEquals(AddSourceFlow.Stage.Choose(AccountOffer(listOf("one", "two"), listOf("old"), isFromSignIn = true)), flow.stage)
        flow.add(listOf("two"))
        settle()
        assertEquals(listOf("two"), gateway.added.single().accountIds)
    }

    @Test
    fun `an account this computer has is renewed rather than added`() = runTest {
        val gateway = gateway(offer, mine)
        gateway.records = listOf(finished("me"))
        val flow = flow(gateway)
        flow.start()
        settle()
        assertTrue("finish studio example me" in gateway.calls)
        assertTrue(gateway.added.isEmpty())
        assertEquals(
            AddSourceReport.Line(words(R.string.add_source_already_connected, "me"), words(R.string.add_source_renewed_tail)),
            flow.report.lines.single(),
        )
    }

    @Test
    fun `several computers are offered and a failing one can be swapped`() = runTest {
        val hosts = listOf(SourceHost("studio", "Studio"), SourceHost("laptop", "Laptop"))
        val gateway = gateway(offer.copy(hosts = hosts))
        gateway.failures = mapOf("running" to GatewayException.Network(IOException("timeout")))
        val flow = flow(gateway)
        flow.start()
        assertEquals(AddSourceFlow.Stage.PickComputer(hosts), flow.stage)
        flow.use(hosts[1])
        settle()
        assertEquals(AddSourceFlow.Stage.PickComputer(hosts, words(R.string.add_source_unreachable)), flow.stage)
        gateway.failures = emptyMap()
        gateway.records = listOf(finished("me"))
        flow.use(hosts[0])
        settle()
        assertEquals("studio", gateway.added.single().deviceId)
    }

    @Test
    fun `it goes on by itself once a computer can collect`() = runTest {
        val gateway = gateway(offer.copy(hosts = emptyList()))
        val flow = flow(gateway)
        flow.start()
        settle()
        assertEquals(AddSourceFlow.Stage.NoComputer, flow.stage)
        flow.lookForComputer()
        assertEquals("still none", AddSourceFlow.Stage.NoComputer, flow.stage)
        gateway.failures = mapOf("devices" to GatewayException.Network(IOException("timeout")))
        flow.lookForComputer()
        assertEquals("a failed look changes nothing", AddSourceFlow.Stage.NoComputer, flow.stage)

        gateway.failures = emptyMap()
        gateway.catalogue = gateway.catalogue.copy(offers = listOf(offer))
        gateway.records = listOf(finished("me"))
        flow.lookForComputer()
        settle()
        assertEquals("studio", gateway.added.single().deviceId)
        assertEquals(offer.hosts, flow.offer.hosts)
        val asked = gateway.calls.size
        flow.lookForComputer()
        assertEquals("nothing left to look for", asked, gateway.calls.size)
    }

    @Test
    fun `the form is checked here, then on the computer`() = runTest {
        val gateway = gateway(
            offer.copy(
                hasAuthFlow = false,
                authType = "local",
                hasResolveAccountId = true,
                params = listOf(SourceFormField("path", "Folder", "path", required = true)),
                settings = listOf(SourceSettingField("path", "path", label = "Folder"), SourceSettingField("limit", "number", label = "Limit")),
                frameworkSettings = listOf(SourceSettingField("syncInterval", "number", label = "Every", owner = "omnesis")),
            ),
        )
        gateway.objections = mapOf("path" to "No such folder")
        gateway.resolvedAccount = "vault"
        val flow = flow(gateway)
        flow.start()
        settle()
        assertEquals(listOf("limit", "syncInterval"), flow.form.settings.map { it.name })
        flow.submitForm()
        assertEquals(mapOf("path" to words(R.string.add_source_param_required, "Folder")), flow.form.problems)
        flow.editValue("path", "~/notes")
        flow.submitForm()
        settle()
        assertEquals(mapOf("path" to Words.Said("No such folder")), flow.form.problems)
        assertFalse(flow.isCheckingForm)
        gateway.objections = emptyMap()
        flow.editSetting("limit", SettingDraft.Text("5"))
        flow.editSetting("syncInterval", SettingDraft.Text("60"))
        flow.submitForm()
        settle()
        val added = gateway.added.single()
        assertEquals(listOf("vault"), added.accountIds)
        assertEquals(mapOf("path" to "~/notes", "limit" to "5"), added.params)
        assertEquals(setOf("syncInterval"), added.settings?.keys)
    }

    @Test
    fun `a collector that does not apply settings while adding is not offered any`() {
        val declared = offer.copy(settings = listOf(SourceSettingField("limit", "number", label = "Limit")))
        assertEquals(1, AddSourceForm.adding(declared, studio).settings.size)
        assertTrue(AddSourceForm.adding(declared, laptop).isEmpty)
        assertTrue(AddSourceForm.adding(offer, studio).isEmpty)
    }

    @Test
    fun `discovered accounts are offered, and none new means signing in`() = runTest {
        val gateway = gateway(offer.copy(hasDiscover = true))
        gateway.accounts = listOf("here", "new")
        gateway.running = setOf("mail:here")
        val first = flow(gateway)
        first.start()
        settle()
        assertEquals(AddSourceFlow.Stage.Choose(AccountOffer(listOf("new"), listOf("here"), isFromSignIn = false)), first.stage)
        gateway.accounts = listOf("here")
        gateway.records = listOf(finished("me"))
        flow(gateway).start()
        settle()
        assertEquals(1, gateway.signInRequests.size)
    }

    @Test
    fun `provider credentials are saved once and an account's own travel with the sign-in`() = runTest {
        for (perAccount in listOf(false, true)) {
            val spec = SourceCredentialsSpec(
                fileKey = "example-app",
                required = true,
                perAccount = perAccount,
                fields = listOf(SourceCredentialsSpec.Field("id", "Client id", defaultValue = "{gatewayOrigin}/cb")),
            )
            val gateway = gateway(offer.copy(credentials = spec))
            gateway.credentials = listOf(SourceCredentialsEntry("example-app", "Example", configured = perAccount, spec = spec))
            gateway.records = listOf(finished("me"))
            val flow = flow(gateway)
            flow.start()
            settle()
            val ask = (flow.stage as AddSourceFlow.Stage.Credentials).ask
            assertEquals("https://gateway.example.org/cb", ask.spec.fields.single().defaultValue)
            flow.submitCredentials(mapOf("id" to "abc"))
            settle()
            assertEquals(1, flow.report.lines.size)
            assertEquals(!perAccount, "save example-app id=abc" in gateway.calls)
            assertEquals(if (perAccount) mapOf("id" to "abc") else null, gateway.signInRequests.single().credentials)
        }
    }

    @Test
    fun `another computer joins a shared source`() = runTest {
        val source = mine.copy(multiDeviceMode = "handoff")
        val shared = offer.copy(
            singleInstance = true,
            multiDeviceMode = "handoff",
            params = listOf(SourceFormField("path", "Folder", isMemberScoped = true)),
        )
        val gateway = gateway(shared, source)
        val flow = flow(gateway)
        flow.start()
        assertEquals(listOf("laptop"), (flow.stage as AddSourceFlow.Stage.Join).candidates.map { it.id })
        flow.join(source, laptop)
        assertEquals(AddSourceFlow.Stage.Form, flow.stage)
        flow.editValue("path", "~/mail")
        flow.submitForm()
        settle()
        assertTrue("join mail:me laptop path=~/mail" in gateway.calls)
        assertEquals(words(R.string.add_source_join_handoff, "Laptop"), flow.report.lines.single().detail)
    }

    @Test
    fun `a source kept by one computer is refused with the reason`() = runTest {
        val gateway = gateway(offer, mine.copy(deviceId = "laptop"))
        gateway.records = listOf(finished("me"))
        val flow = flow(gateway)
        flow.start()
        settle()
        assertTrue(flow.report.lines.single().isRefusal)
        assertEquals(words(R.string.add_source_refused_exclusive, "Laptop"), flow.report.lines.single().detail)
    }

    @Test
    fun `the one source a computer can have moves to another`() = runTest {
        val kept = offer.copy(singleInstance = true)
        val gateway = gateway(kept, mine)
        // The computer that would take it over must be able to read this source.
        gateway.catalogue = gateway.catalogue.copy(devices = listOf(studio, laptop.copy(hostableSourceTypes = listOf("mail"))))
        val flow = flow(gateway)
        flow.start()
        val stage = flow.stage as AddSourceFlow.Stage.Exclusive
        assertEquals("Studio", stage.hostName)
        gateway.failures = mapOf("move" to GatewayException.Network(IOException("timeout")))
        flow.move(stage.source, stage.candidates.single())
        settle()
        assertEquals(stage.copy(problem = words(R.string.add_source_unreachable)), flow.stage)
        gateway.failures = emptyMap()
        flow.move(stage.source, stage.candidates.single())
        settle()
        assertEquals("move mail:me laptop", gateway.calls.last())
        assertEquals(words(R.string.source_admin_move_done, "Example Mail (me)", "Laptop"), flow.report.lines.single().title)
    }

    @Test
    fun `leaving stops a sign-in, even while it starts`() = runTest {
        val gateway = gateway()
        val flow = flow(gateway)
        gateway.whileStarting = flow::leave
        flow.start()
        settle()
        assertTrue("cancel flow-1" in gateway.calls)
        assertFalse("read" in gateway.calls)
    }

    // The sign-in itself

    private val request = SignInRequest("mail", "studio")

    private fun TestScope.signIn(gateway: ScriptedSetupGateway) = SourceSignIn(gateway, backgroundScope, FakeSignInBrowser())

    @Test
    fun `a lost connection is waited out`() = runTest {
        val gateway = ScriptedSetupGateway()
        gateway.records = listOf(
            Result.failure(GatewayException.Network(IOException("gone"))),
            Result.failure(GatewayException.ServerError(502, "")),
            finished("me"),
        )
        val outcome = signIn(gateway).run(request, acceptsAuthCode = false)
        assertEquals(SourceSignIn.Outcome.Finished(finished("me").getOrThrow()), outcome)
    }

    @Test
    fun `coming back reads the record at once`() = runTest {
        val gateway = ScriptedSetupGateway()
        val signIn = signIn(gateway)
        val run = async { signIn.run(request, acceptsAuthCode = false) }
        runCurrent()
        assertEquals(1, gateway.calls.count { it == "read" })
        signIn.isInFront()
        runCurrent()
        assertEquals(2, gateway.calls.count { it == "read" })
        signIn.cancel()
        assertEquals(SourceSignIn.Outcome.Cancelled, run.await())
    }

    @Test
    fun `a sign-in the gateway dropped says so`() = runTest {
        val gateway = ScriptedSetupGateway()
        gateway.records = listOf(Result.failure(GatewayException.NotFound()))
        val outcome = signIn(gateway).run(request, acceptsAuthCode = false)
        assertEquals(SourceSignIn.Outcome.Failed(SignInProblem(words(R.string.add_source_sign_in_expired))), outcome)
    }

    @Test
    fun `a failure keeps its remedy and its wait`() = runTest {
        val gateway = ScriptedSetupGateway()
        val detail = SignInRecord.Failure("rate-limited", remedy = "Wait before trying again.", retryAfterMs = 120_000.0)
        gateway.records = listOf(Result.success(SignInRecord("error", errorMessage = "Too many attempts", errorDetail = detail)))
        val problem = (signIn(gateway).run(request, acceptsAuthCode = false) as SourceSignIn.Outcome.Failed).problem
        assertFalse(problem.isDeclined)
        assertEquals("Wait before trying again.", problem.remedy)
        assertEquals(words(R.string.add_source_wait_minutes, 2), problem.wait)
        assertFalse(problem.areCredentialsRejected)
    }

    @Test
    fun `a sign-in the person declined is told apart from one that failed`() = runTest {
        val gateway = ScriptedSetupGateway()
        gateway.records = listOf(Result.success(SignInRecord("error", errorMessage = "The token was refused.", errorDetail = SignInRecord.Failure("denied", remedy = "Create a new one."))))
        val problem = (signIn(gateway).run(request, acceptsAuthCode = false) as SourceSignIn.Outcome.Failed).problem
        assertTrue(problem.isDeclined)
        assertEquals("The token was refused.\nCreate a new one.", problem.remedy)
    }

    private val rejected = Result.success(
        SignInRecord("error", errorMessage = "Wrong client secret", errorDetail = SignInRecord.Failure("credential-rejected")),
    )

    private val app = SourceCredentialsSpec(
        fileKey = "example-app",
        required = true,
        fields = listOf(
            SourceCredentialsSpec.Field("secret", "Client secret", secret = true),
            SourceCredentialsSpec.Field(
                "domain", "Domain", hidden = true, defaultValue = "g.example.org",
                options = listOf("g.example.org", "localhost").map { SourceFormField.Option(it, it) },
            ),
        ),
        steps = listOf(SourceCredentialsSpec.Step("Create the app", "Enter `g.example.org`.", choose = "domain")),
    )

    @Test
    fun `refused credentials are entered again on their fields, and the sign-in starts again`() = runTest {
        val gateway = gateway(offer.copy(credentials = app))
        gateway.credentials = listOf(SourceCredentialsEntry("example-app", "Example", configured = false, spec = app))
        gateway.records = listOf(rejected)
        val flow = flow(gateway)
        flow.start()
        settle()
        assertFalse((flow.stage as AddSourceFlow.Stage.Credentials).ask.opensOnFields)
        flow.submitCredentials(mapOf("secret" to "wrong", "domain" to "localhost"))
        settle()
        assertTrue((flow.stage as AddSourceFlow.Stage.SignInFailed).problem.areCredentialsRejected)
        flow.changeCredentials()
        settle()
        val ask = (flow.stage as AddSourceFlow.Stage.Credentials).ask
        assertTrue(ask.opensOnFields)
        assertEquals("what was picked in the guide is kept, what was typed is not", mapOf("domain" to "localhost"), ask.choices)
        gateway.records = listOf(finished("me"))
        flow.submitCredentials(ask.spec.filled(mapOf("secret" to "right"), ask.choices))
        settle()
        assertTrue("save example-app domain=localhost,secret=right" in gateway.calls)
        assertEquals(2, gateway.signInRequests.size)
        assertEquals(1, flow.report.lines.size)
    }

    @Test
    fun `the first page alone says what the source is`() = runTest {
        val gateway = gateway(offer.copy(credentials = app))
        gateway.credentials = listOf(SourceCredentialsEntry("example-app", "Example", configured = false, spec = app))
        gateway.records = listOf(rejected)
        val flow = flow(gateway)
        assertTrue(flow.introducesSource)
        flow.start()
        settle()
        assertTrue(flow.stage is AddSourceFlow.Stage.Credentials)
        assertTrue(flow.introducesSource)
        flow.submitCredentials(mapOf("secret" to "wrong"))
        settle()
        assertTrue(flow.stage is AddSourceFlow.Stage.SignInFailed)
        assertFalse(flow.introducesSource)
        flow.changeCredentials()
        settle()
        assertTrue(flow.stage is AddSourceFlow.Stage.Credentials)
        assertFalse("the same page, come back to", flow.introducesSource)
        gateway.records = listOf(finished("me"))
        flow.submitCredentials(mapOf("secret" to "right"))
        settle()
        assertTrue(flow.stage is AddSourceFlow.Stage.Done)
        assertFalse(flow.introducesSource)
    }

    @Test
    fun `answers go to the question that was asked`() = runTest {
        val gateway = ScriptedSetupGateway()
        val asking = SignInRecord("awaiting", pendingChallenge = SignInRecord.Pending("q-1", SignInChallenge("code", "Code")))
        gateway.records = listOf(Result.success(asking))
        val signIn = signIn(gateway)
        val run = async { signIn.run(request, acceptsAuthCode = false) }
        runCurrent()
        signIn.answer((signIn.step as SignInStep.Code).id, mapOf("code" to "123456"))
        assertTrue("answer q-1 code=123456" in gateway.calls)
        gateway.failures = mapOf("code" to GatewayException.ServerError(409, "{}"))
        signIn.submitCode("abc")
        assertEquals(words(R.string.add_source_code_already), signIn.note)
        assertNull(signIn.answerProblem)
        signIn.cancel()
        assertEquals(SourceSignIn.Outcome.Cancelled, run.await())
        runCurrent()
        assertTrue("cancel flow-1" in gateway.calls)
    }

    // Signing in again

    private val group = SignInAgainGroup("example", "me", "studio", listOf("mail:me"), "mail")

    private fun TestScope.again(gateway: ScriptedSetupGateway) =
        SignInAgainFlow(group, "Studio", gateway, backgroundScope, backgroundScope, FakeSignInBrowser())

    @Test
    fun `signing in again renews the account it names`() = runTest {
        val gateway = gateway()
        gateway.records = listOf(finished("other", "me"))
        val flow = again(gateway)
        flow.start()
        settle()
        assertTrue(flow.stage is SignInAgainFlow.Stage.Done)
        assertEquals("me", gateway.signInRequests.single().accountId)
        assertTrue("finish studio example me" in gateway.calls)
    }

    @Test
    fun `refused credentials are entered again when signing in again too`() = runTest {
        val gateway = gateway(offer.copy(credentials = app))
        gateway.credentials = listOf(SourceCredentialsEntry("example-app", "Example", configured = true, spec = app))
        gateway.records = listOf(rejected)
        val flow = again(gateway)
        flow.start()
        settle()
        assertTrue((flow.stage as SignInAgainFlow.Stage.SignInFailed).problem.areCredentialsRejected)
        flow.changeCredentials()
        settle()
        assertTrue((flow.stage as SignInAgainFlow.Stage.Credentials).ask.opensOnFields)
        gateway.records = listOf(finished("me"))
        flow.submitCredentials(mapOf("secret" to "right"))
        settle()
        assertTrue("save example-app secret=right" in gateway.calls)
        assertTrue(flow.stage is SignInAgainFlow.Stage.Done)
        assertTrue("finish studio example me" in gateway.calls)
    }

    @Test
    fun `values that stand on a line of their own are set apart from a guide's text`() {
        val body = "Add **every** address:\n  • `http://localhost:1/cb`\n`https://g.example.org/cb`\n\nThen use `x` here.\n  • Redirect URI: `y`"
        assertEquals(
            listOf(
                GuidePart.Prose("Add **every** address:"),
                GuidePart.Values(listOf(GuidePart.Value("http://localhost:1/cb"), GuidePart.Value("https://g.example.org/cb"))),
                GuidePart.Prose("Then use `x` here."),
                GuidePart.Values(listOf(GuidePart.Value("y", "Redirect URI"))),
            ),
            guideParts(body),
        )
        assertEquals(listOf(GuidePart.Prose("One.\n\nTwo.")), guideParts("One.\n\nTwo."))
    }

    @Test
    fun `another account is not taken for the one that lapsed`() = runTest {
        val gateway = gateway()
        gateway.records = listOf(finished("other"))
        val flow = again(gateway)
        flow.start()
        settle()
        assertEquals(SignInAgainFlow.Stage.WrongAccount("other"), flow.stage)
        assertTrue(gateway.calls.none { it.startsWith("finish") })
    }

    @Test
    fun `an offline computer cannot sign in again`() = runTest {
        val gateway = gateway(offer.copy(hosts = listOf(SourceHost("laptop", "Laptop"))))
        val flow = again(gateway)
        flow.start()
        settle()
        assertEquals(SignInAgainFlow.Stage.Offline, flow.stage)
        assertTrue(gateway.signInRequests.isEmpty())
    }
}
