// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.annotation.StringRes
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.*
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the watch hook section shows, apart from the gateway it comes from. */
internal data class AccessHookState(
    /** Whether the gateway answered about the hook; it does not while Watches is off and none is set. */
    val available: Boolean = false,
    val hook: AccessConnectionHook? = null,
    /** The signing secret the gateway just made, on this page only and only until it is put away. */
    val secret: String? = null,
) {
    override fun toString() = "AccessHookState(available=$available, hook=$hook)"
}

/** One connection's page and the pages it opens. [notice] and [problem] say what the last change did. */
internal data class AccessConnectionState(
    val id: String,
    val overview: AccessOverview,
    /** Null until the gateway answered about agent hosts, which an older one never does. */
    val hosts: AccessHostIdentity? = null,
    val ownerActions: Boolean = false,
    val watches: Boolean = false,
    val page: Page = Page.DETAIL,
    val busy: Boolean = false,
    val notice: AccessWords? = null,
    val problem: AccessWords? = null,
    val check: AccessHostCheck? = null,
    /** The agent whose removal would hand it its person's default, while the owner chooses. */
    val fallback: AccessHostBinding.Agent? = null,
    /** What the page that changes an agent host is open for. */
    val change: AccessHostChange? = null,
    val hook: AccessHookState = AccessHookState(),
) {
    enum class Page { DETAIL, RENAME, MOVE, HOST, CHANGE, HOOK, BIND }

    val binding: AccessHostBinding? get() = hosts?.bindings?.firstOrNull { it.connectionId == id }
    val levels: List<AccessLevelSummary> get() = levelsByName(overview)

    fun detail(nowMillis: Long): AccessConnectionDetail? = AccessConnectionDetail.of(id, overview, nowMillis)
    fun levelName(levelId: String): String = overview.levels.firstOrNull { it.id == levelId }?.name.orEmpty()

    /** Another page starts without what was said on the last one, and a secret never outlives the page that showed it. */
    fun showing(page: Page): AccessConnectionState =
        copy(page = page, notice = null, problem = null, check = null, fallback = null, change = null, hook = hook.copy(secret = null))
}

/** What a connection's pages ask for. A `done` runs once the change went through. */
internal interface AccessConnectionActions {
    fun show(page: AccessConnectionState.Page) {}
    /** Opens the page that makes [change]. */
    fun open(change: AccessHostChange) {}
    fun rename(name: String) {}
    fun move(target: AccessLevelTarget) {}
    fun remove(alsoDelete: AccessLevelSummary?) {}
    fun checkHost(issuer: String) {}
    fun clearCheck() {}
    fun bindHost(issuer: String, audience: String) {}
    fun unbindHost() {}
    fun setAgent(person: String, agent: String, levelId: String?) {}
    fun setDefault(person: String, levelId: String?) {}
    fun removeAgent(agent: AccessHostBinding.Agent, acceptingDefault: Boolean = false) {}
    fun dismissFallback() {}
    fun setHook(url: String, done: () -> Unit = {}) {}
    fun rotateHook() {}
    fun testHook(hook: AccessConnectionHook) {}
    fun removeHook() {}
    fun putAwaySecret() {}
}

@HiltViewModel
internal class AccessConnectionViewModel(private val gateway: () -> AccessOwnerSession?) : ViewModel(), AccessConnectionActions {
    @Inject constructor(session: SessionManager, browser: StepUpBrowser) : this(session.accessOwner(browser))

    private val mutable = MutableStateFlow<AccessConnectionState?>(null)

    /** Null while no connection is open. */
    val state = mutable.asStateFlow()

    fun open(id: String, overview: AccessOverview, hosts: AccessHostIdentity?) {
        val owner = gateway() ?: return
        mutable.value = AccessConnectionState(id, overview, hosts, owner.ownerActions, owner.watches)
        viewModelScope.launch { reload(owner, id) }
    }

    fun close() { mutable.value = null }

    private fun change(id: String, edit: (AccessConnectionState) -> AccessConnectionState) =
        mutable.update { if (it?.id == id) edit(it) else it }

    override fun show(page: AccessConnectionState.Page) {
        val open = mutable.value ?: return
        change(open.id) { it.showing(page) }
        if (page == AccessConnectionState.Page.HOST || page == AccessConnectionState.Page.HOOK) viewModelScope.launch { gateway()?.let { loadHook(it, open.id) } }
    }

