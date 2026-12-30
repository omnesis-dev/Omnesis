// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.SignInBrowser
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

/** The navigation argument that opens the setup of one type. */
internal const val ADD_SOURCE_TYPE = "type"

/** The gateway calls behind adding a source, with guides in the app's own language. */
internal fun SessionManager.sourceSetup(): SourceSetupGateway =
    requireSession().admin.sourceSetup { listOf(Locale.getDefault().toLanguageTag()) }

/** What can be set up and what is there already; without its sources or devices when the gateway would not name them. */
internal suspend fun SourceSetupGateway.catalogue(): SetupCatalogue = coroutineScope {
    val sources = async { runCatching { listedSources() }.getOrDefault(emptyList()) }
    val devices = async { runCatching { hostDevices() }.getOrDefault(emptyList()) }
    SetupCatalogue(sourceOffers(), sources.await(), devices.await())
}

/** Where a sign-in is stopped from once its screen is gone. */
internal fun SessionManager.afterScreen(): CoroutineScope = current() ?: CoroutineScope(Dispatchers.IO)

internal fun SessionManager.widgetHost(): WidgetHost? = session?.deviceHttp?.let { WidgetHost(it.client, it.baseUrl) }

/** The catalogue of sources, and the one being added from it; opened on a single type, that type's setup alone. */
@HiltViewModel
class AddSourceViewModel @Inject constructor(
    private val session: SessionManager,
    private val browser: SignInBrowser,
    private val keeper: SetupKeeper,
    savedState: SavedStateHandle,
) : ViewModel() {
    private val setup = keeper.open<AddSourceFlow>(savedState)
    val flow: AddSourceFlow? get() = setup.flow

    /** The type whose setup is opened as soon as the catalogue is there. */
    private var pendingType: String? = savedState.get<String>(ADD_SOURCE_TYPE)?.takeIf { flow == null }

    /** Whether the setup of one type is all that was asked for, so that leaving it leaves the page. */
    var isSingleSetup by mutableStateOf(savedState.contains(ADD_SOURCE_TYPE))
        private set

    /** Whether that setup is still to be opened. */
    val isOpening: Boolean get() = pendingType != null && catalogue !is Loadable.Error

    var catalogue by mutableStateOf<Loadable<SetupCatalogue>>(Loadable.Loading)
        private set
    var filter by mutableStateOf("")

    /** The type whose sources are listed, for one that has several. */
    var listed by mutableStateOf<SourceOffer?>(null)
        private set

    /** Whether the list of sources is out of date because of what was done here. */
    val hasChanged: Boolean get() = setup.hasChanged

    val widgetHost: WidgetHost? get() = session.widgetHost()

    /** Whether what is on screen says that no computer can collect. */
    val waitsForComputer: Boolean
        get() = flow?.let { it.stage == AddSourceFlow.Stage.NoComputer }
            ?: ((catalogue as? Loadable.Content)?.value?.offers?.isEmpty() == true)

    fun load() {
        viewModelScope.launch { read() }
    }

    /** Looks again for a computer that can collect. */
    suspend fun lookForComputer() = flow?.lookForComputer() ?: read()

    private suspend fun read() {
        catalogue = try {
            Loadable.Content(session.sourceSetup().catalogue())
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            (catalogue as? Loadable.Content) ?: Loadable.Error(error)
        }
        openPending()
    }

    /** Reads the catalogue again once its page is back in view; a source can have changed on a page opened from it. */
    fun refresh() {
        if (flow == null) load()
    }

    private fun openPending() {
        val known = (catalogue as? Loadable.Content)?.value ?: return
        val type = pendingType ?: return
        pendingType = null
        val offer = known.offers.firstOrNull { it.id == type }
        // A type no computer describes any more leaves the catalogue to choose from.
        if (offer != null) open(offer) else isSingleSetup = false
    }

    fun list(offer: SourceOffer) {
        listed = offer
    }

    fun closeList() {
        listed = null
    }

    fun open(offer: SourceOffer) {
        val known = (catalogue as? Loadable.Content)?.value ?: return
        val setup = setup
        setup.flow = AddSourceFlow(offer, known, session.sourceSetup(), setup.scope, session.afterScreen(), browser) { setup.hasChanged = true }
            .also { it.start() }
    }

    /** Back to the whole catalogue. */
    fun showCatalogue() {
        listed = null
        close()
    }

    /** Back to where the setup was opened from, which may offer something else now. */
    fun close() {
        flow?.leave()
        setup.flow = null
        load()
    }

    override fun onCleared() = keeper.release(setup, AddSourceFlow::leave)
}
