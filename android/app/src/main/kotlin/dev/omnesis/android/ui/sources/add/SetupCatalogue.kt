// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.ListedSource
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsEntry
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsSpec
import dev.omnesis.android.transport.sourcesetup.SourceHost
import dev.omnesis.android.transport.sourcesetup.SourceOffer

/**
 * What setting up a source comes to, from the sources the gateway lists and the devices paired
 * with it.
 */
sealed interface SourceSetupState {
    /** Nothing of the type exists yet. */
    data object Add : SourceSetupState

    /** Some exist and another can be set up, on [hosts] when only some computers are still free. */
    data class Accounts(val count: Int, val paused: Int, val hosts: List<SourceHost>?) : SourceSetupState

    /** The one there is, is paused; it is resumed rather than added again. */
    data class Paused(val source: ListedSource, val hostName: String) : SourceSetupState

    /** Another computer can collect the one there is as well. */
    data class Join(
        val source: ListedSource,
        val hostName: String,
        val candidates: List<HostDevice>,
        val members: List<HostDevice>,
    ) : SourceSetupState

    /** The type allows several computers now, and the source has not taken that on. */
    data class Enable(val source: ListedSource, val mode: String) : SourceSetupState

    /** Only one computer collects it at a time, and another could take it over. */
    data class Exclusive(val source: ListedSource, val hostName: String, val candidates: List<HostDevice>) : SourceSetupState

    /** Each of its computers keeps settings of its own. */
    data class Configure(val source: ListedSource, val hostName: String, val members: List<HostDevice>) : SourceSetupState

    /** Set up, with nothing left to do. */
    data class Configured(val source: ListedSource, val hostName: String) : SourceSetupState
}

/** The catalogue: what can be added, and what is already there. */
data class SetupCatalogue(
    val offers: List<SourceOffer> = emptyList(),
    val sources: List<ListedSource> = emptyList(),
    val devices: List<HostDevice> = emptyList(),
) {
    /** One type in the catalogue, with the [sources] of it there are. */
    data class Tile(val offer: SourceOffer, val sources: List<ListedSource>) {
        /** The line under the type's name; null when there is none of it yet. */
        val label: Words?
            get() = when {
                sources.isEmpty() -> null
                sources.none { it.enabled } -> words(R.string.add_source_tile_paused)
                sources.size == 1 -> words(R.string.add_source_tile_added)
                else -> Words.Counted(R.plurals.add_source_tile_accounts, sources.size)
            }
    }

    /**
     * The types that match [filter], by name.
     */
    fun tiles(filter: String = ""): List<Tile> {
        val query = filter.trim()
        return offers
            .filter { it.isInCatalogue }
            .filter { offer ->
                query.isEmpty() || listOf(offer.name, offer.id, offer.summary, offer.provider.name).any { it.contains(query, ignoreCase = true) }
            }
            .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
            .map { Tile(it, added(it)) }
    }

    /** The sources of this type there are, those kept only as history left out. */
    fun added(offer: SourceOffer): List<ListedSource> = sources.filter { it.type == offer.id && !it.archived }

    /** What setting [offer] up once more adds, or null when that is not possible. */
    fun nextSetup(offer: SourceOffer): NextSetup? = when {
        !offer.isInCatalogue -> null
        offer.hasSetupGuide -> NextSetup.Device
        state(offer) !is SourceSetupState.Accounts -> null
        offer.singleInstance -> NextSetup.Device
        else -> NextSetup.Account
    }

    /** What the page of a source of [type] leaves to its setup, given what the page does itself. */
    fun pageSetup(type: String, canMove: Boolean, hasSettings: Boolean): SourcePageSetup {
        val offer = offers.firstOrNull { it.id == type } ?: return SourcePageSetup()
        nextSetup(offer)?.let { return SourcePageSetup(it, coversJoin = it == NextSetup.Device) }
        return when (state(offer)) {
            is SourceSetupState.Enable -> SourcePageSetup(NextSetup.Device, coversJoin = true)
            // Another device brings values of its own, which only the setup asks for.
            is SourceSetupState.Join -> if (offer.memberParams.isEmpty()) SourcePageSetup() else SourcePageSetup(NextSetup.Device, coversJoin = true)
            is SourceSetupState.Exclusive -> if (canMove) SourcePageSetup() else SourcePageSetup(NextSetup.Device)
            is SourceSetupState.Configure -> SourcePageSetup(coversSettings = !hasSettings)
            else -> SourcePageSetup()
        }
    }

    fun deviceName(id: String): String = devices.firstOrNull { it.id == id }?.name ?: id.take(8)

    /** The source of this type for an account, on any computer. */
    fun source(offer: SourceOffer, account: String): ListedSource? =
        sources.firstOrNull { it.type == offer.id && it.accountId == account }

    fun state(offer: SourceOffer): SourceSetupState {
        val rows = added(offer)
        val first = rows.firstOrNull() ?: return SourceSetupState.Add
        val live = rows.filter { it.enabled }
        val paused = rows.size - live.size
        if (!offer.singleInstance) return SourceSetupState.Accounts(rows.size, paused, hosts = null)
        val free = offer.hosts.filter { host ->
            devices.any { it.id == host.id && it.isAvailableCollector } && rows.none { it.isHostedBy(host.id) }
        }
        if (free.isNotEmpty()) return SourceSetupState.Accounts(rows.size, paused, free)
        if (live.isEmpty()) return SourceSetupState.Paused(first, deviceName(first.deviceId))
        for (source in live) {
            val candidates = joinCandidates(source)
            if (candidates.isNotEmpty()) {
                val members = if (offer.memberParams.isEmpty()) emptyList() else membersOf(source)
                return SourceSetupState.Join(source, deviceName(source.deviceId), candidates, members)
            }
        }
        return settledState(offer, live.first(), isExclusive = live.all { it.multiDeviceMode == "exclusive" })
    }

    /** The state of a source no other computer can join. */
    private fun settledState(offer: SourceOffer, source: ListedSource, isExclusive: Boolean): SourceSetupState {
        val hostName = deviceName(source.deviceId)
        val members = membersOf(source)
        val movable = if (isExclusive) moveCandidates(source, offer) else emptyList()
        return when {
            isExclusive && offer.multiDeviceMode != "exclusive" -> SourceSetupState.Enable(source, offer.multiDeviceMode)
            movable.isNotEmpty() -> SourceSetupState.Exclusive(source, hostName, movable)
            offer.memberParams.isNotEmpty() && members.isNotEmpty() -> SourceSetupState.Configure(source, hostName, members)
            else -> SourceSetupState.Configured(source, hostName)
        }
    }

    /**
     * The devices that could collect [source] as well. A gateway that names them is taken at its
     * word; otherwise its own rule is applied here.
     */
    fun joinCandidates(source: ListedSource): List<HostDevice> {
        if (source.multiDeviceMode == "exclusive") return emptyList()
        source.joinCandidates?.let { named ->
            return named.mapNotNull { id -> devices.firstOrNull { it.id == id && it.online != false } }
        }
        return devices.filter {
            it.online != false && !it.isRevoked && !source.isHostedBy(it.id) &&
                it.kind !in NON_HOST_KINDS && it.canHost(source.type)
        }
    }

    private fun membersOf(source: ListedSource) = devices.filter { source.isHostedBy(it.id) && it.isAvailableCollector }

    /** The computers that could take [source] over from the one that reads it. */
    private fun moveCandidates(source: ListedSource, offer: SourceOffer): List<HostDevice> =
        if (offer.pushBased) emptyList() else devices.filter { it.isAvailableCollector && it.id != source.deviceId && it.canHost(source.type) }

    private val HostDevice.isAvailableCollector get() = kind == "collector" && online != false && !isRevoked

    private fun HostDevice.canHost(type: String) = hostableSourceTypes?.contains(type) != false

    private companion object {
        val NON_HOST_KINDS = setOf("cli", "portal", "agent")
    }
}

