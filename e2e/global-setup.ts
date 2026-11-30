// Signs the e2e owner in once (sign-up on a fresh server, sign-in when a local server is reused), claims the seeded agents
// with ADMIN_TOKEN, and saves the session cookie for the dashboard tests.
import { request } from '@playwright/test';

export const API = 'http://localhost:8787';
export const OWNER = { name: 'E2E Owner', email: 'owner@e2e.test', password: 'e2e correct horse battery' };
export const ADMIN_TOKEN = 'e2e-admin-token-0123456789abcdef0123';
export const OWNER_STATE = 'e2e/.auth/owner.json';

export default async function globalSetup() {
  // Own address for the login rate limit (3 per 10 s per IP; the e2e server trusts X-Real-IP).
  const api = await request.newContext({ baseURL: API, extraHTTPHeaders: { origin: API, 'x-real-ip': '10.0.0.1' } });
  let res = await api.post('/api/auth/sign-up/email', { data: OWNER });
  if (!res.ok()) res = await api.post('/api/auth/sign-in/email', { data: OWNER });
  if (!res.ok()) throw new Error(`e2e owner sign-in failed: ${res.status()} ${await res.text()}`);
  const claim = await api.post('/admin/v1/claim', { data: { admin_token: ADMIN_TOKEN } });
  if (!claim.ok()) throw new Error(`claiming the seeded agents failed: ${claim.status()}`);
  await api.storageState({ path: OWNER_STATE });
  await api.dispose();
}
