import publicConfig from '../../../public/vite.config.js'
import { withRetiredWorkerRetry } from '../helpers/retiredWorkerRetry.js'

// The site's own dev config, with one addition for the Playwright suite: an /edge request that met a
// retiring local worker is sent again (../helpers/retiredWorkerRetry.js).
export default (env) => {
  const config = publicConfig(env)
  const { proxy } = config.server
  proxy['/edge'] = withRetiredWorkerRetry(proxy['/edge'])
  return config
}