    override fun open(change: AccessHostChange) {
        mutable.value?.let { open -> change(open.id) { it.showing(AccessConnectionState.Page.CHANGE).copy(change = change) } }
    }

    override fun clearCheck() { mutable.value?.let { open -> change(open.id) { it.copy(check = null) } } }
    override fun dismissFallback() { mutable.value?.let { open -> change(open.id) { it.copy(fallback = null) } } }
    override fun putAwaySecret() { mutable.value?.let { open -> change(open.id) { it.copy(hook = it.hook.copy(secret = null)) } } }

    override fun rename(name: String) = run(R.string.access_conn_rename_failed, mapOf("not-found" to R.string.access_conn_gone), AccessConnectionState.Page.DETAIL) { owner, open ->
        owner.admin.connections.rename(open.id, name.trim())
        null
    }

    override fun move(target: AccessLevelTarget) = run(R.string.access_conn_move_failed, MOVE_REFUSALS, AccessConnectionState.Page.DETAIL) { owner, open ->
        val revision = open.detail(System.currentTimeMillis())?.grant?.revision ?: throw GatewayException.NotFound()
        owner.admin.connections.move(open.id, target, revision)
        null
    }

    /** Ends the connection, then deletes [alsoDelete]. A level the gateway still finds in use is kept, and the page says so. */
    override fun remove(alsoDelete: AccessLevelSummary?) {
        val open = mutable.value?.takeIf { !it.busy } ?: return
        val owner = gateway() ?: return
        val name = open.detail(System.currentTimeMillis())?.name.orEmpty()
        change(open.id) { it.copy(busy = true, notice = null, problem = null) }
        viewModelScope.launch {
            val problem = try {
                owner.admin.connections.remove(open.id)
                alsoDelete?.let { deleteLevel(owner, it, name) }.also { if (it == null) mutable.update { now -> now.takeIf { now?.id != open.id } } }
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) { accessActionFailure(error, R.string.access_conn_remove_failed) }
            reload(owner, open.id)
            change(open.id) { it.copy(busy = false, problem = problem) }
        }
    }

    private suspend fun deleteLevel(owner: AccessOwnerSession, level: AccessLevelSummary, connection: String): AccessWords? = try {
        owner.admin.deleteAccessLevel(level.id)
        null
    } catch (_: GatewayException.NotFound) { null }
    catch (error: CancellationException) { throw error }
    catch (error: Exception) {
        if (accessManagementErrorCode(error) == "level-in-use") accessWords(R.string.access_conn_level_kept, level.name)
        else accessWords(R.string.access_conn_level_not_deleted, connection, level.name)
    }

    override fun checkHost(issuer: String) {
        clearCheck()
        run(R.string.access_host_bind_failed, BINDING_REFUSALS) { owner, open ->
            val answer = owner.admin.connections.checkHost(issuer.trim())
            change(open.id) { it.copy(check = answer) }
            null
        }
    }

    override fun bindHost(issuer: String, audience: String) = run(R.string.access_host_bind_failed, BINDING_REFUSALS, AccessConnectionState.Page.HOST) { owner, open ->
        owner.admin.connections.bindHost(open.id, issuer.trim(), audience)
        null
    }

    override fun unbindHost() = run(R.string.access_host_bind_failed, BINDING_REFUSALS, AccessConnectionState.Page.DETAIL) { owner, open ->
        owner.admin.connections.unbindHost(open.id, owner.confirm)
        null
    }

    override fun setAgent(person: String, agent: String, levelId: String?) = run(R.string.access_host_agent_failed, HOST_AGENT_REFUSALS, AccessConnectionState.Page.HOST) { owner, open ->
        owner.admin.connections.setHostAgent(open.id, person, agent, levelId, owner.confirm)
        if (levelId == null) accessWords(R.string.access_host_agent_denied, hostAgentShortName(agent), person)
        else accessWords(R.string.access_host_agent_set, hostAgentShortName(agent), open.levelName(levelId), person)
    }

    override fun setDefault(person: String, levelId: String?) = run(R.string.access_host_default_failed, HOST_AGENT_REFUSALS, AccessConnectionState.Page.HOST) { owner, open ->
        if (levelId == null) owner.admin.connections.clearHostDefault(open.id, person)
        else owner.admin.connections.setHostDefault(open.id, person, levelId, owner.confirm)
        if (levelId == null) accessWords(R.string.access_host_default_cleared, person)
        else accessWords(R.string.access_host_default_set, person, open.levelName(levelId))
    }

