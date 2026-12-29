import { supabase } from '../lib/supabaseClient.js'
import { buildAdminStats } from '../lib/adminStats.js'
import { buildClubDetails } from '../lib/clubDetails.js'
import { fetchEmailQuota } from '../lib/emailQuota.js'

// PostgREST caps a response at 1000 rows, so every table is read in pages.
async function fetchAll(table, columns) {
  const rows = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select(columns).range(from, from + 999)
    if (error) throw new Error(`${table}: ${error.message}`)
    rows.push(...data)
    if (data.length < 1000) return rows
  }
}

export async function adminStatsRoutes(fastify) {
  // Growth figures per Warsaw month (sign-ups, clubs, stars, registrations,
  // payments) plus current totals, for the admin "Statystyki" page.
  fastify.get('/admin/stats', async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: 'Supabase not configured' })
    const months = Math.min(Math.max(Number(request.query.months) || 12, 1), 36)
    try {
      const [profiles, clubs, clubMembers, favorites, registrationEvents, registrations, orders, refunds] = await Promise.all([
        fetchAll('profiles', 'created_at, username, deleted_at'),
        fetchAll('clubs', 'created_at'),
        fetchAll('club_members', 'joined_at, status, role'),
        fetchAll('event_favorites', 'created_at'),
        fetchAll('registration_settings', 'published_at, state'),
        fetchAll('registrations', 'created_at, status'),
        fetchAll('orders', 'id, paid_at, total'),
        fetchAll('refunds', 'order_id, amount, dpay_status, responded_at, created_at'),
      ])
      const stats = buildAdminStats(
        { profiles, clubs, clubMembers, favorites, registrationEvents, registrations, orders, refunds },
        { months },
      )
      return { data: stats }
    } catch (err) {
      return reply.code(500).send({ error: err.message })
    }
  })

  // Every club with its founder and members: the list behind the "Kluby" tile.
  fastify.get('/admin/stats/clubs', async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: 'Supabase not configured' })
    try {
      const [clubs, members, log] = await Promise.all([
        fetchAll('clubs', 'id, name, created_at'),
        fetchAll('club_members', 'club_id, user_id, role, status, joined_at, profile:profiles!club_members_user_id_fkey(username, display_name, email, deleted_at)'),
        fetchAll('club_membership_log', 'club_id, event, role, occurred_at, profile:profiles!club_membership_log_user_id_fkey(username, display_name, email, deleted_at)'),
      ])
      return { data: buildClubDetails({ clubs, members, log }) }
    } catch (err) {
      return reply.code(500).send({ error: err.message })
    }
  })

  // E-mails sent in the current SendGrid cycle and how many are left. Its own
  // endpoint, so SendGrid being down never blanks the growth figures.
  fastify.get('/admin/stats/email', async (request, reply) => {
    try {
      const quota = await fetchEmailQuota()
      if (!quota) return reply.code(503).send({ error: 'SENDGRID_API_KEY nie jest ustawiony' })
      return { data: quota }
    } catch (err) {
      return reply.code(502).send({ error: err.message })
    }
  })
}
