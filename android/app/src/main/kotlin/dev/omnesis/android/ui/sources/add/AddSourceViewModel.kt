// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.transport.sourcesetup.SourceSetupGateway
import dev.omnesis.android.ui.common.Loadable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import java.util.Locale
import javax.inject.Inject

/** The gateway calls behind adding a source, with guides in the app's own language. */
internal fun SessionManager.sourceSetup(): SourceSetupGateway =
    requireSession().admin.sourceSetup { listOf(Locale.getDefault().toLanguageTag()) }

/** Where a sign-in is stopped from once its screen is gone. */
internal fun SessionManager.afterScreen(): CoroutineScope = current() ?: CoroutineScope(Dispatchers.IO)

internal fun SessionManager.widgetHost(): WidgetHost? = session?.deviceHttp?.let { WidgetHost(it.client, it.baseUrl) }

/** The catalogue of sources, and the one being added from it. */
@HiltViewModel
class AddSourceViewModel @Inject constructor(private val session: SessionManager) : ViewModel() {
    var catalogue by mutableStateOf<Loadable<SetupCatalogue>>(Loadable.Loading)
        private set
    var filter by mutableStateOf("")
    var flow by mutableStateOf<AddSourceFlow?>(null)
        private set

    /** Whether the list of sources is out of date because of what was done here. */
    var hasChanged by mutableStateOf(false)
        private set

    val widgetHost: WidgetHost? get() = session.widgetHost()

    init {
        load()
    }

    fun load() {
        viewModelScope.launch {
            catalogue = try {
                val gateway = session.sourceSetup()
                coroutineScope {
                    val sources = async { runCatching { gateway.listedSources() }.getOrDefault(emptyList()) }
                    val devices = async { runCatching { gateway.hostDevices() }.getOrDefault(emptyList()) }
                    Loadable.Content(SetupCatalogue(gateway.sourceOffers(), sources.await(), devices.await()))
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                (catalogue as? Loadable.Content) ?: Loadable.Error(error)
            }
        }
    }

    fun open(offer: SourceOffer) {
        val known = (catalogue as? Loadable.Content)?.value ?: return
        flow = AddSourceFlow(offer, known, session.sourceSetup(), viewModelScope, session.afterScreen()) { hasChanged = true }
            .also { it.start() }
    }

    /** Back to the catalogue, which may offer something else now. */
    fun close() {
        flow?.leave()
        flow = null
        load()
    }

    override fun onCleared() {
        flow?.leave()
    }
}
