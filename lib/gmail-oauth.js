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
  if (process.env.VERCEL || process.env.NODE_ENV === 'production' || !['local','test'].includes(process.env.PAYMENT_STORAGE)) {
    throw new Error('Configure a stable TOKEN_ENCRYPTION_KEY');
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
  try {
    return Buffer.concat([decipher.update(Buffer.from(encHex, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Stored Gmail token cannot be decrypted. Check TOKEN_ENCRYPTION_KEY.');
  }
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
    expectedEmail: (process.env.GMAIL_USER_EMAIL || '').trim().toLowerCase(),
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

async function exchangeLocked(code, store, dataDir, codeVerifier = '') {
  const cfg = getGmailOAuthConfig();
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST', signal: AbortSignal.timeout(8000),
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
    signal: AbortSignal.timeout(8000), headers: { Authorization: 'Bearer ' + data.access_token },
  });
  const prof = await profRes.json();
  if (!profRes.ok || !prof.emailAddress) {
    throw new Error('Could not verify connected Gmail profile');
  }

  const email = String(prof.emailAddress).toLowerCase().trim();
  if (!cfg.expectedEmail || email !== cfg.expectedEmail) {
    throw new Error(`Connected Gmail (${email}) does not match configured GMAIL_USER_EMAIL (${cfg.expectedEmail})`);
  }

  const existing = await store.getGmailToken();
  const refreshToken = data.refresh_token || (existing?.email === email && existing?.refresh_token_enc ? decryptSecret(existing.refresh_token_enc, dataDir) : '');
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

async function readAccessToken(store, dataDir, force = false) {
  const tokenRow = await store.getGmailToken();
  if (tokenRow?.status === 'revoked' || !tokenRow || !tokenRow.refresh_token_enc) {
    return null;
  }

  const accessToken = decryptSecret(tokenRow.access_token_enc, dataDir);
  if (!force && accessToken && Number(tokenRow.expiry_date) > Date.now() + 60_000) {
    return { accessToken, email: tokenRow.email };
  }

  // Refresh expired token
  const cfg = getGmailOAuthConfig();
  const refreshToken = decryptSecret(tokenRow.refresh_token_enc, dataDir);
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST', signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret,
      refresh_token: refreshToken, grant_type: 'refresh_token' }),
  });
  const data = await res.json();
  if (data.error === 'invalid_grant') {
    await store.patchToken({ status: 'revoked', last_error: 'Authorization revoked. Reconnect Gmail.' });
    return null;
  }
  if (!res.ok || !data.access_token) throw new Error('Google token refresh HTTP ' + res.status);
  await store.patchToken({
    access_token_enc: encryptSecret(data.access_token, dataDir),
    refresh_token_enc: data.refresh_token ? encryptSecret(data.refresh_token, dataDir) : tokenRow.refresh_token_enc,
    expiry_date: Date.now() + Number(data.expires_in || 3600) * 1000, status: 'connected',
  });
  return { accessToken: data.access_token, email: tokenRow.email };
}

export function getValidAccessToken(store, dataDir) {
  return store.withGmailLease(() => readAccessToken(store, dataDir));
}

export function bankRescanWindow(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Invalid rescan date');
  const utc = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0,10) !== day) throw new Error('Invalid rescan date');
  const start = Date.parse(day + 'T00:00:00+05:30') / 1000;
  return { since:start - 1, until:start + 86400 };
}

