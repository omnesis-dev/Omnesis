// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.debug.CatalogTable
import dev.omnesis.android.transport.dto.debug.DebugStore
import dev.omnesis.android.transport.dto.debug.SqlResult
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class DebugSqlState(
    val store: DebugStore = DebugStore.Sqlite,
    val sql: String = store.starterQuery,
    val running: Boolean = false,
    val result: SqlResult? = null,
    val error: Throwable? = null,
    val book: QueryBook = QueryBook(),
    val tables: List<CatalogTable> = emptyList(),
)

internal val DebugStore.starterQuery: String
    get() = when (this) {
        DebugStore.Sqlite -> "SELECT * FROM documents ORDER BY source_updated_at DESC LIMIT 10"
        DebugStore.Analytics -> "SELECT table_name, display_name, record_count FROM _analytics_catalog"
    }

@HiltViewModel
class DebugSqlViewModel internal constructor(
    private val gateway: DebugGateway,
    private val books: QueryBooks,
    store: DebugStore,
    sql: String?,
) : ViewModel() {
    @Inject constructor(session: SessionManager, books: LocalQueryBooks, saved: SavedStateHandle) :
        this(SessionDebugGateway(session), books, DebugStore.of(saved["store"]), saved["sql"])

    private val _state = MutableStateFlow(DebugSqlState(store, sql ?: store.starterQuery, book = books.read(store)))
    val state: StateFlow<DebugSqlState> = _state.asStateFlow()
    private var query: Job? = null
    private var tables: Job? = null

    init {
        loadTables()
    }

    fun setStore(store: DebugStore) {
        val current = _state.value
        if (current.store == store) return
        query?.cancel()
        // Text the owner wrote stays; only an untouched starter follows the database.
        val sql = if (current.sql == current.store.starterQuery) store.starterQuery else current.sql
        _state.value = DebugSqlState(store, sql, book = books.read(store))
        loadTables()
    }

    fun setSql(sql: String) = _state.update { it.copy(sql = sql) }

    fun insert(name: String) = _state.update { it.copy(sql = insertIdentifier(it.sql, name)) }

    fun run() {
        val current = _state.value
        if (current.sql.isBlank() || current.running) return
        updateBook { it.ran(current.sql) }
        _state.update { it.copy(running = true, error = null) }
        query = viewModelScope.launch {
            try {
                val result = gateway.call { debug.query(current.store, current.sql) }
                _state.update { it.copy(running = false, result = result) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(running = false, result = null, error = e) }
            }
        }
    }

    /** Drops the request and stops waiting for its answer. */
    fun cancel() {
        query?.cancel()
        _state.update { it.copy(running = false) }
    }

    fun save(name: String) = updateBook { it.save(name, _state.value.sql) }

    fun forget(name: String) = updateBook { it.forget(name) }

    private fun updateBook(change: (QueryBook) -> QueryBook) {
        val store = _state.value.store
        val book = change(_state.value.book)
        _state.update { it.copy(book = book) }
        books.write(store, book)
    }

    /** The table list only helps writing a query, so failing to read it is not reported. */
    private fun loadTables() {
        val store = _state.value.store
        tables?.cancel()
        tables = viewModelScope.launch {
            try {
                val found = gateway.call { debug.catalog(store) }
                _state.update { it.copy(tables = found.sortedForReading()) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { it.copy(tables = emptyList()) }
            }
        }
    }
}

internal class SqlActions(
    val store: (DebugStore) -> Unit = {},
    val sql: (String) -> Unit = {},
    val insert: (String) -> Unit = {},
    val run: () -> Unit = {},
    val cancel: () -> Unit = {},
    val save: (String) -> Unit = {},
    val forget: (String) -> Unit = {},
)

@Composable
internal fun DebugSqlScreen(nav: DebugNav, vm: DebugSqlViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    DebugSqlContent(state, nav, SqlActions(vm::setStore, vm::setSql, vm::insert, vm::run, vm::cancel, vm::save, vm::forget))
}

private enum class SqlSheet { History, Tables }

@Composable
internal fun DebugSqlContent(state: DebugSqlState, nav: DebugNav, actions: SqlActions) {
    var sheet by rememberSaveable { mutableStateOf<SqlSheet?>(null) }
    var naming by rememberSaveable { mutableStateOf(false) }
    var openRow by rememberSaveable { mutableStateOf<Int?>(null) }
    LaunchedEffect(state.result) { if (state.result == null) openRow = null }

    DebugPage(
        stringResource(R.string.debug_sql),
        DebugLoad(state),
        "open the query editor",
        nav,
        onRefresh = null,
    ) {
        item { Choices(storeChoices(), state.store, actions.store) }
        item { QueryEditor(state, actions, onHistory = { sheet = SqlSheet.History }, onTables = { sheet = SqlSheet.Tables }, onSave = { naming = true }) }
        state.error?.let { error -> item { Notice(queryErrorText(error), OmTheme.colors.danger) } }
        state.result?.let { result -> results(result) { openRow = it } }
    }

    val result = state.result
    val row = openRow
    if (result != null && row != null && row < result.rows.size) RowSheet(result, row) { openRow = null }
    when (sheet) {
        SqlSheet.History -> Sheet({ sheet = null }) {
            HistoryBody(state.book, onPick = { actions.sql(it); sheet = null }, onForget = actions.forget)
        }
        SqlSheet.Tables -> Sheet({ sheet = null }) { TablesBody(state.tables, actions.insert) }
        null -> Unit
    }
    if (naming) SaveDialog(onSave = { actions.save(it); naming = false }, onDismiss = { naming = false })
}

@Composable
internal fun storeChoices(): List<Pair<DebugStore, String>> = listOf(
    DebugStore.Sqlite to stringResource(R.string.debug_store_sqlite),
    DebugStore.Analytics to stringResource(R.string.debug_store_analytics),
)

@Composable
private fun QueryEditor(state: DebugSqlState, actions: SqlActions, onHistory: () -> Unit, onTables: () -> Unit, onSave: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        OutlinedTextField(
            value = state.sql,
            onValueChange = actions.sql,
            label = { Text(stringResource(R.string.debug_query)) },
            textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
            ),
            minLines = 4,
            maxLines = 12,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            InlineButton(stringResource(R.string.debug_tables), onClick = onTables)
            InlineButton(stringResource(R.string.debug_history_saved), onClick = onHistory)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm), verticalAlignment = Alignment.CenterVertically) {
            if (state.running) {
                OutlinedButton(onClick = actions.cancel) { Text(stringResource(R.string.debug_cancel)) }
                Secondary(stringResource(R.string.debug_running))
            } else {
                Button(onClick = actions.run, enabled = state.sql.isNotBlank()) { Text(stringResource(R.string.debug_run)) }
                TextButton(onClick = onSave, enabled = state.sql.isNotBlank()) { Text(stringResource(R.string.debug_save_current)) }
            }
        }
    }
}

