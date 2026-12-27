// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.sourcesetup.AddSourceRequest
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInRequest
import dev.omnesis.android.transport.sourcesetup.SignInReturnOptions
import dev.omnesis.android.transport.sourcesetup.SignInStep
import dev.omnesis.android.transport.sourcesetup.SourceSetupClient
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Adding a source to a computer and signing in again, against a live gateway. */
class AddSourceLiveE2ETest {
    private lateinit var live: LiveGateway
    private lateinit var admin: AdminClient
    private lateinit var setup: SourceSetupClient
    private val study get() = live.fixture.studyDeviceId
    private val hall get() = live.fixture.hallDeviceId
    private val account = "maya.reeves@example.com"

    @Before
    fun setUp() {
        live = LiveGateway.open()
        admin = AdminClient(live.http)
        setup = SourceSetupClient(live.http)
    }

    private suspend fun offer(id: String) = setup.sourceOffers().single { it.id == id }

    /** Starts a sign-in and reads it until the computer has asked its question. */
    private suspend fun signIn(sourceType: String, returns: SignInReturnOptions = SignInReturnOptions()): Pair<String, SignInStep> {
        val flow = setup.startSignIn(SignInRequest(sourceType = sourceType, deviceId = study, returns = returns))
        val record = eventually("the question", { setup.signIn(flow) }) { it.pendingChallenge != null }
        return flow to SignInStep.of(record, acceptsAuthCode = offer(sourceType).acceptsAuthCode)
    }

    private suspend fun finished(flow: String): SignInRecord {
        val record = eventually("the sign-in to end", { setup.signIn(flow) }) { it.state == "completed" }
        assertEquals(listOf(account), record.accountIds)
        assertEquals("2027-06-01T00:00:00.000Z", record.accessEndsAt)
        assertEquals("Older items arrive later", record.notices.single().title)
        return record
    }

    @Test
    fun theCatalogueSaysWhatEachComputerCanAdd() = runBlocking<Unit> {
        val folder = offer("example-folder")
        assertEquals(setOf(study, hall), folder.hosts.map { it.id }.toSet())
        assertEquals("replicated", folder.multiDeviceMode)
        assertEquals("Folder", folder.params.single().label)
        assertTrue(folder.params.single().run { required && isMemberScoped })
        assertTrue(folder.hasDiscover && folder.hasResolveAccountId)
        assertTrue(offer("example-mail").run { hasAuthFlow && acceptsAuthCode })
        assertTrue(setup.sourceOffers().any { it.id == "gmail" && it.summary.isNotBlank() })
        val computer = setup.hostDevices().single { it.id == study }
        assertEquals("study computer", computer.name)
        assertEquals("collector", computer.kind)
        assertEquals(true, computer.online)
        assertTrue("example-folder" in computer.hostableSourceTypes.orEmpty())
        assertTrue(setup.listedSources().any { it.isHostedBy(study) && it.type == "example-mail" })
        assertTrue("example-mail:$account" in setup.runningSourceIds(study))
        assertTrue(setup.gatewayOrigin().startsWith("https://"))
    }

    @Test
    fun aSharedSourceIsAddedJoinedAndResumed() = runBlocking<Unit> {
        val refused = setup.check("folder", "notes", "example-folder", study)
        assertFalse(refused.valid)
        assertEquals("Give the folder's full path.", refused.problem)
        assertTrue(setup.check("folder", "/srv/notes", "example-folder", study).valid)
        assertEquals(listOf("notes"), setup.discoverAccounts("example-folder", study))
        assertEquals("notes", setup.resolveAccount("example-folder", study, mapOf("folder" to "/srv/notes")))
        val id = setup.addSource(
            AddSourceRequest(study, "example-folder", listOf("notes"), params = mapOf("folder" to "/srv/notes")),
        ).single()
        try {
            suspend fun listed() = setup.listedSources().single { it.id == id }
            assertTrue(hall in listed().joinCandidates.orEmpty())
            setup.joinSource(id, hall, mapOf("folder" to "/home/hall/notes"))
            assertEquals(setOf(study, hall), listed().members.toSet())
            setup.changeMemberParams(id, hall, mapOf("folder" to "/home/hall/other"))
            admin.patchSource(id, enabled = false)
            assertFalse(listed().enabled)
            setup.resumeSource(id)
            assertTrue(listed().enabled)
        } finally {
            admin.removeSourceCompletely(id)
        }
    }

