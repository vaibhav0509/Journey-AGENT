import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Built into dist/ and served by the API at /dashboard (same origin, so no CORS). `npm run dashboard` proxies to a local API.
export default defineConfig({
  base: '/dashboard/',
  plugins: [react()],
  server: { proxy: { '/admin': 'http://localhost:8787', '/v1': 'http://localhost:8787' } },
});