/** What went wrong with a query: the database's own words where it has some. */
@Composable
internal fun queryErrorText(error: Throwable): String = when {
    error is GatewayException.ServerError && (error.status == 503 || error.code == "QUEUE_FULL") -> stringResource(R.string.debug_query_busy)
    error is GatewayException.ServerError && error.status == 504 -> stringResource(R.string.debug_query_timeout)
    error is GatewayException.ServerError && !error.body.isNullOrBlank() -> error.body.orEmpty()
    error is GatewayException.NotFound -> stringResource(R.string.debug_unsupported_body)
    else -> error.message ?: stringResource(R.string.debug_error)
}

private const val TITLE_COLUMNS = 5

private fun LazyListScope.results(result: SqlResult, onOpen: (Int) -> Unit) {
    item {
        val share = rememberFileSharer()
        Column {
            SectionTitle(stringResource(R.string.debug_results))
            Secondary(stringResource(R.string.debug_rows_ms, numberText(result.rowCount), decimalText(result.timing)))
            if (result.rows.isNotEmpty()) {
                Row {
                    InlineButton(stringResource(R.string.debug_share_csv)) { share("query.csv", "text/csv", result.toCsv()) }
                    InlineButton(stringResource(R.string.debug_share_json)) { share("query.json", "application/json", result.toJson()) }
                }
            }
        }
    }
    if (result.truncated) {
        item { Notice(stringResource(R.string.debug_row_cap, numberText(result.rowCap ?: result.rows.size)), OmTheme.colors.warning) }
    }
    if (result.rows.isEmpty()) item { EmptyNote(stringResource(R.string.debug_no_rows)) }
    items(result.rows.size) { index -> RowCard(result.columns, result.rows[index].map { it.cellText() }) { onOpen(index) } }
}

