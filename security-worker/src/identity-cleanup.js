// A disabled Identity is an audit attribution record until every guard passes.
// Only Security DB metadata is touched; never call a service or an R2 binding.
const KNOWN_TABLES = new Set([
  "security_identities", "security_credentials", "security_service_links",
  "security_invitations", "security_setup_sessions", "security_challenges",
  "security_handoffs", "security_tcloud_client_vaults", "security_tcloud_key_envelopes",
  "security_active_sessions", "security_audit_events", "security_ai_budget_policies",
  "security_health_members", "security_health_config", "security_health_vaults", "security_health_grants",
  "security_tcloud_admin_key_transfers",
  "security_runtime_state", "security_definition_events", "security_definition_updates", "security_audit_daily"
]);
// Reviewed derived counts contain no Identity/link/credential/key references.
// These triggers only maintain those counts; unknown triggers still stop cleanup.
const KNOWN_TRIGGERS = new Set(["security_audit_daily_insert", "security_audit_daily_delete", "security_audit_daily_update", "health_members_only", "health_members_only_update", "payments_owner_only", "payments_owner_only_update", "household_account_guard", "household_account_guard_update", "portfolio_account_guard", "portfolio_account_guard_update", "workout_owner_only", "workout_owner_only_update", "study_log_owner_only", "study_log_owner_only_update"]);

export const DISABLED_IDENTITY_CLEANUP_LIMIT = 20;

// Reused for candidate selection AND each mutation to close the read/delete race.
// Unknown states and even expired setup/challenge/handoff rows block deletion;
// their existing scheduled expiry cleanup must finish first.
export const DISABLED_IDENTITY_CLEANUP_GUARD = `
  identity.status = 'disabled' AND identity.id != 'primary-admin' AND identity.is_security_admin = 0
  AND datetime(identity.updated_at) < datetime(?1)
  AND (identity.last_login_at IS NULL OR datetime(identity.last_login_at) < datetime(?1))
  AND (identity.last_seen_at IS NULL OR datetime(identity.last_seen_at) < datetime(?1))
  AND NOT EXISTS (SELECT 1 FROM security_credentials c WHERE c.identity_id = identity.id AND c.status != 'revoked')
  AND NOT EXISTS (SELECT 1 FROM security_service_links l WHERE l.identity_id = identity.id
    AND (l.status != 'disabled' OR l.service IN ('ai', 'downloader', 'downloader2', 'inventory', 'health', 'payments', 'household', 'calendar', 'portfolio', 'workout', 'study-log')))
  AND NOT EXISTS (SELECT 1 FROM security_invitations v WHERE v.identity_id = identity.id AND v.status NOT IN ('used', 'revoked', 'expired'))
  AND NOT EXISTS (SELECT 1 FROM security_invitations v WHERE v.created_by_identity_id = identity.id)
  AND NOT EXISTS (SELECT 1 FROM security_health_members WHERE identity_id=identity.id)
  AND NOT EXISTS (SELECT 1 FROM security_health_vaults WHERE identity_id=identity.id)
  AND NOT EXISTS (SELECT 1 FROM security_health_grants WHERE identity_id=identity.id)
  AND NOT EXISTS (SELECT 1 FROM security_ai_budget_policies p WHERE p.identity_id = identity.id)
  AND NOT EXISTS (SELECT 1 FROM security_setup_sessions s WHERE s.identity_id = identity.id
    OR s.credential_id IN (SELECT credential_id FROM security_credentials WHERE identity_id = identity.id))
  AND NOT EXISTS (SELECT 1 FROM security_challenges c WHERE c.identity_id = identity.id
    OR c.invitation_id IN (SELECT id FROM security_invitations WHERE identity_id = identity.id))
  AND NOT EXISTS (SELECT 1 FROM security_handoffs h WHERE h.identity_id = identity.id
    OR h.credential_id IN (SELECT credential_id FROM security_credentials WHERE identity_id = identity.id)
    OR h.service_link_id IN (SELECT id FROM security_service_links WHERE identity_id = identity.id))
  AND NOT EXISTS (SELECT 1 FROM security_tcloud_client_vaults v WHERE v.identity_id = identity.id
    OR v.credential_id IN (SELECT credential_id FROM security_credentials WHERE identity_id = identity.id))
  AND NOT EXISTS (SELECT 1 FROM security_tcloud_key_envelopes e WHERE e.identity_id = identity.id
    OR e.credential_id IN (SELECT credential_id FROM security_credentials WHERE identity_id = identity.id)
    OR e.service_link_id IN (SELECT id FROM security_service_links WHERE identity_id = identity.id))
  AND NOT EXISTS (SELECT 1 FROM security_credentials c WHERE c.identity_id != identity.id
    AND c.registered_via_invitation_id IN (SELECT id FROM security_invitations WHERE identity_id = identity.id))
  AND NOT EXISTS (SELECT 1 FROM security_active_sessions s WHERE
    (s.identity_id = identity.id
      OR s.credential_id IN (SELECT credential_id FROM security_credentials WHERE identity_id = identity.id)
      OR s.service_link_id IN (SELECT id FROM security_service_links WHERE identity_id = identity.id))
    AND (s.identity_id IS NULL OR s.identity_id != identity.id OR s.ended_at IS NULL
      OR COALESCE((datetime(s.ended_at) < datetime(?1) AND datetime(s.last_seen_at) < datetime(?1)
        AND s.expires_at < unixepoch(?1)), 0) = 0))
  AND NOT EXISTS (SELECT 1 FROM security_audit_events a WHERE a.identity_id = identity.id
    OR a.target_id = identity.id OR instr(a.details_json, identity.id) > 0
    OR a.service_link_id IN (SELECT id FROM security_service_links WHERE identity_id = identity.id)
    OR a.target_id IN (SELECT id FROM security_service_links WHERE identity_id = identity.id)
    OR a.target_id IN (SELECT credential_id FROM security_credentials WHERE identity_id = identity.id)
    OR a.target_id IN (SELECT id FROM security_invitations WHERE identity_id = identity.id))
`;

