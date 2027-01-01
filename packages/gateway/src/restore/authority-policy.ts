// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A backup contributes data, never an implicit grant to its devices or integrations. */
export type RestoreTablePolicy =
  | "keep-target"
  | "discard-work"
  | "rebuild-derived"
  | "import-data"
  | "reconcile-devices"
  | "reconcile-retirements"
  | "pause-sources"
  | "review-memberships"
  | "pause-data";

// Exact names are intentional: a new table requires a restore authority review.
const groups: Record<
  "keep-target" | "discard-work" | "rebuild-derived" | "import-data",
  readonly string[]
> = {
  "keep-target": [
    "access_audit_events",
    "access_grant_capabilities",
    "access_grants",
    "access_host_agent_grants",
    "access_host_identity_bindings",
    "access_level_capabilities",
    "access_levels",
    "access_principals",
    // A per-source filter is part of the destination's access, like the capability it narrows.
    "access_scope_capabilities",
    "access_scope_legacy_denials",
    "access_scope_policy_sources",
    "answer_approvals",
    "answer_audit_events",
    "answer_audit_payloads",
    "answer_conversation_tombstones",
    "answer_conversations",
    "answer_egress_events",
    "answer_egress_payloads",
    "answer_messages",
    "answer_releases",
    "answer_request_tombstones",
    // The question behind every kept Answer audit event, approval and release, with the
    // read scope that still guards it. The restore ends the ones that were open.
    "answer_task_scope",
    "answer_task_scope_documents",
    "answer_tasks",
    "answer_workflow_disclosure",
    "answer_workflow_grants",
    "answer_workflows",
    "applied_migrations",
    "direct_audit_events",
    "direct_audit_payloads",
    "direct_audit_sessions",
    "lab_features",
    // MCP event delivery belongs to the destination's connections, like subscriptions.
    "mcp_event_deliveries",
    "mcp_event_polls",
    "mcp_event_streams",
    "mcp_event_subscriptions",
    "mcp_event_tickets",
    "mcp_events",
    "oauth_access_tokens",
    "oauth_clients",
    "oauth_execution_bindings",
    "oauth_refresh_tokens",
    "pairing_redemption_receipts",
    "principal_credentials",
    // An enrolled owner identity belongs to the destination, not imported history.
    "recording_known_voices",
    "recording_voice_profiles",
    "privacy_policy_families",
    "privacy_policy_state",
    "privacy_policy_versions",
    "revoked_device_keys",
    "schema_migrations",
    "scope_policy_mutation_context",
    "sessions",
    "subscription_approvals",
    "subscription_audit_events",
    "subscription_firing_evidence",
    "subscription_firings",
    "subscription_grants",
    "subscription_revisions",
    "subscription_workflow_disclosure",
    "subscriptions",
    "token_identity_labels",
    "tokens",
    "watch_instructions",
  ],
  "discard-work": [
    "answer_completion_deliveries",
    "device_doctor_runs",
    "device_pairings",
    "knowledge_batch_regions",
    "knowledge_batches",
    "knowledge_candidate_decision_work",
    "knowledge_cascade_frontier",
    "knowledge_cascade_jobs",
    // The verdicts of a batch go with its frontier.
    "knowledge_claim_outcomes",
    "knowledge_conversion_deferrals",
    "knowledge_cue_pending",
    "knowledge_decision_input_subjects",
    "knowledge_decision_inputs",
    "knowledge_decision_privacy",
    "knowledge_frontier",
    "knowledge_historical_admissions",
    "knowledge_organization_cohorts",
    "knowledge_organization_members",
    "knowledge_organization_targets",
    // Restore rebuilds pending edits and source reviews only for surviving owners.
    "knowledge_owner_changes",
    "knowledge_owner_retire_guard",
    "knowledge_owner_withdraw_guard",
    "knowledge_owner_write_guard",
    "knowledge_projection_cleanup",
    "knowledge_root_changes",
    "knowledge_routing_hints",
    "knowledge_work",
    "membership_inventory_items",
    "membership_inventory_pages",
    "membership_inventory_scopes",
    "membership_inventory_stages",
    "mobile_permission_health",
    "note_agent_handoffs",
    "notification_deliveries",
    "notifications",
    "oauth_authorization_requests",
    "pending_source_page_observations",
    "pending_source_pages",
    "reauth_reminders",
    "snapshot_absence_cascade_outbox",
    "source_mode_transition_publications",
    "source_mode_transitions",
    "source_stream_cleanups",
    "source_content_passes",
    "source_sync_issues",
    "storage_cleanup_jobs",
    "storage_trim_job_cascades",
    "storage_trim_jobs",
    "subscription_deliveries",
    "subscription_firing_answer_authorities",
    "subscription_firing_outcome_authorities",
    // A run's report belongs to the delivery that started it.
    "subscription_firing_outcomes",
    "watch_compile_estimates",
  ],
  "rebuild-derived": [
    "canonicalization_state",
    "catalog_table_stats",
    "conversation_evidence_projections",
    // Hashed words still reveal membership. Recompute from imported pages locally.
    "knowledge_cue_owners",
    "knowledge_cues",
    "knowledge_temporal_document_epochs",
    "knowledge_temporal_epoch_reset",
    "link_reconcile_state",
    "link_stats",
    "link_stats_counters",
    "mutable_list_revisions",
    "near_dup_df",
    "near_dup_df_meta",
    "near_dup_edges",
    "near_dup_inbox",
    "near_dup_lsh_buckets",
    "near_dup_signatures",
    "refresh_meta",
    "source_inventories",
    "source_inventory_documents",
    "source_stats",
    "transcription_vocabulary_document_profiles",
    "transcription_vocabulary_document_terms",
    "transcription_vocabulary_profiles",
    "transcription_vocabulary_refresh_state",
    "transcription_vocabulary_spellings",
    "transcription_vocabulary_state",
    "transcription_vocabulary_terms",
  ],
  "import-data": [
    "recording_sessions",
    "recording_chunks",
    "recording_marks",
    "recording_speakers",
    "recording_participants",
    "recording_conversations",
    "recording_suggestion_dismissals",
    "agent_messages",
    "cognition_consumption_edges",
    "cognition_coverage",
    "cognition_decisions",
    "cognition_notes",
    "cognition_run_attribution",
    "cognition_spend",
    "cognition_spend_daily",
    "cognition_sweep_tally",
    "cognition_synthesis_admissions",
    "conversation_read_state",
    "date_mention_judgements",
    "dev_annotations",
    "doc_annotation_evidence",
    "doc_annotations",
    "document_absence_observations",
    "document_absence_scopes",
    "document_absences",
    // Travels with the restored Watch cursor that reads it by sequence number.
    "document_deletions",
    "document_extracted_dates",
    "document_links",
    // Restore copies rows with triggers removed, so what triggers keep from documents
    // travels with the documents it describes. Startup then turns filter indexing on or
    // off for this library's own saved filters, cutting every record again when it turns on.
    "document_filter_index_queue",
    "document_filter_levels",
    "document_filter_names",
    "document_filter_postings",
    "document_filter_record_counts",
    "document_filter_records",
    "document_filter_slots",
    "document_filter_terms",
    "document_filter_value_queue",
    "document_filter_value_sources",
    "source_filter_indexing",
    "source_version_counts",
    // The lists collectors published for the restored sources' filterable fields.
    "source_filter_item_members",
    "source_filter_items",
    "source_filter_lists",
    // Descriptions of the restored documents' pictures; the pictures' own state is rechecked at startup.
    "document_captions",
    "document_continuations",
    "document_item_layouts",
    "document_items",
    "document_people",
    "document_temporal_projection_sources",
    "document_temporal_projections",
    "documents",
    "interest_brief_reactions",
    "interest_signals",
    "knowledge_candidate_sources",
    "knowledge_changes",
    "knowledge_checkpoints",
    "knowledge_claims",
    "knowledge_decisions",
    "knowledge_dependencies",
    "knowledge_discovery_coverage",
    "knowledge_discovery_targets",
    "knowledge_evidence",
    "knowledge_links",
    "knowledge_node_tombstones",
    "knowledge_nodes",
    "knowledge_operational_arcs",
    "knowledge_outcome_assessment_sources",
    "knowledge_outcome_assessments",
    "knowledge_reconciliation_revisions",
    "knowledge_retired_loop_sources",
    "knowledge_revision_dependencies",
    "knowledge_revisions",
    "knowledge_source_revisions",
    "live_voice_usage",
    "merge_candidates",
    "merge_rules",
    "morning_brief_deliveries",
    "morning_brief_items",
    "morning_brief_references",
    "morning_briefs",
    "non_identifying_emails",
    "note_agent_meta",
    "note_entries",
    "note_shares",
    "note_share_removed",
    "observation_citations",
    "observation_outcomes",
    "observation_related_loops",
    "observations",
    "open_loop_docs",
    "open_loop_ledger",
    "open_loop_people",
    "open_loops",
    "pending_edges",
    "people",
    "person_alias_assertions",
    "person_aliases",
    "person_annotation_evidence",
    "person_annotations",
    "person_equivalences",
    "removed_documents",
    "removed_source_hosts",
    "removed_sources",
    "replica_deletion_claims",
    "replica_snapshot_observations",
    "retired_loops",
    "snapshot_absence_deletions",
    "source_document_profiles",
    "source_family_meta",
    "source_frontiers",
    "source_watermarks",
    "source_wipe_epoch",
    "source_wire_contracts",
    "sync_state",
    "temporal_annotation_documents",
    "temporal_annotation_evidence",
    "temporal_annotation_loops",
    "temporal_annotation_people",
    "temporal_annotation_projections",
    "temporal_annotations",
    "worth_answers",
  ],
};

