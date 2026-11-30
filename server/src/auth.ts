// Dashboard login (plan 5.1, decision #9): Better Auth, self-hosted, users and sessions in our own database.
// Email + password and Google. Each new user gets a workspace (plan 6); the dashboard API reads it from the session.
import type pg from 'pg';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import type { Store } from './store.ts';

export interface AuthOptions {
  store: Store;
  /** Postgres pool for the auth tables (migration 005); memory when omitted (tests, local dev without a database). */
  pool?: pg.Pool;
  /** At least 32 characters; signs session cookies. */
  secret: string;
  /** Public address of this server, e.g. https://api.example.com. Google redirects back to it. */
  baseURL: string;
  google?: { clientId: string; clientSecret: string };
}

export function createAuth({ store, pool, secret, baseURL, google }: AuthOptions) {
  return betterAuth({
    baseURL,
    secret,
    database: pool ?? memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    // shortcut: no email is ever sent, so addresses are not verified and there is no "forgot password"; add a non-Brevo email provider for both
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    socialProviders: google ? { google: { clientId: google.clientId, clientSecret: google.clientSecret, prompt: 'select_account' } } : {},
    // Off by default outside production; we always want it. shortcut: in memory, per instance (one replica today).
    rateLimit: { enabled: true },
    // server.ts overwrites x-real-ip with the address it trusts, so clients can't pick their own rate-limit bucket.
    advanced: { ipAddress: { ipAddressHeaders: ['x-real-ip'] } },
    telemetry: { enabled: false },
    // Account linking keeps its default: Google joins an existing password account only if that email was verified,
    // which never happens here, so nobody can pre-register someone else's address and later share their Google login.
    databaseHooks: {
      user: { create: { after: async (user) => void (await store.createWorkspace(user.id, `${user.name || user.email}'s workspace`)) } },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
