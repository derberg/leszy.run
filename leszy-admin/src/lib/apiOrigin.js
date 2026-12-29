import { apiOrigin } from './apiRule.js'

// VITE_ADMIN_API_URL overrides the rule.
export const API_URL = import.meta.env.VITE_ADMIN_API_URL || apiOrigin(window.location.hostname)
