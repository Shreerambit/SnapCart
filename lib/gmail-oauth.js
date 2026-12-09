/**
 * Google Gmail API OAuth 2.0 Integration (Read-only)
 * - Generates OAuth consent URL (no passwords or OTPs requested)
 * - Exchanges authorization code for access & refresh tokens
 * - Encrypts tokens at rest (AES-256-GCM)
 * - Automatically refreshes expired tokens
 * - Fetches & parses incoming bank transaction confirmation emails
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseBankEmail } from './bank-email-parser.js';

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

function getEncryptionKey(dataDir) {
  const envKey = (process.env.TOKEN_ENCRYPTION_KEY || '').trim();
  if (/^[0-9a-f]{64}$/i.test(envKey)) {
    return Buffer.from(envKey, 'hex');
  }
  if (envKey) {
    return crypto.createHash('sha256').update(envKey).digest();
  }
  // Local dev fallback key persisted outside git
  const keyFile = path.join(dataDir, '.token_key');
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(keyFile)) {
    return Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyFile, generated, { mode: 0o600 });
  return Buffer.from(generated, 'hex');
}

export function encryptSecret(plainText, dataDir) {
  const key = getEncryptionKey(dataDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptSecret(payload, dataDir) {
  if (!payload || !String(payload).includes(':')) return '';
  const [ivHex, tagHex, encHex] = String(payload).split(':');
  const key = getEncryptionKey(dataDir);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const dec = Buffer.concat([decipher.update(Buffer.from(encHex, 'hex')), decipher.final()]);
  return dec.toString('utf8');
}

export function getGmailOAuthConfig() {
  const defaultBase = process.env.PUBLIC_BASE_URL
    ? process.env.PUBLIC_BASE_URL.replace(/\/$/, '')
    : process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL.replace(/^https?:\/\//, '')}`
      : 'http://localhost:4000';
  return {
    clientId: (process.env.GMAIL_CLIENT_ID || '').trim(),
    clientSecret: (process.env.GMAIL_CLIENT_SECRET || '').trim(),
    redirectUri: (process.env.GMAIL_REDIRECT_URI || `${defaultBase}/api/gmail/callback`).trim(),
    expectedEmail: (process.env.GMAIL_USER_EMAIL || 'shreeramshreeram95@gmail.com').trim().toLowerCase(),
  };
}

export function generatePkcePair() {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function createOAuthAuthUrl(stateToken, codeChallenge = '') {
  const cfg = getGmailOAuthConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error('GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be configured in environment variables');
  }
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: GMAIL_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    login_hint: cfg.expectedEmail,
    state: stateToken,
    ...(codeChallenge ? { code_challenge: codeChallenge, code_challenge_method: 'S256' } : {}),
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

export async function exchangeCodeForTokens(code, store, dataDir, codeVerifier = '') {
  const cfg = getGmailOAuthConfig();
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: 'authorization_code',
      ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Failed to exchange OAuth code');
  }

  // Fetch connected Gmail profile email
  const profRes = await fetch(`${GMAIL_API_BASE}/profile`, {
    headers: { Authorization: `Bearer ${data.access_token}` },
  });
  const prof = await profRes.json();
  if (!profRes.ok || !prof.emailAddress) {
    throw new Error('Could not verify connected Gmail profile');
  }

  const email = String(prof.emailAddress).toLowerCase().trim();
  if (cfg.expectedEmail && email !== cfg.expectedEmail) {
    throw new Error(`Connected Gmail (${email}) does not match configured GMAIL_USER_EMAIL (${cfg.expectedEmail})`);
  }

  const existing = await store.getGmailToken();
  const refreshToken = data.refresh_token || (existing?.refresh_token_enc ? decryptSecret(existing.refresh_token_enc, dataDir) : '');
  if (!refreshToken) {
    throw new Error('Google did not return a refresh_token. Revoke app access in Google Account and reconnect.');
  }

  const expiryDate = Date.now() + (Number(data.expires_in || 3600) * 1000);
  await store.saveGmailToken({
    email,
    access_token_enc: encryptSecret(data.access_token, dataDir),
    refresh_token_enc: encryptSecret(refreshToken, dataDir),
    expiry_date: expiryDate,
    status: 'connected',
    last_error: '',
  });

  return { email, expiryDate };
}

export async function getValidAccessToken(store, dataDir) {
  const tokenRow = await store.getGmailToken();
  if (!tokenRow || !tokenRow.refresh_token_enc) {
    return null;
  }

  const accessToken = decryptSecret(tokenRow.access_token_enc, dataDir);
  if (accessToken && Number(tokenRow.expiry_date) > Date.now() + 60_000) {
    return { accessToken, email: tokenRow.email };
  }

  // Refresh expired token
  const cfg = getGmailOAuthConfig();
  const refreshToken = decryptSecret(tokenRow.refresh_token_enc, dataDir);
  try {
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      const errCode = String(data.error || '').toLowerCase();
      const status = errCode === 'invalid_grant' ? 'revoked' : 'expired';
      await store.updateGmailStatus(status, data.error_description || data.error || 'Token refresh failed');
      return null;
    }

    const expiryDate = Date.now() + (Number(data.expires_in || 3600) * 1000);
    await store.saveGmailToken({
      email: tokenRow.email,
      access_token_enc: encryptSecret(data.access_token, dataDir),
      refresh_token_enc: tokenRow.refresh_token_enc,
      expiry_date: expiryDate,
      status: 'connected',
      last_error: '',
    });
    return { accessToken: data.access_token, email: tokenRow.email };
  } catch (err) {
    await store.updateGmailStatus('error', err.message || 'Network error refreshing token');
    return null;
  }
}

export async function syncBankEmailsFromGmail(store, dataDir, options = {}) {
  const auth = await getValidAccessToken(store, dataDir);
  if (!auth) {
    return { synced: 0, connected: false, reason: 'Gmail not connected or token expired' };
  }

  const config = await store.getUpiConfig();
  const trustedSenders = options.trustedSenders || config.trusted_senders;
  const maxResults = Number(options.maxResults || 25);

  const listUrl = `${GMAIL_API_BASE}/messages?${new URLSearchParams({
    q: 'newer_than:2d',
    maxResults: String(maxResults),
  })}`;
  const listRes = await fetch(listUrl, {
    headers: { Authorization: `Bearer ${auth.accessToken}` },
  });
  const listData = await listRes.json();
  if (!listRes.ok) {
    const msg = listData.error?.message || 'Failed to list Gmail messages';
    await store.updateGmailStatus(listRes.status === 401 ? 'expired' : 'error', msg);
    return { synced: 0, connected: false, reason: msg };
  }

  const messages = listData.messages || [];
  let newlyStored = 0;

  for (const item of messages) {
    if (!item?.id) continue;
    const alreadyProcessed = await store.hasBankEmail(item.id);
    if (alreadyProcessed) continue;

    const msgRes = await fetch(`${GMAIL_API_BASE}/messages/${encodeURIComponent(item.id)}?format=full`, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    if (!msgRes.ok) continue;
    const fullMsg = await msgRes.json();

    const parsedRes = parseBankEmail(fullMsg, { trustedSenders });
    if (parsedRes.valid) {
      await store.saveBankEmail(parsedRes.parsed);
      newlyStored += 1;
    }
  }

  await store.markGmailSynced();
  return { synced: newlyStored, checked: messages.length, connected: true, email: auth.email };
}

export async function disconnectGmail(store, dataDir) {
  const tokenRow = await store.getGmailToken();
  if (tokenRow) {
    const tokenToRevoke = decryptSecret(tokenRow.refresh_token_enc, dataDir) || decryptSecret(tokenRow.access_token_enc, dataDir);
    if (tokenToRevoke) {
      try {
        await fetch('https://oauth2.googleapis.com/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: tokenToRevoke }),
        });
      } catch (_) {}
    }
  }
  await store.clearGmailToken();
  return { disconnected: true };
}