export async function cleanupDisabledIdentities(db, retentionCutoff) {
  if (!Number.isFinite(Date.parse(retentionCutoff))) throw new Error("Invalid Identity retention cutoff");
  // New tables/triggers require a new dependency review before enabling deletion.
  const schema = await db.prepare("SELECT name, type, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'trigger') AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name != 'd1_migrations' ORDER BY type,name").all();
  const windows=row=>row.tbl_name==='security_windows_authority_versions'||row.name.startsWith('windows_');
  const windowsRows=(schema.results||[]).filter(windows);
  if(windowsRows.length) {
    // The optional table has no FK/cascade into Identity. Its exact triggers
    // only advance tombstones; keeping them prevents delete/recreate revival.
    const shape=windowsRows.map(r=>[r.type,r.name,r.tbl_name,r.sql.replace(/\r\n?/g,'\n')]);
    const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(shape))))]
      .map(value=>value.toString(16).padStart(2,'0')).join('');
    if(hash!=='953eaa6945a4f7dd167e467de9d500ff32c5ac304dce6d829683ccfcad088a8d') {
      console.warn('Identity cleanup skipped: Windows authority schema requires review');
      return {deleted:0,skipped:'schema'};
    }
    schema.results=schema.results.filter(row=>!windows(row));
  }
  if ((schema.results || []).some((row) => row.type === "trigger" ? !KNOWN_TRIGGERS.has(row.name) : !KNOWN_TABLES.has(row.name))
    || [...KNOWN_TABLES].some((name) => !(schema.results || []).some((row) => row.name === name))) {
    console.warn("Identity cleanup skipped: schema requires dependency review");
    return { deleted: 0, skipped: "schema" };
  }
  const candidates = await db.prepare(`SELECT identity.id FROM security_identities identity
    WHERE ${DISABLED_IDENTITY_CLEANUP_GUARD} ORDER BY identity.updated_at, identity.id LIMIT ${DISABLED_IDENTITY_CLEANUP_LIMIT}`)
    .bind(retentionCutoff).all();
  let deleted = 0;
  for (const { id } of candidates.results || []) {
    // D1 batch is one transaction. Re-check before both deletes; FK errors roll
    // back the session cleanup too. The parent cascade only removes reviewed,
    // revoked/disabled metadata. Crypto presence always blocks the whole batch.
    const result = await db.batch([
      db.prepare(`DELETE FROM security_active_sessions WHERE identity_id = ?2
        AND EXISTS (SELECT 1 FROM security_identities identity WHERE identity.id = ?2 AND ${DISABLED_IDENTITY_CLEANUP_GUARD})`)
        .bind(retentionCutoff, id),
      db.prepare(`DELETE FROM security_identities AS identity WHERE identity.id = ?2 AND ${DISABLED_IDENTITY_CLEANUP_GUARD}`)
        .bind(retentionCutoff, id),
      db.prepare(`INSERT INTO security_audit_events (event_id, occurred_at, service, event_type, outcome, auth_method, details_json)
        SELECT ?, ?, 'security', 'disabled_identity_cleanup', 'info', 'system', ? WHERE changes() = 1`)
        .bind(crypto.randomUUID(), new Date().toISOString(), JSON.stringify({ deletedCount: 1, retentionCutoff, policyVersion: 1 }))
    ]);
    deleted += Number(result[1]?.meta?.changes || 0);
  }
  return { deleted };
}
