import { supabase } from './supabaseClient.js'

/**
 * Log an admin action to the admin_actions table in Supabase.
 *
 * admin_user_id is always NULL: its foreign key points at auth.users(id), and
 * this app creates no auth.users rows, so any id there fails with 23503. The
 * admin API has no per-user session, so there is no profile id to record.
 *
 * Errors are logged but never thrown — audit failure must not break the main operation.
 */
export async function logAdminAction({ action, targetTable, targetId, payload, req } = {}) {
  if (!supabase) return // Supabase not configured — skip
  const ip = req
    ? ((req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || null)
    : null
  const ua = req ? (req.headers['user-agent'] || null) : null
  const { error } = await supabase.from('admin_actions').insert({
    admin_user_id: null,
    action,
    target_table: targetTable || null,
    target_id: targetId ? String(targetId) : null,
    payload: payload || null,
    ip_inet: ip || null,
    user_agent: ua,
  })
  if (error) console.error('[adminAudit] insert failed:', error.message)
}
