// The leszy-admin backend (backend/src/adminServer.js) listens on 127.0.0.1:3004.
// This app is never served to another machine, so the address is fixed;
// VITE_ADMIN_API_URL overrides it.
export const API_URL = import.meta.env.VITE_ADMIN_API_URL || 'http://127.0.0.1:3004'