/** One row read down rather than across: the first column names it, a few more follow. */
@Composable
internal fun RowCard(columns: List<String>, cells: List<String>, onOpen: () -> Unit) {
    DebugCard(onClick = onOpen) {
        CardTitle(cells.firstOrNull().orEmpty().take(MAX_CELL), chevron = true)
        columns.zip(cells).drop(1).take(TITLE_COLUMNS - 1).forEach { (column, cell) ->
            Fact(column, cell.take(MAX_CELL))
        }
    }
}

private const val MAX_CELL = 160

@Composable
private fun RowSheet(result: SqlResult, index: Int, onClose: () -> Unit) = Sheet(onClose) {
    RowBody(stringResource(R.string.debug_row_n, numberText(index + 1)), result.columns, result.rows[index].map { it.cellText() })
}

@Composable
internal fun RowBody(title: String, columns: List<String>, cells: List<String>) {
    Text(title, style = MaterialTheme.typography.titleMedium, color = OmTheme.colors.textPrimary)
    columns.zip(cells).forEach { (column, cell) ->
        Column {
            Secondary(column)
            CodeBlock(cell)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun Sheet(onClose: () -> Unit, content: @Composable () -> Unit) {
    ModalBottomSheet(onDismissRequest = onClose, containerColor = OmTheme.colors.bgPrimary) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = OmSpacing.lg)
                .navigationBarsPadding()
                .padding(bottom = OmSpacing.xl),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) { content() }
    }
}

@Composable
internal fun HistoryBody(book: QueryBook, onPick: (String) -> Unit, onForget: (String) -> Unit) {
    SectionTitle(stringResource(R.string.debug_saved))
    if (book.saved.isEmpty()) Secondary(stringResource(R.string.debug_no_saved))
    book.saved.forEach { query ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).clickable { onPick(query.sql) }.heightIn(min = 48.dp)) {
                Body(query.name)
                Secondary(query.sql, maxLines = 2)
            }
            IconButton(onClick = { onForget(query.name) }) {
                Icon(Icons.Outlined.DeleteOutline, stringResource(R.string.debug_delete), tint = OmTheme.colors.textSecondary)
            }
        }
    }
    SectionTitle(stringResource(R.string.debug_recent))
    if (book.recent.isEmpty()) Secondary(stringResource(R.string.debug_no_recent))
    book.recent.forEach { sql ->
        Text(
            sql,
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            color = OmTheme.colors.textPrimary,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.fillMaxWidth().clickable { onPick(sql) }.heightIn(min = 48.dp).padding(vertical = OmSpacing.sm),
        )
    }
}

@Composable
private fun TablesBody(tables: List<CatalogTable>, onInsert: (String) -> Unit) {
    Secondary(stringResource(R.string.debug_insert_hint))
    if (tables.isEmpty()) Secondary(stringResource(R.string.debug_no_tables))
    tables.forEach { table ->
        Disclosure(table.tableName) {
            TextButton(onClick = { onInsert(table.tableName) }) { Text(table.tableName) }
            table.columns.forEach { column -> Fact(column.type, column.name, onClick = { onInsert(column.name) }) }
        }
    }
}

@Composable
private fun SaveDialog(onSave: (String) -> Unit, onDismiss: () -> Unit) {
    var name by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.debug_save_query)) },
        text = {
            OutlinedTextField(name, { name = it }, label = { Text(stringResource(R.string.debug_query_name)) }, singleLine = true)
        },
        confirmButton = {
            TextButton(onClick = { onSave(name) }, enabled = name.isNotBlank()) { Text(stringResource(R.string.debug_save)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.debug_cancel)) } },
    )
}
