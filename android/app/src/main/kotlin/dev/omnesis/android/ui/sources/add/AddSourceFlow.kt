// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.omnesis.android.R
import dev.omnesis.android.session.SignInBrowser
import dev.omnesis.android.transport.SettingDraft
import dev.omnesis.android.transport.sourcesetup.AddSourceRequest
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.ListedSource
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SignInRequest
import dev.omnesis.android.transport.sourcesetup.SourceHost
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.transport.sourcesetup.SourceSetupGateway
import dev.omnesis.android.transport.sourcesetup.SourceSetupGuide
import kotlin.reflect.KClass
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** What adding a source came to, one line for every source it touched. */
data class AddSourceReport(
    val lines: List<Line> = emptyList(),
    /** What the provider wanted said once the sign-in was through. */
    val notices: List<SignInRecord.Notice> = emptyList(),
    val accessEndsAt: String? = null,
) {
    data class Line(val title: Words, val detail: Words? = null, val isRefusal: Boolean = false)

    fun with(title: Words, detail: Words? = null) = copy(lines = lines + Line(title, detail))

    fun refusing(name: String, reason: Words) =
        copy(lines = lines + Line(words(R.string.add_source_refused_title, name), reason, isRefusal = true))

    fun joining(name: String, device: SourceHost, mode: String) =
        with(words(R.string.add_source_joined_title, device.name, name), joinMeaning(mode, device.name))
}

/**
 * Adding one source, from picking it in the catalogue to what came of it. Its state is snapshot
 * state, which the screens read directly; [scope] runs its requests, one at a time.
 */
