// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSearchField
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.devices.DevicesViewModel
import dev.omnesis.android.ui.devices.PairDeviceHost
import dev.omnesis.android.ui.sources.SourcePage
import dev.omnesis.android.ui.sources.SourcePageColumn
import kotlinx.coroutines.delay

/** Adding a source: the catalogue, then the steps of the one picked. */
@Composable
fun AddSourceScreen(
    onBack: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenSource: (String) -> Unit,
    onOpenPhoneSources: () -> Unit,
    onOpenDevices: () -> Unit,
    /** The list of sources has changed. */
    onChange: () -> Unit,
    vm: AddSourceViewModel = hiltViewModel(),
    pairing: DevicesViewModel = hiltViewModel(),
) {
    LaunchedEffect(vm.hasChanged) { if (vm.hasChanged) onChange() }
    LifecycleResumeEffect(Unit) {
        vm.refresh()
        onPauseOrDispose {}
    }
    LookAgainWhile(vm.waitsForComputer, vm::lookForComputer)
    val flow = vm.flow
    val listed = vm.listed
    val catalogue = (vm.catalogue as? Loadable.Content)?.value
    if (flow != null) {
        val leave = if (vm.isSingleSetup) onBack else vm::close
        BackHandler(onBack = leave)
        AddSourceFrame(flow.offer.name, leave) {
            AddSourceFlowContent(
                flow, vm.widgetHost,
                onLeave = leave, onAddAnother = if (vm.isSingleSetup) null else vm::showCatalogue, onDone = onBack, onOpenSource = onOpenSource, onPair = pairing::openPair,
            )
        }
    } else if (listed != null && catalogue != null) {
        BackHandler(onBack = vm::closeList)
        AddSourceFrame(listed.name, vm::closeList) {
            AddedSources(listed, catalogue, onOpenSource, onSetUp = { vm.open(listed) })
        }
    } else {
        PairingEnds(pairing, vm::load)
        AddSourceFrame(stringResource(R.string.add_source_title), onBack) {
            AddSourceCatalogue(
                state = if (vm.isOpening) Loadable.Loading else vm.catalogue,
                filter = vm.filter,
                onFilter = { vm.filter = it },
                onPick = { tile ->
                    when (tile.sources.size) {
                        0 -> vm.open(tile.offer)
                        1 -> onOpenSource(tile.sources.single().id)
                        else -> vm.list(tile.offer)
                    }
                },
                onOpenPhoneSources = onOpenPhoneSources,
                onConnect = pairing::openPair,
                onOpenDevices = onOpenDevices,
                onRetry = vm::load,
                onOpenSettings = onOpenSettings,
            )
        }
    }
    PairDeviceHost(pairing)
}

/** How soon the page notices a computer that can collect. */
internal const val LOOK_AGAIN_MS = 5_000L

/** Calls [look] every [LOOK_AGAIN_MS] while [waiting] is true and the screen is in front. */
@Composable
internal fun LookAgainWhile(waiting: Boolean, look: suspend () -> Unit) {
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val looks = waiting && lifecycle.isAtLeast(Lifecycle.State.RESUMED)
    LaunchedEffect(looks) {
        while (looks) {
            delay(LOOK_AGAIN_MS)
            look()
        }
    }
}

/** Calls [onEnd] each time the pairing sheet closes: a computer paired there brings its own sources. */
@Composable
internal fun PairingEnds(pairing: DevicesViewModel, onEnd: () -> Unit) {
    val open = pairing.pair.collectAsStateWithLifecycle().value != null
    var wasOpen by remember { mutableStateOf(open) }
    LaunchedEffect(open) {
        if (wasOpen && !open) onEnd()
        wasOpen = open
    }
}

@Composable
internal fun AddSourceFrame(title: String, onBack: () -> Unit, content: @Composable () -> Unit) =
    SourcePage(title, onBack) { modifier -> Box(modifier.fillMaxSize().imePadding()) { content() } }