/** One fed from outside a computer can be set up here only when it brings its own guide. */
private val SourceOffer.isInCatalogue: Boolean get() = hasSetupGuide || !(pushBased || execution == "external")

/** What another setup of a type that is there already adds. */
enum class NextSetup(@param:StringRes val label: Int) {
    Account(R.string.add_source_another_account),
    Device(R.string.add_source_another_device),
}

/** What a source's page opens its type's setup for. */
data class SourcePageSetup(
    val next: NextSetup? = null,
    /** Whether [next] also adds a device to the source, so that the page needs no action of its own for it. */
    val coversJoin: Boolean = false,
    /** Whether the settings each device keeps are changed there, for want of a settings page. */
    val coversSettings: Boolean = false,
)

/** What an account the gateway already lists means for the computer an add targets. */
sealed interface ExistingAccountChoice {
    data object Member : ExistingAccountChoice

    data object Join : ExistingAccountChoice

    data class Refused(val reason: Words) : ExistingAccountChoice

    companion object {
        fun of(source: ListedSource, deviceId: String, catalogue: SetupCatalogue): ExistingAccountChoice {
            val device = catalogue.deviceName(deviceId)
            val host = catalogue.deviceName(source.deviceId)
            return when {
                source.isHostedBy(deviceId) && source.enabled -> Member
                source.isHostedBy(deviceId) -> Refused(words(R.string.add_source_refused_member_paused, device))
                !source.enabled -> Refused(words(R.string.add_source_refused_paused, host, device))
                source.multiDeviceMode == "exclusive" -> Refused(words(R.string.add_source_refused_exclusive, host))
                else -> Join
            }
        }
    }
}

/** The accounts offered to add, from a computer or from one sign-in. */
data class AccountOffer(val fresh: List<String>, val alreadyAdded: List<String>, val isFromSignIn: Boolean) {
    /** What a sign-in goes on with: [add] at once, or [choose] first when several accounts are new. */
    data class Next(val add: List<String>, val choose: AccountOffer?)

    companion object {
        fun afterSignIn(accounts: List<String>, offer: SourceOffer, catalogue: SetupCatalogue): Next {
            val (fresh, added) = accounts.partition { catalogue.source(offer, it) == null }
            if (fresh.size > 1) return Next(emptyList(), AccountOffer(fresh, added, isFromSignIn = true))
            return Next(fresh.ifEmpty { accounts.take(1) }, choose = null)
        }
    }
}

/** Whether a provider's credentials are asked for before signing in. */
internal fun needsCredentials(spec: SourceCredentialsSpec?, entry: SourceCredentialsEntry?, isAdded: (String) -> Boolean): Boolean {
    if (spec == null || entry == null || !(spec.required || spec.perAccount)) return false
    // An account whose credentials another service holds is connected without pasting any.
    if (entry.brokeredAccounts.any { !isAdded(it) }) return false
    return spec.perAccount || !entry.configured
}