class AddSourceFlow(
    offer: SourceOffer,
    private var catalogue: SetupCatalogue,
    private val gateway: SourceSetupGateway,
    private val scope: CoroutineScope,
    private val detached: CoroutineScope,
    private val browser: SignInBrowser,
    /** Called when the sources the gateway lists have changed. */
    private val onChange: () -> Unit = {},
) : SignInHost {
    var offer by mutableStateOf(offer)
        private set

    sealed interface Stage {
        data class Working(val text: Words) : Stage

        /** Set up from the source's own companion app. */
        data class Guide(val guide: SourceSetupGuide?) : Stage

        data class Join(val source: ListedSource, val hostName: String, val candidates: List<HostDevice>, val members: List<HostDevice>) : Stage

        data class Configure(val source: ListedSource, val members: List<HostDevice>) : Stage

        data class Enable(val source: ListedSource, val mode: String) : Stage

        /** [problem] is why the source could not move to another computer. */
        data class Exclusive(
            val source: ListedSource,
            val hostName: String,
            val candidates: List<HostDevice>,
            val problem: Words? = null,
        ) : Stage

        data class Paused(val source: ListedSource, val hostName: String) : Stage

        /** No connected computer can collect the source. */
        data object NoComputer : Stage

        /** [problem] is why the computer that was picked cannot be used. */
        data class PickComputer(val hosts: List<SourceHost>, val problem: Words? = null) : Stage

        data object Form : Stage

        data class Choose(val offer: AccountOffer) : Stage

        data class Credentials(val ask: CredentialsAsk) : Stage

        data class SigningIn(val signIn: SourceSignIn) : Stage

        data class SignInFailed(val problem: SignInProblem) : Stage

        data class Done(val report: AddSourceReport) : Stage

        data class Notice(val text: Words) : Stage

        data class Failed(val text: Words) : Stage
    }

    /** Changing one computer's part in a source that exists already. */
    private data class MemberChange(val source: ListedSource, val isJoin: Boolean)

    private var shownStage by mutableStateOf<Stage>(Stage.Working(words(R.string.add_source_checking)))
    var stage: Stage
        get() = shownStage
        private set(next) {
            if (next !is Stage.Working && next !is Stage.NoComputer) {
                if (firstPage == null) firstPage = next::class
                if (firstPage != next::class) hasLeftFirstPage = true
            }
            shownStage = next
        }

    /** The kind of page the setup began with. */
    private var firstPage: KClass<out Stage>? = null
    private var hasLeftFirstPage = false

    /** Whether the page says what the source is: the first one does, unless it is a sign-in or how the setup ended. */
    val introducesSource: Boolean
        get() = when (stage) {
            is Stage.SigningIn, is Stage.SignInFailed, is Stage.Done, is Stage.Notice, is Stage.Failed -> false
            else -> !hasLeftFirstPage && (firstPage == null || firstPage == stage::class)
        }

    var device by mutableStateOf<SourceHost?>(null)
        private set
    var form by mutableStateOf(AddSourceForm.memberOf(offer))
        private set
    var isCheckingForm by mutableStateOf(false)
        private set
    var isSavingCredentials by mutableStateOf(false)
        private set
    var credentialsProblem by mutableStateOf<Words?>(null)
        private set

    private var hosts: List<SourceHost> = emptyList()
    private var memberChange: MemberChange? = null

    /** The computer that takes the source on once its mode is enabled. */
    private var joinAfterEnabling: SourceHost? = null
    private var runningIds: Set<String> = emptySet()
    private var accountCredentials: Map<String, String>? = null

    /** What was picked in the credentials guide, for when they have to be entered again. */
    private var credentialChoices: Map<String, String> = emptyMap()
    private var signedIn: SignInRecord? = null
    private var work: Job? = null
    private var hasLeft = false

    /** Opens the stage the source's present state calls for. */
    fun start() {
        stage = when (val state = if (offer.hasSetupGuide) null else catalogue.state(offer)) {
            null -> Stage.Guide(offer.setupGuide)
            SourceSetupState.Add -> return pick(offer.hosts)
            is SourceSetupState.Accounts -> return pick(state.hosts ?: offer.hosts)
            is SourceSetupState.Paused -> Stage.Paused(state.source, state.hostName)
            is SourceSetupState.Join -> Stage.Join(state.source, state.hostName, state.candidates, state.members)
            is SourceSetupState.Enable -> Stage.Enable(state.source, state.mode)
            is SourceSetupState.Exclusive -> Stage.Exclusive(state.source, state.hostName, state.candidates)
            is SourceSetupState.Configure -> Stage.Configure(state.source, state.members)
            is SourceSetupState.Configured -> Stage.Notice(words(R.string.add_source_already_set_up, offer.name, state.hostName))
        }
    }

    /** Goes on by itself once a computer can collect the source, while the page still says that none can. */
    suspend fun lookForComputer() {
        if (stage != Stage.NoComputer) return
        val found = try {
            gateway.catalogue()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            return
        }
        val offered = found.offers.firstOrNull { it.id == offer.id && it.hosts.isNotEmpty() } ?: return
        if (stage != Stage.NoComputer || hasLeft) return
        catalogue = found
        offer = offered
        start()
    }

    /** Leaves the flow, and stops a sign-in that is still running. */
    fun leave() {
        hasLeft = true
        (stage as? Stage.SigningIn)?.signIn?.cancel()
    }

    /** Runs one request at a time, and drops what comes back after leaving. */
    private fun perform(whileWorking: Stage?, action: suspend () -> Stage?) {
        if (work?.isActive == true || hasLeft) return
        whileWorking?.let { stage = it }
        work = scope.launch {
            val next = try {
                action()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                Stage.Failed(failureWords(error))
            }
            // The next stage may start work of its own.
            work = null
            if (!hasLeft && next != null) goTo(next)
        }
    }

    private fun goTo(next: Stage) {
        stage = next
        if (next is Stage.SigningIn) follow(next.signIn)
    }

    private fun checking() = Stage.Working(words(R.string.add_source_checking))

    private fun adding() = Stage.Working(words(R.string.add_source_adding))

    // Choosing a computer

    private fun pick(from: List<SourceHost>) {
        hosts = from
        when (from.size) {
            0 -> stage = Stage.NoComputer
            1 -> use(from.single())
            else -> stage = Stage.PickComputer(from)
        }
    }

    /** Goes on with the source on [host]. */
    fun use(host: SourceHost) = perform(checking()) {
        try {
            runningIds = gateway.runningSourceIds(host.id)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if (hosts.size > 1) return@perform Stage.PickComputer(hosts, failureWords(error))
            throw error
        }
        device = host
        form = AddSourceForm.adding(offer, catalogue.devices.firstOrNull { it.id == host.id })
        if (form.isEmpty) afterForm(host) else Stage.Form
    }

    // A source that exists already

    fun join(source: ListedSource, from: HostDevice) = change(MemberChange(source, isJoin = true), from)

    fun configure(source: ListedSource, on: HostDevice) = change(MemberChange(source, isJoin = false), on)

    private fun change(change: MemberChange, on: HostDevice) {
        if (work?.isActive == true) return
        val host = SourceHost(on.id, on.name)
        device = host
        memberChange = change
        form = AddSourceForm.memberOf(offer)
        if (form.isEmpty) perform(adding()) { apply(change, host) } else stage = Stage.Form
    }

    private suspend fun apply(change: MemberChange, device: SourceHost): Stage {
        val source = change.source
        if (!change.isJoin) {
            gateway.changeMemberParams(source.id, device.id, form.params)
            onChange()
            return Stage.Done(
                AddSourceReport().with(words(R.string.add_source_updated_title, device.name), words(R.string.add_source_updated_tail)),
            )
        }
        gateway.joinSource(source.id, device.id, form.params)
        onChange()
        return Stage.Done(AddSourceReport().joining(named(source.id), device, source.multiDeviceMode))
    }

    fun enable(source: ListedSource, mode: String) = perform(checking()) {
        gateway.changeMode(source.id, mode)
        onChange()
        joinAfterEnabling?.let { return@perform joinEnabled(source, it, mode) }
        catalogue = catalogue.copy(sources = gateway.listedSources())
        when (val state = catalogue.state(offer)) {
            is SourceSetupState.Join -> Stage.Join(state.source, state.hostName, state.candidates, state.members)
            is SourceSetupState.Configure -> Stage.Configure(state.source, state.members)
            else -> Stage.Notice(words(R.string.add_source_now_shared, named(source.id)))
        }
    }

    private suspend fun joinEnabled(source: ListedSource, device: SourceHost, mode: String): Stage = Stage.Done(
        try {
            gateway.joinSource(source.id, device.id, memberParams)
            onChange()
            signInReport().joining(named(source.id), device, mode)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            signInReport().with(words(R.string.add_source_now_shared, named(source.id))).refusing(named(source.id), failureWords(error))
        },
    )

    fun resume(source: ListedSource, hostName: String) = perform(checking()) {
        gateway.resumeSource(source.id)
        onChange()
        Stage.Done(AddSourceReport().with(words(R.string.add_source_resumed_title, named(source.id)), words(R.string.add_source_resumed_tail, hostName)))
    }

    /** Hands the one source there can be to another computer. */
    fun move(source: ListedSource, to: HostDevice) {
        val before = stage as? Stage.Exclusive ?: return
        perform(checking()) {
            try {
                gateway.moveSource(source.id, to.id)
                onChange()
                Stage.Done(AddSourceReport().with(words(R.string.source_admin_move_done, named(source.id), to.name)))
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                before.copy(problem = failureWords(error))
            }
        }
    }

    // The form, and the accounts it leads to

    fun editValue(name: String, value: String) {
        form = form.withValue(name, value)
    }

    fun editSetting(name: String, draft: SettingDraft?) {
        form = form.withDraft(name, draft)
    }

    /** Checks the form here and on the computer, then goes on. */
    fun submitForm() {
        val device = device ?: return
        if (work?.isActive == true) return
        form = form.copy(problems = form.localProblems())
        if (form.problems.isNotEmpty()) return
        isCheckingForm = true
        perform(null) {
            try {
                val problems = objections(device)
                form = form.copy(problems = problems)
                if (problems.isNotEmpty() || hasLeft) return@perform null
            } finally {
                isCheckingForm = false
            }
            val change = memberChange ?: return@perform afterForm(device)
            stage = adding()
            apply(change, device)
        }
    }

    private suspend fun objections(device: SourceHost): Map<String, Words> = buildMap {
        for (check in form.checks) {
            try {
                val verdict = gateway.check(check.name, check.value, offer.id, device.id)
                if (!verdict.valid) put(check.name, verdict.problem?.let(Words::Said) ?: words(R.string.add_source_param_invalid))
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                put(check.name, failureWords(error))
            }
        }
    }

    private suspend fun afterForm(device: SourceHost): Stage? {
        if (offer.hasDiscover && (offer.hasAuthFlow || offer.authType == "local")) return discover(device)
        if (offer.hasAuthFlow) return beforeSignIn(device)
        stage = adding()
        if (offer.authType != "local" || !offer.hasResolveAccountId) return register(listOf("local"), device)
        return register(listOf(gateway.resolveAccount(offer.id, device.id, form.params)), device)
    }

    private suspend fun discover(device: SourceHost): Stage? {
        stage = Stage.Working(words(R.string.add_source_discovering, offer.name))
        val accounts = try {
            gateway.discoverAccounts(offer.id, device.id)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if (!offer.hasAuthFlow) throw error
            return beforeSignIn(device)
        }
        val (added, fresh) = accounts.partition { "${offer.id}:$it" in runningIds }
        return when {
            fresh.isNotEmpty() -> Stage.Choose(AccountOffer(fresh, added, isFromSignIn = false))
            offer.hasAuthFlow -> beforeSignIn(device)
            accounts.isEmpty() -> Stage.Failed(words(R.string.add_source_not_found, offer.name, device.name))
            else -> Stage.Notice(words(R.string.add_source_all_added, offer.name, device.name))
        }
    }

    /** Adds the accounts the person ticked. */
    fun add(accounts: List<String>) {
        val device = device ?: return
        if (accounts.isNotEmpty()) perform(adding()) { register(accounts, device) }
    }

    /** Signs in to an account other than the ones offered. */
    fun connectDifferentAccount() = retrySignIn()

    // Signing in

    private suspend fun beforeSignIn(device: SourceHost): Stage {
        accountCredentials = null
        val ask = gateway.credentialsBefore(offer, device) { catalogue.source(offer, it) != null }
        return ask?.let { Stage.Credentials(it) } ?: newSignIn()
    }

    private fun newSignIn() = Stage.SigningIn(SourceSignIn(gateway, detached, browser))

    override fun submitCredentials(fields: Map<String, String>) {
        val ask = (stage as? Stage.Credentials)?.ask ?: return
        val device = device ?: return
        credentialsProblem = null
        credentialChoices = ask.choicesIn(fields)
        if (ask.isAccount) {
            accountCredentials = fields
            goTo(newSignIn())
            return
        }
        isSavingCredentials = true
        perform(null) {
            try {
                gateway.saveCredentials(ask.spec.fileKey, device.id, fields)
                newSignIn()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                credentialsProblem = failureWords(error)
                null
            } finally {
                isSavingCredentials = false
            }
        }
    }

    override fun retrySignIn() {
        val device = device ?: return
        perform(Stage.Working(words(R.string.add_source_starting))) { beforeSignIn(device) }
    }

    override fun changeCredentials() {
        offer.credentials?.let { askForCredentials(it.fileKey, again = true) }
    }

    private fun askForCredentials(fileKey: String, again: Boolean = false) {
        val device = device ?: return
        perform(checking()) {
            gateway.credentialsUnder(fileKey, device)
                ?.let { Stage.Credentials(it.copy(opensOnFields = again, choices = credentialChoices)) }
                ?: Stage.Failed(words(R.string.add_source_error_fallback))
        }
    }

    private fun follow(signIn: SourceSignIn) {
        val device = device ?: return
        signedIn = null
        val request = SignInRequest(
            sourceType = offer.id,
            deviceId = device.id,
            params = form.params.ifEmpty { null },
            credentials = accountCredentials,
        )
        scope.launch {
            val outcome = signIn.run(request, offer.acceptsAuthCode)
            if (!hasLeft && (stage as? Stage.SigningIn)?.signIn === signIn) settle(outcome)
        }
    }

    private fun settle(outcome: SourceSignIn.Outcome) {
        when (outcome) {
            SourceSignIn.Outcome.Cancelled -> Unit
            is SourceSignIn.Outcome.Failed -> {
                val missing = outcome.problem.missingCredentials
                if (missing != null) askForCredentials(missing) else stage = Stage.SignInFailed(outcome.problem)
            }
            is SourceSignIn.Outcome.Finished -> {
                val record = outcome.record
                if (record.accountIds.isEmpty()) {
                    stage = Stage.SignInFailed(SignInProblem(words(R.string.add_source_sign_in_failed)))
                    return
                }
                signedIn = record
                val next = AccountOffer.afterSignIn(record.accountIds, offer, catalogue)
                if (next.choose != null) stage = Stage.Choose(next.choose) else add(next.add)
            }
        }
    }

    // Adding

    private val memberParams get() = form.params.filterKeys { it in offer.memberNames }

    /** The source's name, with its account when it has one of its own. */
    private fun named(sourceId: String): String = accountOf(sourceId)?.let { "${offer.name} ($it)" } ?: offer.name

    /** The account of a source; null for one that has none of its own. */
    private fun accountOf(sourceId: String): String? = sourceId.substringAfter(':', "").takeUnless { it.isEmpty() || it == "local" }

    private fun signInReport() = AddSourceReport(notices = signedIn?.notices.orEmpty(), accessEndsAt = signedIn?.accessEndsAt)

    /**
     * Settles every account on the chosen computer. One that cannot be is reported beside the ones
     * that were, instead of stopping them.
     */
    private suspend fun register(accounts: List<String>, device: SourceHost): Stage {
        val known = accounts.mapNotNull { catalogue.source(offer, it) }
        val fresh = accounts.filter { catalogue.source(offer, it) == null }
        val only = known.singleOrNull()?.takeIf { fresh.isEmpty() }
        if (only != null && needsModeFirst(only, device)) {
            joinAfterEnabling = device
            return Stage.Enable(only, offer.multiDeviceMode)
        }
        var report = signInReport()
        for (source in known) report = settle(source, device, report)
        if (fresh.isNotEmpty()) report = add(fresh, device, report)
        onChange()
        return if (report.lines.isEmpty()) Stage.Notice(words(R.string.add_source_already_set_up, offer.name, device.name)) else Stage.Done(report)
    }

    /**
     * Whether the one source there is has to take on its type's way of sharing before this computer
     * can join it.
     */
    private fun needsModeFirst(source: ListedSource, device: SourceHost) =
        offer.singleInstance && offer.multiDeviceMode != "exclusive" && source.multiDeviceMode == "exclusive" &&
            source.enabled && !source.isHostedBy(device.id)

    private suspend fun settle(source: ListedSource, device: SourceHost, report: AddSourceReport): AddSourceReport = try {
        when (val choice = ExistingAccountChoice.of(source, device.id, catalogue)) {
            is ExistingAccountChoice.Refused -> report.refusing(named(source.id), choice.reason)
            ExistingAccountChoice.Member ->
                if (signedIn == null) {
                    report.refusing(named(source.id), words(R.string.add_source_refused_member, device.name))
                } else {
                    // The computer still runs on the sign-in this one replaced.
                    gateway.finishSigningInAgain(device.id, offer.provider.id, source.accountId)
                    report.with(words(R.string.add_source_already_connected, accountOf(source.id) ?: offer.name), words(R.string.add_source_renewed_tail))
                }
            ExistingAccountChoice.Join -> {
                gateway.joinSource(source.id, device.id, memberParams)
                report.joining(named(source.id), device, source.multiDeviceMode)
            }
        }
    } catch (error: CancellationException) {
        throw error
    } catch (error: Exception) {
        report.refusing(named(source.id), failureWords(error))
    }

    private suspend fun add(accounts: List<String>, device: SourceHost, report: AddSourceReport): AddSourceReport = try {
        val added = gateway.addSource(
            AddSourceRequest(device.id, offer.id, accounts, form.params.ifEmpty { null }, form.chosenSettings.ifEmpty { null }),
        )
        added.fold(report) { so, id -> so.with(words(R.string.add_source_added_title, offer.name), connectedAs(accountOf(id))) }
    } catch (error: CancellationException) {
        throw error
    } catch (error: Exception) {
        accounts.fold(report) { so, account -> so.refusing(named("${offer.id}:$account"), failureWords(error)) }
    }
}
