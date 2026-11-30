import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Built into dist/ and served by the API at /dashboard (same origin, so no CORS). `npm run dashboard` proxies to a local API.
export default defineConfig({
  base: '/dashboard/',
  plugins: [react()],
  // The API checks Origin on writes and sign-in, so the proxy presents the API's own origin.
  server: { proxy: Object.fromEntries(['/admin', '/api', '/v1'].map((p) => [p, { target: 'http://localhost:8787', headers: { origin: 'http://localhost:8787' } }])) },
});