const policies = new Map<string, RestoreTablePolicy>();
for (const policy of ["keep-target", "discard-work", "rebuild-derived", "import-data"] as const) {
  for (const name of groups[policy]) {
    if (policies.has(name)) throw new Error("A restore table has conflicting authority policies");
    policies.set(name, policy);
  }
}
policies.set("devices", "reconcile-devices");
policies.set("forgotten_devices", "reconcile-retirements");
policies.set("source_device_archives", "reconcile-retirements");
policies.set("sources", "pause-sources");
policies.set("source_devices", "review-memberships");
policies.set("source_member_config_contracts", "review-memberships");
policies.set("storage_retention_bindings", "discard-work");
policies.set("storage_source_incarnations", "discard-work");
policies.set("cognition_engine_state", "keep-target");

policies.set("knowledge_candidates", "pause-data");
policies.set("note_agent_runs", "pause-data");
policies.set("cognition_runs", "pause-data");
policies.set("note_share_items", "pause-data");
policies.set("voice_note_transcriptions", "pause-data");

export function desktopRestoreTablePolicy(name: string): RestoreTablePolicy {
  const policy = policies.get(name);
  if (!policy)
    throw new Error("This backup contains a database table without a reviewed restore policy");
  return policy;
}
export function desktopRestoreReviewedTables(): readonly string[] {
  return [...policies.keys()].sort();
}
