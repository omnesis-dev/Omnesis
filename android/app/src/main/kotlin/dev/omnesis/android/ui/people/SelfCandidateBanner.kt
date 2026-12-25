// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import android.content.Context
import android.content.res.Resources
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.SelfCandidate
import dev.omnesis.android.ui.common.classifyGatewayError
import dev.omnesis.android.ui.common.gatewayErrorDetail
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The gateway calls and the on-phone memory behind the "Is this you?" banner. */
internal interface SelfCandidateGateway {
    suspend fun candidate(): SelfCandidate?
    suspend fun choose(email: String)
    fun isDismissed(email: String): Boolean
    fun dismiss(email: String)
}

private class SessionSelfCandidateGateway(
    private val session: SessionManager,
    context: Context,
) : SelfCandidateGateway {
    private val dismissed = context.getSharedPreferences("self_candidate_dismissals", Context.MODE_PRIVATE)

    override suspend fun candidate() = session.requireSession().search.selfCandidate()
    override suspend fun choose(email: String) { session.requireSession().search.setSelf(email) }
    override fun isDismissed(email: String) = dismissed.getBoolean(email.lowercase(), false)
    override fun dismiss(email: String) { dismissed.edit().putBoolean(email.lowercase(), true).apply() }
}

data class SelfCandidateState(
    val candidate: SelfCandidate? = null,
    val saving: Boolean = false,
    /** The address just recorded as the owner's, until the confirmation is dismissed. */
    val savedEmail: String? = null,
    val error: Throwable? = null,
)

/**
 * Offers the owner the address the gateway thinks is theirs. The offer is extra to the
 * People list, so a gateway that cannot make one shows nothing.
 */
@HiltViewModel
class SelfCandidateViewModel internal constructor(private val gateway: SelfCandidateGateway) : ViewModel() {
    @Inject constructor(session: SessionManager, @ApplicationContext context: Context) :
        this(SessionSelfCandidateGateway(session, context))

    private val mutableState = MutableStateFlow(SelfCandidateState())
    val state = mutableState.asStateFlow()

    init { load() }

    fun load() {
        viewModelScope.launch {
            val candidate = try {
                gateway.candidate()
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: Exception) {
                null
            }?.takeIf { it.email.isNotBlank() && !gateway.isDismissed(it.email) }
            mutableState.update { if (it.saving) it else it.copy(candidate = candidate) }
        }
    }

    /** Record the offered address as the owner's; [onSaved] runs once the gateway accepted it. */
    fun accept(onSaved: () -> Unit = {}) {
        val email = state.value.candidate?.email ?: return
        if (state.value.saving) return
        mutableState.update { it.copy(saving = true, error = null) }
        viewModelScope.launch {
            try {
                gateway.choose(email)
                mutableState.value = SelfCandidateState(savedEmail = email)
                onSaved()
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (error: Exception) {
                mutableState.update { it.copy(saving = false, error = error) }
            }
        }
    }

    /** Refuse the offer for good, or close the confirmation. */
    fun dismiss() {
        val current = state.value
        if (current.savedEmail == null) current.candidate?.let { gateway.dismiss(it.email) }
        mutableState.value = SelfCandidateState()
    }
}

/** What a failed action on the people graph says: the gateway's own reason first. */
@Composable
internal fun peopleActionError(error: Throwable): String = LocalContext.current.resources.peopleActionError(error)

internal fun Resources.peopleActionError(error: Throwable): String = when (error) {
    is GatewayException.NotFound -> getString(R.string.people_gateway_outdated)
    else -> gatewayErrorDetail(error) ?: classifyGatewayError(error)
}

@Composable
internal fun SelfCandidateBanner(
    state: SelfCandidateState,
    onAccept: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    val saved = state.savedEmail
    val email = saved ?: state.candidate?.email ?: return
    val tint = if (saved != null) c.success else c.accent
    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.large))
            .background(tint.copy(alpha = 0.10f))
            .border(1.dp, tint.copy(alpha = 0.35f), RoundedCornerShape(OmRadius.large))
            .padding(start = OmSpacing.md, end = OmSpacing.md, top = OmSpacing.md, bottom = OmSpacing.xs),
    ) {
        Text(
            if (saved != null) stringResource(R.string.people_self_saved, email)
            else stringResource(R.string.people_self_prompt, email),
            fontSize = 13.sp,
            lineHeight = 18.sp,
            color = c.textPrimary,
        )
        state.error?.let {
            Text(
                peopleActionError(it),
                fontSize = 12.sp,
                color = c.danger,
                modifier = Modifier.padding(top = OmSpacing.sm),
            )
        }
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm, Alignment.End),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(onClick = onDismiss, enabled = !state.saving) {
                Text(stringResource(if (saved == null) R.string.people_self_refuse else R.string.people_self_dismiss), fontSize = 13.sp, color = c.textSecondary)
            }
            if (saved == null) {
                Button(
                    onClick = onAccept,
                    enabled = !state.saving,
                    colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
                ) {
                    Text(
                        stringResource(if (state.saving) R.string.people_self_saving else R.string.people_self_accept),
                        fontSize = 13.sp,
                    )
                }
            }
        }
    }
}