    override fun removeAgent(agent: AccessHostBinding.Agent, acceptingDefault: Boolean) {
        dismissFallback()
        run(R.string.access_host_remove_failed, HOST_AGENT_REFUSALS, AccessConnectionState.Page.HOST) { owner, open ->
            try {
                owner.admin.connections.removeHostAgent(agent.id, acceptingDefault, owner.confirm)
                accessWords(if (acceptingDefault) R.string.access_host_agent_removed_default else R.string.access_host_agent_removed, hostAgentShortName(agent.agent), agent.person)
            } catch (error: GatewayException.ServerError) {
                // The gateway keeps an agent whose removal would hand it the default until the owner says which is meant.
                if (accessManagementErrorCode(error) != "default-would-apply" && error.body != "default-would-apply") throw error
                change(open.id) { it.copy(fallback = agent) }
                null
            }
        }
    }

    override fun setHook(url: String, done: () -> Unit) = run(R.string.access_hook_save_failed) { owner, open ->
        val saved = owner.admin.connections.setHook(open.id, url.trim(), owner.confirm)
        done()
        saved.secret?.let { secret -> change(open.id) { it.copy(hook = it.hook.copy(secret = secret)) } }
        accessWords(R.string.access_hook_saved, saved.hook.displayHost)
    }

    override fun rotateHook() = run(R.string.access_hook_rotate_failed) { owner, open ->
        val secret = owner.admin.connections.rotateHook(open.id, owner.confirm).secret
        change(open.id) { it.copy(hook = it.hook.copy(secret = secret)) }
        accessWords(R.string.access_hook_rotated)
    }

    override fun testHook(hook: AccessConnectionHook) = run(R.string.access_hook_test_failed) { owner, open ->
        owner.admin.connections.testHook(open.id).message(hook.displayHost)
    }

    override fun removeHook() = run(R.string.access_hook_remove_failed) { owner, open ->
        owner.admin.connections.removeHook(open.id)
        change(open.id) { it.copy(hook = it.hook.copy(secret = null)) }
        accessWords(R.string.access_hook_removed)
    }

    /**
     * Runs one change, reads the gateway again either way, and says what the change did. [then] is the page it
     * returns to; a refused one stays where it is, on what the gateway holds now.
     */
    private fun run(
        @StringRes fallback: Int, known: Map<String, Int> = emptyMap(), then: AccessConnectionState.Page? = null,
        action: suspend (AccessOwnerSession, AccessConnectionState) -> AccessWords?,
    ) {
        val open = mutable.value?.takeIf { !it.busy } ?: return
        val owner = gateway() ?: return
        change(open.id) { it.copy(busy = true, notice = null, problem = null) }
        viewModelScope.launch {
            var notice: AccessWords? = null
            var problem: AccessWords? = null
            var done = false
            try {
                notice = action(owner, open)
                done = true
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) { problem = accessActionFailure(error, fallback, known) }
            reload(owner, open.id)
            change(open.id) {
                // A removal the owner has yet to explain stays on its page.
                val shown = if (done && then != null && it.fallback == null) it.showing(then) else it
                shown.copy(busy = false, notice = notice, problem = problem ?: shown.problem)
            }
        }
    }

    /** Reads the overview and the hosts again. A read that fails keeps what is shown. */
    private suspend fun reload(owner: AccessOwnerSession, id: String) {
        val overview = optional { owner.admin.accessOverview() }
        val hosts = optional { owner.admin.connections.hostIdentity() }
        if (!owner.isCurrent()) return
        change(id) { it.copy(overview = overview ?: it.overview, hosts = hosts ?: it.hosts) }
        if (hosts?.bindings.orEmpty().any { it.connectionId == id }) loadHook(owner, id)
    }

    private suspend fun loadHook(owner: AccessOwnerSession, id: String) {
        try {
            val hook = owner.admin.connections.hook(id)
            if (owner.isCurrent()) change(id) { it.copy(hook = it.hook.copy(available = true, hook = hook)) }
        } catch (error: CancellationException) { throw error }
        catch (_: GatewayException.NotFound) { change(id) { it.copy(hook = AccessHookState()) } }
        catch (error: Exception) { change(id) { it.copy(problem = accessActionFailure(error, R.string.access_hook_load_failed)) } }
    }

    private suspend fun <T> optional(read: suspend () -> T): T? =
        try { read() } catch (error: CancellationException) { throw error } catch (_: Exception) { null }
}
