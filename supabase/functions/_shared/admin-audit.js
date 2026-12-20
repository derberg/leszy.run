import { clientIp } from './clientIp.js'

// admin_user_id stays NULL: its foreign key points at auth.users(id), and this app creates no
// auth.users rows (a session's userId is a profiles id), so a profile id there fails with 23503.
// The admin's profile id goes in the payload as admin_profile_id.
export async function logAdminAction(supabaseAdmin, { profileId, action, targetTable, targetId, payload, req }) {
  const ip = req?.headers?.get ? await clientIp(req) : null
  const ua = req?.headers?.get?.('user-agent') || null
  const { error } = await supabaseAdmin.from('admin_actions').insert({
    admin_user_id: null,
    action,
    target_table: targetTable || null,
    target_id: targetId || null,
    payload: profileId ? { ...(payload || {}), admin_profile_id: profileId } : (payload || null),
    ip_inet: ip || null,
    user_agent: ua,
  })
  if (error) console.error('admin-audit insert failed:', error)
}
