// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.debug.DocumentGraph
import dev.omnesis.android.transport.dto.debug.GraphVertex
import javax.inject.Inject
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** A place the graph can start from: a document, or a person through a document that names them. */
sealed interface GraphStart {
    data class Document(val id: String, val title: String? = null, val sourceId: String? = null) : GraphStart
    data class Person(val id: String, val name: String) : GraphStart
}

/** Where the reader is: the start they chose, and the items they centred since, latest last. */
data class GraphPosition(
    val start: GraphStart? = null,
    val trail: List<String> = emptyList(),
    val options: GraphOptions = GraphOptions(),
)

@HiltViewModel
class DebugGraphViewModel internal constructor(private val gateway: DebugGateway, val catalog: SourceCatalog) : ViewModel() {
    @Inject constructor(session: SessionManager, catalog: SourceCatalog) : this(SessionDebugGateway(session), catalog)

    private var words = ""
    private val _position = MutableStateFlow(GraphPosition())
    val position: StateFlow<GraphPosition> = _position.asStateFlow()

    private val startsLoader = DebugLoader {
        gateway.call {
            catalog.ensureLoaded(admin)
            findStarts(words)
        }
    }

    /** What the reader's words matched. An empty list means nothing did. */
    val starts: StateFlow<DebugLoad<List<GraphStart>>> = startsLoader.state

    private val graphLoader = DebugLoader {
        val (start, _, options) = _position.value
        gateway.call {
            catalog.ensureLoaded(admin)
            when (start) {
                null -> DocumentGraph()
                is GraphStart.Document -> debug.documentGraph(start.id, options.depth, options.fanout)
                is GraphStart.Person -> search.personDocuments(start.id, limit = 1).firstOrNull()
                    ?.let { debug.documentGraph(it.id, options.depth, options.fanout) }
                    ?: DocumentGraph()
            }
        }
    }

    /** The graph around the chosen start. */
    val graph: StateFlow<DebugLoad<DocumentGraph>> = graphLoader.state

    fun search(text: String) {
        val query = graphQuery(text) ?: return
        if (query is GraphQuery.Document) return start(GraphStart.Document(query.id))
        words = text
        _position.update { it.copy(start = null, trail = emptyList()) }
        viewModelScope.launch { startsLoader.load(clear = true) }
    }

    private suspend fun GatewayClients.findStarts(text: String): List<GraphStart> = when (val query = graphQuery(text)) {
        is GraphQuery.Address -> debug.documentIdsForUrl(query.url).map { id ->
            val document = search.document(id)
            GraphStart.Document(id, document.title, document.sourceId)
        }
        is GraphQuery.Words -> coroutineScope {
            val people = async { search.people(query.text, limit = 5) }
            val documents = search.search(query.text, limit = 20).results.distinctBy { it.documentId }
            people.await().map { GraphStart.Person(it.id, it.canonicalName) } +
                documents.map { GraphStart.Document(it.documentId, it.title, it.sourceId) }
        }
        else -> emptyList()
    }

    fun start(from: GraphStart) {
        _position.update { it.copy(start = from, trail = emptyList()) }
        viewModelScope.launch { graphLoader.load(clear = true) }
    }

    fun refresh() {
        if (_position.value.start != null) viewModelScope.launch { graphLoader.load() }
    }

    fun centre(vertexId: String) = _position.update { it.copy(trail = it.trail + vertexId) }

    /** One step back the way the reader came: the item centred before, then the list of starts. */
    fun back() = _position.update {
        if (it.trail.isNotEmpty()) it.copy(trail = it.trail.dropLast(1)) else it.copy(start = null)
    }

    fun setOptions(options: GraphOptions) {
        val before = _position.value.options
        _position.update { it.copy(options = options) }
        // Only these two change what the gateway walks; the rest is a view of the same graph.
        if (options.depth != before.depth || options.fanout != before.fanout) refresh()
    }
}

/** What a [DebugGraphContent] can ask for. */
class GraphActions(
    val search: (String) -> Unit = {},
    val start: (GraphStart) -> Unit = {},
    val centre: (String) -> Unit = {},
    val back: () -> Unit = {},
    val options: (GraphOptions) -> Unit = {},
    val refresh: () -> Unit = {},
)

