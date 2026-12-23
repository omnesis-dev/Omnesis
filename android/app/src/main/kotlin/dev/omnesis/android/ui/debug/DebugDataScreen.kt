// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.debug.CatalogTable
import dev.omnesis.android.transport.dto.debug.CatalogTableDetail
import dev.omnesis.android.transport.dto.debug.DebugStore
import dev.omnesis.android.transport.dto.debug.TableActivity
import dev.omnesis.android.transport.dto.debug.WireInstantSerializer
import java.time.LocalDate
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Largest first, then by name, so the tables worth opening lead. */
internal fun List<CatalogTable>.sortedForReading(): List<CatalogTable> =
    sortedWith(compareByDescending<CatalogTable> { it.recordCount ?: 0 }.thenBy { it.tableName })

internal fun List<CatalogTable>.matching(filter: String): List<CatalogTable> {
    val text = filter.trim()
    return if (text.isEmpty()) this
    else filter { table -> table.tableName.contains(text, ignoreCase = true) || table.displayName.orEmpty().contains(text, ignoreCase = true) }
}

@HiltViewModel
class DebugDataViewModel internal constructor(private val gateway: DebugGateway, val catalog: SourceCatalog) : ViewModel() {
    @Inject constructor(session: SessionManager, catalog: SourceCatalog) : this(SessionDebugGateway(session), catalog)

    private val loaders = DebugStore.entries.associateWith { store ->
        DebugLoader {
            gateway.call {
                catalog.ensureLoaded(admin)
                debug.catalog(store).sortedForReading()
            }
        }
    }
    private val _store = MutableStateFlow(DebugStore.Sqlite)
    val store: StateFlow<DebugStore> = _store.asStateFlow()

    fun tables(store: DebugStore): StateFlow<DebugLoad<List<CatalogTable>>> = loaders.getValue(store).state

    fun select(store: DebugStore) {
        _store.value = store
        if (loaders.getValue(store).state.value.value == null) refresh()
    }

    fun refresh() {
        viewModelScope.launch { loaders.getValue(_store.value).load() }
    }
}

@Composable
internal fun DebugDataScreen(nav: DebugNav, vm: DebugDataViewModel = hiltViewModel()) {
    val store by vm.store.collectAsStateWithLifecycle()
    val tables by vm.tables(store).collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { vm.select(store) }
    DebugDataContent(store, tables, vm.catalog, nav, vm::select, vm::refresh)
}

