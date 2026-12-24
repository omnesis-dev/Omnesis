// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.Search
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.devices.DevicesViewModel
import dev.omnesis.android.ui.devices.PairDeviceHost
import dev.omnesis.android.ui.sources.SourcePage
import dev.omnesis.android.ui.sources.SourcePageColumn

/** Adding a source: the catalogue, then the steps of the one picked. */
@Composable
fun AddSourceScreen(
    onBack: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenSource: (String) -> Unit,
    onOpenPhoneSources: () -> Unit,
    /** The list of sources has changed. */
    onChange: () -> Unit,
    vm: AddSourceViewModel = hiltViewModel(),
    pairing: DevicesViewModel = hiltViewModel(),
) {
    LaunchedEffect(vm.hasChanged) { if (vm.hasChanged) onChange() }
    val flow = vm.flow
    if (flow == null) {
        PairingEnds(pairing, vm::load)
        AddSourceFrame(stringResource(R.string.add_source_title), onBack) {
            AddSourceCatalogue(
                state = vm.catalogue,
                filter = vm.filter,
                onFilter = { vm.filter = it },
                onPick = vm::open,
                onOpenPhoneSources = onOpenPhoneSources,
                onConnect = pairing::openPair,
                onRetry = vm::load,
                onOpenSettings = onOpenSettings,
            )
        }
    } else {
        BackHandler(onBack = vm::close)
        AddSourceFrame(flow.offer.name, vm::close) {
            AddSourceFlowContent(flow, vm.widgetHost, onLeave = vm::close, onDone = onBack, onOpenSource = onOpenSource, onPair = pairing::openPair)
        }
    }
    PairDeviceHost(pairing)
}

/** Calls [onEnd] each time the pairing sheet closes: a computer paired there brings its own sources. */
@Composable
private fun PairingEnds(pairing: DevicesViewModel, onEnd: () -> Unit) {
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
    onPick: (SourceOffer) -> Unit,
    onOpenPhoneSources: () -> Unit,
    /** Opens the pairing of a computer. */
    onConnect: () -> Unit,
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
                if (catalogue.offers.isNotEmpty()) FilterField(filter, onFilter)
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
                        tiles.forEach { tile -> row(hasIcon = true) { CatalogueRow(tile) { onPick(tile.offer) } } }
                    }
                }
            }
        }
    }
}

@Composable
private fun FilterField(filter: String, onFilter: (String) -> Unit) {
    val c = OmTheme.colors
    val label = stringResource(R.string.add_source_filter)
    BasicTextField(
        value = filter,
        onValueChange = onFilter,
        singleLine = true,
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = c.textPrimary),
        cursorBrush = SolidColor(c.accent),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = label },
    ) { field ->
        Row(
            Modifier
                .clip(RoundedCornerShape(OmRadius.large))
                .background(c.bgSecondary)
                .heightIn(min = 48.dp)
                .padding(horizontal = OmSpacing.lg),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Outlined.Search, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(22.dp))
            Box(Modifier.weight(1f)) {
                if (filter.isEmpty()) Text(label, style = MaterialTheme.typography.bodyLarge, color = c.textMuted)
                field()
            }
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
    val isSettled = tile.state is SourceTileState.Configured
    val state = listOfNotNull(
        stringResource(R.string.add_source_experimental).takeIf { tile.offer.experimental },
        tile.state.label?.text(),
    ).joinToString(" · ")
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(enabled = !isSettled, role = Role.Button, onClick = onClick)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OfferIcon(tile.offer, size = 22.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(tile.offer.name, style = MaterialTheme.typography.bodyLarge, color = if (isSettled) c.textSecondary else c.textPrimary)
            if (tile.offer.summary.isNotEmpty()) Text(tile.offer.summary, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            if (state.isNotEmpty()) Text(state, style = MaterialTheme.typography.bodySmall, color = c.textMuted)
        }
        Icon(
            if (isSettled) Icons.Outlined.Check else Icons.AutoMirrored.Outlined.KeyboardArrowRight,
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
            AddSourceCatalogue(Loadable.Content(SetupCatalogue(offers, emptyList(), listOf(studio))), "", {}, {}, {}, {}, {}, {})
        }
    }
}