export async function syncBankEmailsFromGmail(store, dataDir, options = {}) {
  if (options.poll && store.usesSupabase) {
    const rows = await store._sbFetch('upi_gmail_tokens?id=eq.primary&select=status,next_sync_at,sync_failures&limit=1');
    const checkpoint = rows[0];
    if (checkpoint?.status === 'connected' && Date.parse(checkpoint.next_sync_at) > Date.now()) {
      return {connected:true,deferred:true,temporary:Boolean(checkpoint.sync_failures)};
    }
  }
  const dateWindow = options.rescanDate ? bankRescanWindow(options.rescanDate) : null;
  return store.withGmailLease(async () => {
    const row = await store.getGmailToken();
    if (!row?.refresh_token_enc || row.status === 'revoked') return { connected: false, reason: 'Gmail authorization required' };
    const config = await store.getUpiConfig();
    const job = dateWindow ? null : config.recent_bank_scan;
    if (options.recentOnly && !job) return {connected:true,complete:true,more:false,synced:0};
    const window = dateWindow || (job ? {since:job.until - 2*86400 - 1, until:job.until} : null);
    if ((!window || row.sync_failures > 0) && Date.parse(row.next_sync_at) > Date.now()) {
      return { connected: true, deferred: true, reason: row.last_error || 'Next sync already scheduled', temporary: Boolean(row.last_error) };
    }
    const started = Date.now();
    await store.patchToken({ last_attempt_at: new Date(started).toISOString() });
    const diagnostics = {mode:job ? 'recent' : window ? 'rescan' : 'incremental',found:0,rejected:0,parsed:0,skipped:0,stored:0,reasons:{}};
    if (options.reprocess) Object.assign(diagnostics,{mode:options.reprocess,reprocessed:0,updated:0,would_update:0,fields:{}});
    const skip = reason => {
      diagnostics.skipped++;
      diagnostics.reasons[reason] = (diagnostics.reasons[reason] || 0) + 1;
    };
    try {
      let auth = await readAccessToken(store, dataDir);
      if (!auth) return { connected: false, reason: 'Reconnect Gmail' };
      const get = async url => {
        const request = () => fetch(url, { signal: AbortSignal.timeout(5000), headers: { Authorization: 'Bearer ' + auth.accessToken } });
        let response = await request();
        if (response.status === 401) {
          auth = await readAccessToken(store, dataDir, true);
          if (!auth) throw new Error('Authorization revoked');
          response = await request();
        }
        if (!response.ok) {
          const error = new Error('Gmail HTTP ' + response.status);
          const retry = response.headers.get('retry-after');
          error.delay = Number.isFinite(Number(retry)) ? Number(retry)*1000 : Date.parse(retry)-Date.now();
          throw error;
        }
        return response.json();
      };
      const senders = config.trusted_senders;
      if (!senders?.length) throw new Error('Configure trusted bank senders');
      // Pub/Sub history IDs are hints. Only checkpoint a Gmail-sourced ID after
      // the corresponding sender-filtered search finishes its final page.
      let historyCursor = row.scan_history_cursor || null;
      // During checkout use a direct sender search. History can advance before
      // a newly delivered message becomes searchable. Keep the push cursor intact.
      if (!options.poll && !window && !row.page_token && process.env.GMAIL_WATCH_TOPIC) {
        if (row.history_cursor && started-Date.parse(row.last_sync_at) < 60000) {
          let history;
          try {
            const params = new URLSearchParams({startHistoryId:row.history_cursor,historyTypes:'messageAdded',maxResults:'1',fields:'history(id),nextPageToken'});
            history = await get(GMAIL_API_BASE+'/history?'+params);
          } catch (error) {
            if (error.message !== 'Gmail HTTP 404' && error.message !== 'Gmail HTTP 400') throw error;
          }
          if (history && !history.history?.length && !history.nextPageToken) {
            await store.patchToken({next_sync_at:new Date(Date.now()+5000).toISOString(),last_error:'',sync_failures:0});
            return {connected:true,synced:0,more:false,diagnostics:{...diagnostics,mode:'history'}};
          }
        }
        const profile = await get(GMAIL_API_BASE+'/profile?fields=historyId');
        historyCursor = /^\d+$/.test(profile.historyId || '') ? String(profile.historyId) : null;
      }
      const until = window?.until ?? (Number(row.scan_until) || Math.ceil(started / 1000));
      const since = window?.since ?? (Math.floor(Date.parse(row.last_sync_at) / 1000 || until - 2*86400) - 60);
      const q = 'after:' + since + ' before:' + until + ' {' + senders.map(s => 'from:' + s).join(' ') + '}';
      const params = new URLSearchParams({ q, maxResults: '5' });
      const token = job ? job.page : dateWindow ? options.pageToken : row.page_token;
      if (token) params.set('pageToken', token);
      const page = await get(GMAIL_API_BASE + '/messages?' + params);
      diagnostics.found = page.messages?.length || 0;
      for (const item of page.messages || []) {
        const stored = await store.hasBankEmail(item.id);
        if (!options.reprocess && stored) { skip('Already stored message'); continue; }
        if (options.reprocess && !stored) { skip('Message has no stored record'); continue; }
        const message = await get(GMAIL_API_BASE + '/messages/' + encodeURIComponent(item.id) + '?format=full');
        const parseStarted = performance.now();
        const result = parseBankEmail(message, { trustedSenders: senders });
        console.info('[Bank parser]',{parseMs:Math.round(performance.now()-parseStarted),valid:result.valid});
        if (!result.valid) {
          if (options.reprocess !== 'preview') await store.recordEmailRejection(item.id,result.reason);
          diagnostics.rejected++;
          skip(result.reason);
          continue;
        }
        diagnostics.parsed++;
        if (options.reprocess) {
          const outcome = await store.reprocessBankEmail(result.parsed,options.reprocess === 'apply');
          diagnostics.reprocessed++;
          if (['updated','would_update'].includes(outcome.status)) {
            diagnostics[outcome.status]++;
            for (const field of outcome.fields) diagnostics.fields[field] = (diagnostics.fields[field] || 0) + 1;
          } else skip(outcome.status);
          continue;
        }
        if (await store.saveBankEmail(result.parsed)) diagnostics.stored++;
        else skip('Duplicate message or UTR');
      }
      const progress = window ? {} : {
        ...(historyCursor ? (page.nextPageToken ? {scan_history_cursor:historyCursor} :
          {history_cursor:historyCursor,scan_history_cursor:null}) : {}),
        page_token: page.nextPageToken || '', scan_until: page.nextPageToken ? until : null,
        ...(!page.nextPageToken ? {last_sync_at: new Date(until*1000).toISOString()} : {}),
      };
      await store.patchToken({ status:'connected', last_scan:diagnostics, last_error:'', sync_failures:0,
        next_sync_at: new Date(page.nextPageToken ? Date.now()+1000 :
          options.poll ? Math.max(started+5000,Date.now()+1000) : Date.now()+15000).toISOString(),
        detected_count:Number(row.detected_count || 0) + diagnostics.stored, ...progress });
      if (job) await store.advanceRecentScan(job,page.nextPageToken);
      console.info('[Gmail bank sync]', {...diagnostics,syncMs:Date.now()-started});
      return { connected:true, synced:diagnostics.stored, more:Boolean(page.nextPageToken), diagnostics,
        ...(dateWindow ? {nextPageToken:page.nextPageToken || null} : {}) };
    } catch (error) {
      const failures = Number(row.sync_failures || 0) + 1;
      const delay = Math.max(Math.min(300000, 5000 * 2**Math.min(failures,6)), Math.min(error.delay || 0, 86400000));
      if (job?.page && error.message === 'Gmail HTTP 400') await store.advanceRecentScan(job,'');
      if (!window && row.page_token && error.message === 'Gmail HTTP 400') await store.patchToken({ page_token:'' });
      if ((await store.getGmailToken())?.status === 'revoked') return {connected:false,reason:'Authorization revoked. Reconnect Gmail.'};
      const safeError = /^(Gmail|Google token refresh) HTTP [0-9]{3}$/.test(error.message) || error.message === 'Stored Gmail token cannot be decrypted. Check TOKEN_ENCRYPTION_KEY.';
      const reason = safeError ? error.message :
        ['AbortError','TimeoutError'].includes(error.name) ? 'Gmail sync request timed out' :
        error instanceof TypeError ? 'Network request failed during Gmail sync' :
        error.message === 'Payment database request failed' ? 'Payment database request failed during Gmail sync' :
        error.message === 'Configure trusted bank senders' ? error.message : 'Gmail verification temporarily unavailable';
      console.warn('[Gmail bank sync]', {...diagnostics,error:reason});
      await store.patchToken({ sync_failures: failures, last_error: reason, next_sync_at: new Date(Date.now()+delay).toISOString() });
      return { connected: (await store.getGmailToken())?.status !== 'revoked', temporary: true, reason };
    }
  }, { deferred: true, reason: 'Sync in progress' });
}

async function disconnectLocked(store, dataDir) {
  const tokenRow = await store.getGmailToken();
  if (tokenRow) {
    const tokenToRevoke = decryptSecret(tokenRow.refresh_token_enc, dataDir) || decryptSecret(tokenRow.access_token_enc, dataDir);
    if (tokenToRevoke) {
      const revoked = await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tokenToRevoke }),
      });
      if (!revoked.ok) {
        const result = await revoked.json().catch(() => ({}));
        if (result.error !== 'invalid_token') throw new Error('Google revocation unavailable. Retry disconnect.');
      }
    }
  }
  await store.clearGmailToken();
  return { disconnected: true };
}

export function exchangeCodeForTokens(code, store, dir, verifier) {
  return store.withGmailLease(() => exchangeLocked(code, store, dir, verifier));
}
export function disconnectGmail(store, dir) {
  return store.withGmailLease(() => disconnectLocked(store, dir));
}
