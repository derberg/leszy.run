/**
 * Registers a list of route plugins under /api.
 * @param {import('fastify').FastifyInstance} fastify
 * @param {Array<Function>} routes
 * @param {unknown} [db] decorated as `db` on the /api scope when given
 */
export async function registerApi(fastify, routes, db) {
  await fastify.register(async (api) => {
    if (db !== undefined) api.decorate('db', db)
    for (const route of routes) await api.register(route)
  }, { prefix: '/api' })
}