@Composable
internal fun DebugGraphScreen(nav: DebugNav, vm: DebugGraphViewModel = hiltViewModel()) {
    val position by vm.position.collectAsStateWithLifecycle()
    val starts by vm.starts.collectAsStateWithLifecycle()
    val graph by vm.graph.collectAsStateWithLifecycle()
    val actions = remember(vm) { GraphActions(vm::search, vm::start, vm::centre, vm::back, vm::setOptions, vm::refresh) }
    DebugGraphContent(position, starts, graph, vm.catalog, nav, actions)
}

@Composable
internal fun DebugGraphContent(
    position: GraphPosition,
    starts: DebugLoad<List<GraphStart>>,
    graph: DebugLoad<DocumentGraph>,
    catalog: SourceCatalog,
    nav: DebugNav,
    actions: GraphActions,
) {
    BackHandler(enabled = position.start != null) { actions.back() }
    val leave = DebugNav(
        back = { if (position.start != null) actions.back() else nav.back() },
        open = nav.open,
        openDocument = nav.openDocument,
        openPerson = nav.openPerson,
        openTask = nav.openTask,
        openConversation = nav.openConversation,
        openSettings = nav.openSettings,
    )
    val title = stringResource(R.string.debug_graph)
    val field: LazyListScope.() -> Unit = { item { StartField(actions.search) } }
    when {
        position.start != null -> {
            val shown = remember(graph.value, position.options) { graph.value?.shown(position.options) }
            DebugPage(title, graph, "load the graph", leave, actions.refresh, header = {
                field()
                item { DebugCard { Disclosure(stringResource(R.string.debug_graph_options)) { OptionsBody(position.options, actions.options) } } }
            }) { value -> if (shown != null) around(position, value, shown, catalog, nav, actions) }
        }
        // Nothing was looked for yet, so there is nothing to load.
        starts == DebugLoad<List<GraphStart>>() -> DebugPage(title, DebugLoad(Unit), "", leave, null, header = field) {
            item { EmptyNote(stringResource(R.string.debug_graph_start_hint)) }
        }
        else -> DebugPage(title, starts, "find a document or a person", leave, null, header = field) { found ->
            if (found.isEmpty()) item { EmptyNote(stringResource(R.string.debug_graph_unresolved)) }
            items(found.size) { index -> StartCard(found[index], catalog) { actions.start(found[index]) } }
        }
    }
}

@Composable
private fun StartField(onSearch: (String) -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    val keyboard = LocalSoftwareKeyboardController.current
    val submit = {
        keyboard?.hide()
        onSearch(text)
    }
    OutlinedTextField(
        text,
        { text = it },
        label = { Text(stringResource(R.string.debug_find_document)) },
        singleLine = true,
        trailingIcon = {
            IconButton(onClick = submit) { Icon(Icons.Outlined.Search, stringResource(R.string.debug_find_document)) }
        },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { submit() }),
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun StartCard(start: GraphStart, catalog: SourceCatalog, onClick: () -> Unit) {
    DebugCard(onClick = onClick) {
        when (start) {
            is GraphStart.Document -> {
                CardTitle(start.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.debug_untitled_document), chevron = true) {
                    start.sourceId?.let { SourceIcon(catalog.iconModel(it), size = 18.dp) }
                }
                start.sourceId?.let { Secondary(catalog.familyLabel(it)) }
            }
            is GraphStart.Person -> {
                CardTitle(start.name.ifBlank { stringResource(R.string.debug_person) }, chevron = true)
                Secondary(stringResource(R.string.debug_person))
            }
        }
    }
}

@Composable
private fun OptionsBody(options: GraphOptions, onChange: (GraphOptions) -> Unit) {
    Secondary(stringResource(R.string.debug_graph_depth))
    Choices(GraphOptions.DEPTHS.map { it to numberText(it) }, options.depth) { onChange(options.copy(depth = it)) }
    Secondary(stringResource(R.string.debug_graph_fanout))
    Choices(GraphOptions.FANOUTS.map { it to numberText(it) }, options.fanout) { onChange(options.copy(fanout = it)) }
    OptionSwitch(stringResource(R.string.debug_graph_collapse), options.collapseDuplicates) { onChange(options.copy(collapseDuplicates = it)) }
    OptionSwitch(stringResource(R.string.debug_graph_mentions), options.showMentions) { onChange(options.copy(showMentions = it)) }
    OptionSwitch(stringResource(R.string.debug_graph_hide_attachment), options.hideAttachmentPeople) {
        onChange(options.copy(hideAttachmentPeople = it))
    }
}