@Composable
internal fun DebugDataContent(
    store: DebugStore,
    tables: DebugLoad<List<CatalogTable>>,
    catalog: SourceCatalog,
    nav: DebugNav,
    onStore: (DebugStore) -> Unit,
    onRefresh: () -> Unit,
) {
    var filter by rememberSaveable { mutableStateOf("") }
    DebugPage(
        stringResource(R.string.debug_data),
        tables,
        "load the tables",
        nav,
        onRefresh,
        header = {
            item { Choices(storeChoices(), store, onStore) }
            item {
                OutlinedTextField(
                    filter,
                    { filter = it },
                    label = { Text(stringResource(R.string.debug_filter_tables)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
    ) { all ->
        val shown = all.matching(filter)
        if (shown.isEmpty()) item { EmptyNote(stringResource(R.string.debug_no_tables)) }
        items(shown.size, key = { shown[it].tableName }) { index ->
            val table = shown[index]
            DebugCard(onClick = { nav.open(debugTableRoute(store, table.tableName)) }) {
                CardTitle(table.displayName ?: table.tableName, chevron = true) {
                    // A table of the gateway's own belongs to no source, so it has no icon to show.
                    table.sourceId?.let(catalog::iconModel)?.takeIf { it.imageData != null }?.let { SourceIcon(it, size = 18.dp) }
                }
                if (table.displayName != null) Secondary(table.tableName)
                table.description?.let { Secondary(it, maxLines = 2) }
                Fact(stringResource(R.string.debug_rows), numberText(table.recordCount))
            }
        }
    }
}

@HiltViewModel
class DebugTableViewModel internal constructor(
    private val gateway: DebugGateway,
    val store: DebugStore,
    val name: String,
    val catalog: SourceCatalog,
) : ViewModel() {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle, catalog: SourceCatalog) :
        this(SessionDebugGateway(session), DebugStore.of(saved["store"]), saved.get<String>("table").orEmpty(), catalog)

    private val tableLoader = DebugLoader { gateway.call { debug.table(store, name) } }
    private val activityLoader = DebugLoader { gateway.call { debug.tableActivity(store, name) } }
    val table = tableLoader.state
    val activity = activityLoader.state

    fun refresh() {
        viewModelScope.launch { tableLoader.load() }
        viewModelScope.launch { activityLoader.load() }
    }
}

@Composable
internal fun DebugTableScreen(nav: DebugNav, vm: DebugTableViewModel = hiltViewModel()) {
    val table by vm.table.collectAsStateWithLifecycle()
    val activity by vm.activity.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { vm.refresh() }
    DebugTableContent(vm.store, vm.name, table, activity, vm.catalog, nav, vm::refresh)
}

@Composable
internal fun DebugTableContent(
    store: DebugStore,
    name: String,
    table: DebugLoad<CatalogTableDetail>,
    activity: DebugLoad<TableActivity>,
    catalog: SourceCatalog,
    nav: DebugNav,
    onRefresh: () -> Unit,
) {
    var openRow by rememberSaveable { mutableStateOf<Int?>(null) }
    DebugPage(name, table, "load this table", nav, onRefresh) { detail ->
        val info = detail.catalog
        item {
            DebugCard {
                CardTitle(info.displayName ?: info.tableName)
                info.description?.let { Secondary(it) }
                Fact(stringResource(R.string.debug_rows), numberText(info.recordCount))
                info.sourceId?.let { Fact(stringResource(R.string.debug_owner), catalog.label(it)) }
                if (info.primaryKey.isNotEmpty()) Fact(stringResource(R.string.debug_primary_key), info.primaryKey.joinToString(", "))
                info.earliestDate?.let { Fact(stringResource(R.string.debug_earliest), dateText(it)) }
                info.latestDate?.let { Fact(stringResource(R.string.debug_latest), dateText(it)) }
                InlineButton(stringResource(R.string.debug_open_in_sql)) {
                    nav.open(debugSqlRoute(store, "SELECT * FROM ${sqlIdentifier(info.tableName)} LIMIT 50"))
                }
            }
        }
        activity.value?.let { days ->
            item {
                DebugCard {
                    CardTitle(stringResource(R.string.debug_ingest))
                    if (days.points.none { it.count > 0 }) {
                        Secondary(stringResource(R.string.debug_no_activity))
                    } else {
                        Bars(days.points.map { it.count.toDouble() }, Modifier.height(56.dp))
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Secondary(dateText(days.points.first().day))
                            Secondary(dateText(days.points.last().day))
                        }
                    }
                }
            }
        }
        item {
            DebugCard {
                Disclosure("${stringResource(R.string.debug_schema)} · ${numberText(info.columns.size)}") {
                    info.columns.forEach { column ->
                        Fact(column.name, column.type)
                        column.description?.takeIf { it.isNotBlank() }?.let { Secondary(it) }
                    }
                }
            }
        }
        if (info.exampleQueries.isNotEmpty()) {
            item {
                DebugCard {
                    Disclosure(stringResource(R.string.debug_starter_queries)) {
                        info.exampleQueries.forEach { sql ->
                            CodeBlock(sql)
                            InlineButton(stringResource(R.string.debug_open_in_sql)) { nav.open(debugSqlRoute(store, sql)) }
                        }
                    }
                }
            }
        }
        item { SectionTitle(stringResource(R.string.debug_recent_rows)) }
        if (detail.sampleRows.isEmpty()) item { EmptyNote(stringResource(R.string.debug_no_rows_yet)) }
        items(detail.sampleRows.size) { index ->
            RowCard(detail.sampleColumns, detail.sampleRows[index].map { it.cellText() }) { openRow = index }
        }
    }
    val rows = table.value?.sampleRows.orEmpty()
    openRow?.takeIf { it < rows.size }?.let { index ->
        Sheet({ openRow = null }) {
            RowBody(stringResource(R.string.debug_row_n, numberText(index + 1)), table.value?.sampleColumns.orEmpty(), rows[index].map { it.cellText() })
        }
    }
}

/** A date the gateway sent as text: a day or an instant, shown as a day; anything else as it is. */
@Composable
private fun dateText(raw: String): String {
    val locale = currentLocale()
    val zone = LocalDebugZone.current
    val day = runCatching { LocalDate.parse(raw) }.getOrNull()
    return day?.let { formatDay(it, locale) }
        ?: WireInstantSerializer.parseInstant(raw)?.let { formatDay(it, zone, locale) }
        ?: raw
}