/** Every source the connected computers can collect. */
@Composable
internal fun AddSourceCatalogue(
    state: Loadable<SetupCatalogue>,
    filter: String,
    onFilter: (String) -> Unit,
    onPick: (SetupCatalogue.Tile) -> Unit,
    onOpenPhoneSources: () -> Unit,
    /** Opens the pairing of a computer. */
    onConnect: () -> Unit,
    /** Opens the devices, for a source none of the connected ones has. */
    onOpenDevices: () -> Unit,
    onRetry: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    when (state) {
        Loadable.Loading -> LoadingView(style = LoadingStyle.Cards)
        is Loadable.Error -> GatewayErrorView("load sources", state.throwable, onRetry, onOpenSettings)
        is Loadable.Content -> {
            val catalogue = state.value
            val tiles = catalogue.tiles(filter)
            SourcePageColumn(Modifier) {
                if (catalogue.offers.isNotEmpty()) GroupedSearchField(filter, stringResource(R.string.add_source_filter), onFilter)
                RowGroup {
                    link(
                        text(R.string.add_source_phone_sources_title),
                        caption = text(R.string.add_source_phone_sources_body),
                        icon = Icons.Outlined.PhoneAndroid,
                        onClick = onOpenPhoneSources,
                    )
                }
                when {
                    catalogue.offers.isEmpty() -> RowGroup {
                        row(hasIcon = true) {
                            GroupedRow(
                                stringResource(R.string.add_source_no_collector_title),
                                stringResource(R.string.add_source_no_collector_body),
                                Icons.Outlined.Computer,
                            )
                        }
                        action(text(R.string.add_source_connect_computer), onClick = onConnect)
                    }
                    tiles.isEmpty() -> RowGroup { note(text(R.string.add_source_no_match, filter.trim())) }
                    else -> RowGroup(header = stringResource(R.string.add_source_more_sources)) {
                        tiles.forEach { tile -> row(hasIcon = true) { CatalogueRow(tile) { onPick(tile) } } }
                    }
                }
                if (catalogue.offers.isNotEmpty()) {
                    RowGroup {
                        link(
                            text(R.string.add_source_elsewhere_title),
                            caption = text(R.string.add_source_elsewhere_body),
                            icon = Icons.Outlined.Devices,
                            onClick = onOpenDevices,
                        )
                    }
                }
            }
        }
    }
}

/** The sources of one type that has several, each opening its page, and what another setup would add. */
@Composable
internal fun AddedSources(offer: SourceOffer, catalogue: SetupCatalogue, onOpenSource: (String) -> Unit, onSetUp: () -> Unit) {
    SourcePageColumn(Modifier) {
        RowGroup(header = stringResource(R.string.add_source_accounts)) {
            catalogue.added(offer).forEach { source ->
                link(
                    source.accountId.takeUnless { it.isEmpty() || it == "local" } ?: offer.name,
                    caption = if (source.enabled) catalogue.deviceName(source.deviceId) else text(R.string.add_source_tile_paused),
                ) { onOpenSource(source.id) }
            }
        }
        catalogue.nextSetup(offer)?.let { next ->
            RowGroup { link(text(next.label), icon = Icons.Outlined.Add, onClick = onSetUp) }
        }
    }
}

/** A source's icon as its descriptor carries it. */
@Composable
internal fun OfferIcon(offer: SourceOffer, size: Dp = 28.dp) {
    SourceIcon(SourceIconModel(imageData = offer.iconUrl, fallbackInitial = offer.name.take(1)), size = size)
}

@Composable
private fun CatalogueRow(tile: SetupCatalogue.Tile, onClick: () -> Unit) {
    val c = OmTheme.colors
    val state = listOfNotNull(
        stringResource(R.string.add_source_experimental).takeIf { tile.offer.experimental },
        tile.label?.text(),
    ).joinToString(" · ")
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OfferIcon(tile.offer, size = 22.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(tile.offer.name, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            if (tile.offer.summary.isNotEmpty()) Text(tile.offer.summary, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            if (state.isNotEmpty()) Text(state, style = MaterialTheme.typography.bodySmall, color = c.textMuted)
        }
        Icon(
            Icons.AutoMirrored.Outlined.KeyboardArrowRight,
            contentDescription = null,
            tint = c.textMuted,
            modifier = Modifier.size(20.dp),
        )
    }
}

@Preview(name = "Add a source · dark")
@Composable
private fun AddSourceCataloguePreview() {
    val studio = HostDevice("dev-studio", "Studio desktop", "collector", online = true)
    fun offer(name: String, summary: String, experimental: Boolean = false) =
        SourceOffer(name, name, SourceOffer.Provider(name, name), summary, experimental = experimental)
    val offers = listOf(
        offer("Example Mail", "Messages, attachments and labels."),
        offer("Example Bank", "Accounts and transactions.", experimental = true),
    )
    OmnesisTheme(darkTheme = true) {
        AddSourceFrame("Add a source", {}) {
            AddSourceCatalogue(Loadable.Content(SetupCatalogue(offers, emptyList(), listOf(studio))), "", {}, {}, {}, {}, {}, {}, {})
        }
    }
}