    @Test
    fun aSourceAddedOnOneComputerBecomesShared() = runBlocking<Unit> {
        val id = "example-calendar:$account"
        assertEquals("exclusive", setup.listedSources().single { it.id == id }.multiDeviceMode)
        setup.changeMode(id, "replicated")
        assertEquals("replicated", setup.listedSources().single { it.id == id }.multiDeviceMode)
    }

    @Test
    fun credentialsAreAskedForOnceAndKeptOnTheComputer() = runBlocking<Unit> {
        val missing = setup.credentialsEntries(study).single { it.fileKey == "ledger" }
        assertFalse(missing.configured)
        assertEquals(listOf("clientId", "clientSecret"), missing.spec.fields.map { it.name })
        assertTrue(missing.spec.fields.last().secret)
        assertTrue(missing.spec.expanding("https://omnesis.example.com").steps.single().body.contains("https://omnesis.example.com/oauth/callback"))
        setup.saveCredentials("ledger", study, mapOf("clientId" to "fictional", "clientSecret" to "fictional"))
        assertTrue(setup.credentialsEntries(study).single { it.fileKey == "ledger" }.configured)
        assertFalse(setup.credentialsEntries(hall).single { it.fileKey == "ledger" }.configured)
    }

    @Test
    fun aPageThatReturnsToTheComputerSaysSo() = runBlocking<Unit> {
        val (flow, step) = signIn("example-mail")
        val page = step as SignInStep.Page
        assertEquals("Sign in to Example", page.title)
        assertTrue(page.url.startsWith("https://example.com/authorize"))
        assertTrue(page.finishesOnCollector)
        assertTrue(page.acceptsPaste)
        setup.sendSignInCode(flow, "fictional-code")
        finished(flow)
        Unit
    }

    @Test
    fun anotherWayIsTakenWhenItIsAskedFor() = runBlocking<Unit> {
        val (caught, first) = signIn("example-files")
        val page = first as SignInStep.Page
        assertNull(page.signInPage)
        val skip = checkNotNull(page.otherWay)
        setup.cancelSignIn(caught)

        val (flow, second) = signIn("example-files", SignInReturnOptions(skip = skip))
        assertTrue(checkNotNull((second as SignInStep.Page).signInPage).endsWith("/return"))
        setup.cancelSignIn(flow)
    }

    @Test
    fun aCodeAndAWidgetAreAnswered() = runBlocking<Unit> {
        val (codeFlow, code) = signIn("example-calendar")
        assertEquals("Six digits", (code as SignInStep.Code).challenge.patternHint)
        assertEquals(409, failure<GatewayException.ServerError> { setup.answerSignIn(codeFlow, "another", mapOf("code" to "123456")) }.status)
        setup.answerSignIn(codeFlow, code.id, mapOf("code" to "123456"))
        finished(codeFlow)

        val (widgetFlow, widget) = signIn("example-ledger")
        assertEquals("fictional-widget", (widget as SignInStep.Widget).kind)
        assertEquals("fictional-link-token", widget.payload["linkToken"])
        setup.sendWidgetResult(widgetFlow, "fictional-token", JsonObject(emptyMap()))
        finished(widgetFlow)
        Unit
    }

    @Test
    fun aCancelledSignInEnds() = runBlocking<Unit> {
        val (flow, _) = signIn("example-mail")
        setup.cancelSignIn(flow)
        val record = setup.signIn(flow)
        assertEquals("error", record.state)
        assertEquals("user-cancelled", record.errorDetail?.code)
    }

    /** The statuses name the account, which is what puts both sources under one sign-in. */
    @Test
    fun signingInAgainClearsEverySourceOfTheAccount() = runBlocking<Unit> {
        suspend fun mine() = admin.syncStatus().filter { it.providerId == "example:$account" }
        val lapsed = mine()
        assertEquals(setOf("example-mail:$account", "example-calendar:$account"), lapsed.map { it.sourceId }.toSet())
        assertTrue(lapsed.all { it.state == "needs-auth" && it.deviceId == study })
        setup.finishSigningInAgain(study, "example", account)
        val cleared = eventually("both sources to recover", { mine() }) { all -> all.none { it.state == "needs-auth" } }
        assertNull(cleared.firstOrNull { it.state == "needs-auth" })
    }
}
