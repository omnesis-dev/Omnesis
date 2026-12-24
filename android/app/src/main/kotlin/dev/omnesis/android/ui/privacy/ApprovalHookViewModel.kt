// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.ApprovalHookGrant
import dev.omnesis.android.transport.dto.ApprovalHookSettings
import dev.omnesis.android.transport.http.GatewayStepUpException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.net.URI
import javax.inject.Inject

/** The form that sets the hook up. Changing where details go, or how decisions are checked, takes back the consent. */
data class ApprovalHookForm(
    val url: String = "",
    val signed: Boolean = true,
    val publicKey: String = "",
    val trusted: Boolean = false,
) {
    val isFilledIn: Boolean get() = url.isNotBlank() || publicKey.isNotBlank()

    val isComplete: Boolean get() = trusted && isHttps(url) && (!signed || publicKey.isNotBlank())

    fun url(value: String) = copy(url = value, trusted = trusted && value == url)
    fun signed(value: Boolean) = copy(signed = value, trusted = trusted && value == signed)
    fun publicKey(value: String) = copy(publicKey = value, trusted = trusted && value == publicKey)

    companion object {
        fun of(settings: ApprovalHookSettings) = ApprovalHookForm(
            url = settings.url.orEmpty(),
            signed = !settings.enabled || settings.publicKey != null,
            publicKey = settings.publicKey.orEmpty(),
        )

        private fun isHttps(text: String): Boolean = runCatching {
            URI(text.trim()).let { it.scheme.equals("https", ignoreCase = true) && !it.host.isNullOrEmpty() }
        }.getOrDefault(false)
    }
}

data class ApprovalHookUiState(
    val settings: ApprovalHookSettings? = null,
    val loading: Boolean = true,
    val error: Throwable? = null,
    /** The gateway is older than approval hooks. */
    val unsupported: Boolean = false,
    val editing: Boolean = false,
    val form: ApprovalHookForm = ApprovalHookForm(),
    val busy: Boolean = false,
    val notice: PolicyNotice? = null,
    /**
     * The credential the last change returned. It is held here only: the gateway never sends it
     * again, and nothing stores it.
     */
    val credential: String? = null,
) {
    val canSubmit: Boolean get() = !busy && form.isComplete

    /** Settings the gateway just gave, with the form set to them. A hook that is off opens on its form. */
    fun showing(next: ApprovalHookSettings) =
        copy(settings = next, form = ApprovalHookForm.of(next), editing = !next.enabled, error = null, unsupported = false)

    override fun toString(): String = "ApprovalHookUiState(settings=$settings, editing=$editing, busy=$busy)"
}

@HiltViewModel
class ApprovalHookViewModel @Inject constructor(private val gateway: ApprovalHookGateway) : ViewModel() {
    private val _state = MutableStateFlow(ApprovalHookUiState())
    val state = _state.asStateFlow()

    fun load() {
        if (_state.value.busy) return
        _state.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            val read = attempt { gateway.read() }
            _state.update { current ->
                read.fold(
                    onSuccess = { fresh ->
                        // A refresh never replaces a form being filled in, or a credential still to be saved.
                        val inUse = current.busy || current.credential != null || (current.editing && current.form.isFilledIn)
                        if (current.settings != null && inUse) current.copy(loading = false)
                        else current.showing(fresh).copy(loading = false)
                    },
                    onFailure = { error ->
                        current.copy(
                            loading = false,
                            unsupported = error is GatewayException.NotFound,
                            error = error.takeUnless { it is GatewayException.NotFound },
                        )
                    },
                )
            }
        }
    }

    fun edit() = _state.update { it.copy(editing = true, notice = null) }

    fun cancelEditing() = _state.update { current ->
        current.settings?.let { current.showing(it).copy(notice = null) } ?: current
    }

    fun change(form: ApprovalHookForm) = _state.update { it.copy(form = form) }

    fun save() {
        val current = _state.value
        if (!current.canSubmit) return
        val form = current.form
        grant(R.string.approval_hook_turned_on) {
            gateway.save(form.url.trim(), form.publicKey.trim().takeIf { form.signed })
        }
    }

    fun rotate() = grant(R.string.approval_hook_rotated) { gateway.rotate() }

    fun disable() = perform {
        gateway.disable()
        _state.update {
            it.showing(ApprovalHookSettings(enabled = false))
                .copy(credential = null, notice = PolicyNotice(R.string.approval_hook_turned_off, failed = false))
        }
    }

    fun forgetCredential() = _state.update { it.copy(credential = null, notice = null) }

    private fun grant(done: Int, request: suspend () -> ApprovalHookGrant) = perform {
        val grant = request()
        _state.update {
            it.showing(grant.settings)
                .copy(credential = grant.bearerToken, notice = PolicyNotice(done, failed = false))
        }
    }

    /** Runs one change at a time, and says why when it did not happen. */
    private fun perform(work: suspend () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, notice = null) }
        viewModelScope.launch {
            val notice = attempt(work).exceptionOrNull()?.let(::approvalHookFailure)?.let { PolicyNotice(it, failed = true) }
            _state.update { it.copy(busy = false, notice = notice ?: it.notice) }
        }
    }
}

/** What a refused change says, or null when the owner closed the passkey page. */
internal fun approvalHookFailure(error: Throwable): PolicyMessage? = when {
    error is GatewayStepUpException -> when (error.reason) {
        GatewayStepUpException.Reason.CANCELLED -> null
        GatewayStepUpException.Reason.NOT_CONFIRMED -> PolicyMessage.Own(R.string.approval_hook_not_confirmed)
        GatewayStepUpException.Reason.UNAVAILABLE -> PolicyMessage.Own(R.string.approval_hook_locked)
        GatewayStepUpException.Reason.UNEXPECTED -> PolicyMessage.Own(R.string.approval_hook_unexpected)
    }
    error is GatewayException.Forbidden && error.code == "STEP_UP_UNAVAILABLE" ->
        PolicyMessage.Own(R.string.approval_hook_locked)
    needsHttps(error) -> PolicyMessage.Own(R.string.approval_hook_https_required)
    error is GatewayException.ServerError -> gatewaySentence(error) ?: PolicyMessage.Own(R.string.approval_hook_failed)
    error is GatewayException && error !is GatewayException.Network -> PolicyMessage.Own(R.string.approval_hook_failed)
    else -> PolicyMessage.Own(R.string.policy_error_unreachable)
}

/** The gateway keeps the hook to HTTPS connections, since its answers carry the credential. */
internal fun needsHttps(error: Throwable): Boolean =
    (error as? GatewayException.ServerError)?.code == "HTTPS_REQUIRED"
