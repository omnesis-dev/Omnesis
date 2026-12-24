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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.OmnesisPill
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.designsystem.theme.pill
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.devices.DevicesViewModel
import dev.omnesis.android.ui.devices.PairDeviceHost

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
) {
    LaunchedEffect(vm.hasChanged) { if (vm.hasChanged) onChange() }
    val flow = vm.flow
    if (flow == null) {
        AddSourceFrame(stringResource(R.string.add_source_title), onBack) {
            AddSourceCatalogue(
                state = vm.catalogue,
                filter = vm.filter,
                onFilter = { vm.filter = it },
                onPick = vm::open,
                onOpenPhoneSources = onOpenPhoneSources,
                onRetry = vm::load,
                onOpenSettings = onOpenSettings,
            )
        }
        return
    }
    BackHandler(onBack = vm::close)
    AddSourceFrame(flow.offer.name, vm::close) {
        val pairing: DevicesViewModel = hiltViewModel()
        AddSourceFlowContent(flow, vm.widgetHost, onLeave = vm::close, onDone = onBack, onOpenSource = onOpenSource, onPair = pairing::openPair)
        PairDeviceHost(pairing)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AddSourceFrame(title: String, onBack: () -> Unit, content: @Composable () -> Unit) {
    val c = OmTheme.colors
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.add_source_back), tint = c.accent)
                    }
                },
                title = { Text(title, style = MaterialTheme.typography.titleMedium, color = c.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = c.bgPrimary, titleContentColor = c.textPrimary),
            )
        },
    ) { padding -> Box(Modifier.padding(padding).fillMaxSize().imePadding()) { content() } }
}

/** Every source the connected computers can collect. */
@Composable
internal fun AddSourceCatalogue(
    state: Loadable<SetupCatalogue>,
    filter: String,
    onFilter: (String) -> Unit,
    onPick: (SourceOffer) -> Unit,
    onOpenPhoneSources: () -> Unit,
    onRetry: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    when (state) {
        Loadable.Loading -> LoadingView(style = LoadingStyle.Cards)
        is Loadable.Error -> GatewayErrorView("load sources", state.throwable, onRetry, onOpenSettings)
        is Loadable.Content -> {
            val catalogue = state.value
            val tiles = catalogue.tiles(filter)
            LazyColumn(Modifier.fillMaxSize()) {
                item { FilterField(filter, onFilter) }
                when {
                    catalogue.offers.isEmpty() -> item {
                        Box(Modifier.padding(OmSpacing.lg)) {
                            SetupNote(
                                NoteTone.INFO,
                                title = stringResource(R.string.add_source_no_collector_title),
                                text = stringResource(R.string.add_source_no_collector_body),
                            )
                        }
                    }
                    tiles.isEmpty() -> item {
                        Box(Modifier.padding(OmSpacing.lg)) { SetupLead(stringResource(R.string.add_source_no_match, filter.trim())) }
                    }
                    else -> items(tiles, key = { it.offer.id }) { tile -> CatalogueRow(tile) { onPick(tile.offer) } }
                }
                if (filter.isBlank()) item { PhoneSourcesRow(onOpenPhoneSources) }
            }
        }
    }
}

@Composable
private fun FilterField(filter: String, onFilter: (String) -> Unit) {
    val c = OmTheme.colors
    OutlinedTextField(
        value = filter,
        onValueChange = onFilter,
        placeholder = { Text(stringResource(R.string.add_source_filter), color = c.textMuted) },
        leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null, tint = c.textMuted) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth().padding(horizontal = OmSpacing.lg, vertical = OmSpacing.sm),
    )
}

/** A source's icon as its descriptor carries it. */
@Composable
internal fun OfferIcon(offer: SourceOffer, size: Dp = 28.dp) {
    SourceIcon(SourceIconModel(imageData = offer.iconUrl, fallbackInitial = offer.name.take(1)), size = size)
}

@Composable
internal fun ExperimentalPill() {
    OmnesisPill(stringResource(R.string.add_source_experimental), OmTheme.colors.pill("idle"))
}

@Composable
private fun CatalogueRow(tile: SetupCatalogue.Tile, onClick: () -> Unit) {
    val c = OmTheme.colors
    val isSettled = tile.state is SourceTileState.Configured
    CatalogueLine(
        icon = { OfferIcon(tile.offer) },
        trailing = if (isSettled) Icons.Outlined.Check else Icons.AutoMirrored.Outlined.KeyboardArrowRight,
        isEnabled = !isSettled,
        onClick = onClick,
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm), verticalAlignment = Alignment.CenterVertically) {
            Text(tile.offer.name, style = SetupBody, fontWeight = FontWeight.Medium, color = c.textPrimary, modifier = Modifier.weight(1f, fill = false))
            if (tile.offer.experimental) ExperimentalPill()
        }
        if (tile.offer.summary.isNotEmpty()) {
            Text(tile.offer.summary, style = SetupSmall, color = c.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        tile.state.label?.let {
            Text(it.text().capitalizedFirst(), style = SetupSmall, fontWeight = FontWeight.Medium, color = if (isSettled) c.textMuted else c.accent)
        }
    }
}

/** What this phone collects by itself has a setup of its own. */
@Composable
private fun PhoneSourcesRow(onClick: () -> Unit) {
    val c = OmTheme.colors
    CatalogueLine(
        icon = { Icon(Icons.Outlined.PhoneAndroid, contentDescription = null, tint = c.accent, modifier = Modifier.size(28.dp)) },
        trailing = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
        isEnabled = true,
        onClick = onClick,
    ) {
        Text(stringResource(R.string.add_source_phone_sources_title), style = SetupBody, fontWeight = FontWeight.Medium, color = c.textPrimary)
        Text(stringResource(R.string.add_source_phone_sources_body), style = SetupSmall, color = c.textSecondary)
    }
}

@Composable
private fun CatalogueLine(
    icon: @Composable () -> Unit,
    trailing: ImageVector,
    isEnabled: Boolean,
    onClick: () -> Unit,
    text: @Composable () -> Unit,
) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth().clickable(enabled = isEnabled, role = Role.Button, onClick = onClick)) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = OmSpacing.lg, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            icon()
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) { text() }
            Icon(trailing, contentDescription = null, tint = c.textMuted, modifier = Modifier.padding(top = 2.dp).size(20.dp))
        }
        HorizontalDivider(color = c.borderLight, modifier = Modifier.padding(start = 44.dp + OmSpacing.lg))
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
            AddSourceCatalogue(Loadable.Content(SetupCatalogue(offers, emptyList(), listOf(studio))), "", {}, {}, {}, {}, {})
        }
    }
}