@Composable
private fun OptionSwitch(label: String, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().toggleable(on, role = Role.Switch, onValueChange = onChange).heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textPrimary, modifier = Modifier.weight(1f))
        Switch(checked = on, onCheckedChange = null)
    }
}

/** The centred item and everything one step from it, grouped by how they are connected. */
private fun LazyListScope.around(
    position: GraphPosition,
    graph: DocumentGraph,
    shown: ShownGraph,
    catalog: SourceCatalog,
    nav: DebugNav,
    actions: GraphActions,
) {
    // An item the options now hide cannot stay centred, so the last one still shown is.
    val centre = position.trail.lastOrNull { it in shown.vertices }
        ?: (position.start as? GraphStart.Person)?.let { start -> shown.vertices.values.firstOrNull { it.personId == start.id }?.id }
        ?: shown.seeds.firstOrNull { it in shown.vertices }
    val vertex = shown.vertices[centre]
    if (vertex == null) {
        item { EmptyNote(stringResource(R.string.debug_nothing)) }
        return
    }
    item { CentreCard(vertex, shown.merged[vertex.id].orEmpty(), catalog, nav) }
    if (graph.truncated) item { Notice(stringResource(R.string.debug_graph_truncated), OmTheme.colors.warning) }
    val groups = shown.neighbours(vertex.id)
    if (groups.isEmpty()) item { EmptyNote(stringResource(R.string.debug_no_connections)) }
    groups.forEach { (type, neighbours) ->
        item { SectionTitle("${humanizeCode(type)} · ${numberText(neighbours.size)}") }
        items(neighbours.size) { index ->
            val neighbour = neighbours[index]
            DebugCard(onClick = { actions.centre(neighbour.vertex.id) }) {
                CardTitle(vertexTitle(neighbour.vertex), chevron = true) { VertexIcon(neighbour.vertex, catalog) }
                val arrow = if (!neighbour.directed) null else if (neighbour.outgoing) "→" else "←"
                Secondary(listOfNotNull(arrow, vertexKind(neighbour.vertex, catalog)).joinToString(" "))
            }
        }
    }
    item { Secondary(stringResource(R.string.debug_graph_stats, numberText(shown.vertices.size), numberText(shown.edges.size))) }
}

@Composable
private fun CentreCard(vertex: GraphVertex, merged: List<GraphVertex>, catalog: SourceCatalog, nav: DebugNav) {
    DebugCard {
        CardTitle(vertexTitle(vertex)) { VertexIcon(vertex, catalog) }
        Secondary(vertexKind(vertex, catalog))
        vertex.documentId?.let { id ->
            InlineButton(stringResource(R.string.debug_open_document)) { nav.openDocument(id) }
        }
        vertex.personId?.let { id ->
            InlineButton(stringResource(R.string.debug_open_person)) { nav.openPerson(id, vertex.canonicalName) }
        }
        if (merged.isNotEmpty()) {
            Disclosure(stringResource(R.string.debug_merged_n, numberText(merged.size))) {
                merged.forEach { duplicate ->
                    Fact(duplicate.sourceId?.let(catalog::familyLabel).orEmpty(), vertexTitle(duplicate), onClick = duplicate.documentId?.let { { nav.openDocument(it) } })
                }
            }
        }
    }
}

@Composable
private fun VertexIcon(vertex: GraphVertex, catalog: SourceCatalog) {
    vertex.sourceId?.let { SourceIcon(catalog.iconModel(it), size = 18.dp) }
}

@Composable
private fun vertexTitle(vertex: GraphVertex): String =
    (vertex.canonicalName ?: vertex.title)?.takeIf { it.isNotBlank() }
        ?: stringResource(if (vertex.kind == "person") R.string.debug_person else R.string.debug_untitled_document)

@Composable
private fun vertexKind(vertex: GraphVertex, catalog: SourceCatalog): String = when {
    vertex.kind == "person" -> stringResource(R.string.debug_person)
    vertex.sourceId != null -> listOfNotNull(catalog.familyLabel(vertex.sourceId.orEmpty()), vertex.documentType?.let(::humanizeCode)).joinToString(" · ")
    vertex.kind == "document" -> vertex.documentType?.let(::humanizeCode) ?: MISSING
    else -> stringResource(R.string.debug_record)
}
