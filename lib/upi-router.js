/**
 * Shared API Router for SnapCart UPI & Gmail Verification
 * Works in both Node http.Server (server.js) and Vercel Serverless (api/index.js).
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { UpiStore } from './upi-store.js';
import { UpiVerifier, PAYMENT_MESSAGES } from './upi-verifier.js';
import {
  createOAuthAuthUrl,
  disconnectGmail,
  exchangeCodeForTokens,
  generatePkcePair,
  syncBankEmailsFromGmail,
} from './gmail-oauth.js';

function getOAuthStateSecret() {
  return (
    process.env.TOKEN_ENCRYPTION_KEY ||
    process.env.GMAIL_CLIENT_SECRET ||
    process.env.ADMIN_API_SECRET ||
    'snapcart-local-oauth-state-secret'
  ).trim();
}

function signOAuthState(adminEmail, codeVerifier = '') {
  const payload = Buffer.from(
    JSON.stringify({ exp: Date.now() + 10 * 60 * 1000, nonce: crypto.randomBytes(12).toString('hex'), adminEmail, codeVerifier })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getOAuthStateSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyOAuthState(state) {
  if (!state || !state.includes('.')) return null;
  const [payload, sig] = state.split('.');
  const expected = crypto.createHmac('sha256', getOAuthStateSecret()).update(payload).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > Number(parsed.exp)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function createUpiContext(options = {}) {
  const dataDir = options.dataDir || path.join(process.cwd(), '.data');
  const store = options.store || new UpiStore({ dataDir });
  const verifier = options.verifier || new UpiVerifier({ store, dataDir });
  return { dataDir, store, verifier };
}

export function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export async function readJsonBody(req, maxBytes = 65536) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

async function isAuthorizedAdmin(req) {
  const adminSecret = (process.env.ADMIN_API_SECRET || '').trim();
  const headerSecret = String(req.headers['x-admin-secret'] || '').trim();
  const authHeader = String(req.headers['authorization'] || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (adminSecret && (headerSecret === adminSecret || bearer === adminSecret)) {
    return { ok: true, email: 'admin' };
  }

  // Verify Supabase Auth JWT if provided
  const sbUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const sbAnon = (process.env.SUPABASE_ANON_KEY || '').trim();
  if (bearer && sbUrl && sbAnon) {
    try {
      const r = await fetch(`${sbUrl}/auth/v1/user`, {
        headers: { apikey: sbAnon, Authorization: `Bearer ${bearer}` },
      });
      if (r.ok) {
        const user = await r.json();
        const allowedAdmin = (process.env.ADMIN_EMAIL || 'admin@snapcart.in').toLowerCase();
        if (user?.email && user.email.toLowerCase() === allowedAdmin) {
          return { ok: true, email: user.email };
        }
      }
    } catch (_) {}
  }

  // Localhost fallback when no ADMIN_API_SECRET is configured
  const host = String(req.headers.host || '');
  if (!adminSecret && (host.startsWith('localhost') || host.startsWith('127.0.0.1'))) {
    const adminHeader = String(req.headers['x-admin-email'] || '').trim();
    if (adminHeader) return { ok: true, email: adminHeader };
  }

  return { ok: false };
}

export async function handleUpiApiRequest(req, res, pathname, urlObj, ctx) {
  const { store, verifier, dataDir } = ctx;
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();

  // Public UPI config (never exposes secrets!)
  if (req.method === 'GET' && pathname === '/api/upi/config') {
    const cfg = await store.getUpiConfig();
    sendJson(res, 200, {
      upiId: cfg.merchant_upi_id || '6364541826-2@ibl',
      payeeName: cfg.merchant_payee_name || 'SnapCart',
    });
    return true;
  }

  // Create server-side UPI payment intent (integer paise)
  if (req.method === 'POST' && pathname === '/api/upi/create-payment') {
    try {
      const body = await readJsonBody(req);
      const orderId = String(body.orderId || '').trim();
      const amount = Number(body.amount);
      if (!orderId || !Number.isFinite(amount) || amount <= 0) {
        sendJson(res, 400, { error: 'Valid orderId and positive amount are required.' });
        return true;
      }

      // If Supabase service role is configured, verify order amount against DB!
      let verifiedAmount = amount;
      if (store.usesSupabase) {
        try {
          const rows = await store._sbFetch(`orders?order_id=eq.${encodeURIComponent(orderId)}&select=total,payment_method&limit=1`);
          if (rows?.[0]?.total) {
            verifiedAmount = Number(rows[0].total);
          }
        } catch (_) {}
      }

      const intent = await verifier.createIntent({
        orderId,
        amountRupees: verifiedAmount,
        customerPhone: String(body.phone || ''),
      });
      const cfg = await store.getUpiConfig();

      sendJson(res, 200, {
        orderId: intent.order_id,
        paymentToken: intent.payment_token,
        expectedAmountPaise: intent.expected_amount_paise,
        upiId: intent.merchant_upi_id || cfg.merchant_upi_id,
        payeeName: cfg.merchant_payee_name || 'SnapCart',
        expiresAt: intent.expires_at,
        status: intent.payment_status,
      });
    } catch (err) {
      sendJson(res, 400, { error: err.message || 'Could not create UPI payment' });
    }
    return true;
  }

  // Submit UTR for backend verification
  if (req.method === 'POST' && pathname === '/api/upi/verify') {
    try {
      const body = await readJsonBody(req);
      const result = await verifier.verifySubmission({
        orderId: body.orderId,
        paymentToken: body.paymentToken,
        utr: body.utr,
        ip,
      });
      sendJson(res, result.code === 'INVALID_TOKEN' ? 403 : 200, result);
    } catch (err) {
      sendJson(res, 400, { ok: false, status: 'failed', message: err.message || PAYMENT_MESSAGES.invalid_reference });
    }
    return true;
  }

  // Poll payment verification status
  if (req.method === 'GET' && pathname === '/api/upi/payment-status') {
    const orderId = String(urlObj.searchParams.get('orderId') || '').trim();
    const token = String(urlObj.searchParams.get('token') || '').trim();
    const payment = await store.getPayment(orderId);
    if (!payment || !token || payment.payment_token !== token) {
      sendJson(res, 404, { error: 'Payment not found' });
      return true;
    }

    // Auto-check Gmail even when customer has not entered a UTR
    if (['pending', 'checking', 'awaiting_confirmation'].includes(payment.payment_status)) {
      const recheck = await verifier.checkAutoPayment({
        orderId,
        paymentToken: token,
        ip,
      });
      sendJson(res, 200, {
        orderId,
        status: recheck.status,
        ok: recheck.ok,
        gmailConnected: recheck.gmailConnected,
        message: recheck.message,
        utr: recheck.utr || payment.utr || '',
        expiresAt: payment.expires_at,
      });
      return true;
    }

    sendJson(res, 200, {
      orderId,
      status: payment.payment_status,
      ok: payment.payment_status === 'verified' || payment.payment_status === 'manual_verified',
      message: PAYMENT_MESSAGES[payment.payment_status] || PAYMENT_MESSAGES.awaiting_confirmation,
      utr: payment.utr,
      expiresAt: payment.expires_at,
    });
    return true;
  }

  // --- GMAIL OAUTH & SYNC (Admin Protected) ---
  if (req.method === 'GET' && pathname === '/api/gmail/auth-url') {
    const admin = await isAuthorizedAdmin(req);
    if (!admin.ok) {
      sendJson(res, 401, { error: 'Admin authorization required' });
      return true;
    }
    try {
      const { codeVerifier, codeChallenge } = generatePkcePair();
      const state = signOAuthState(admin.email, codeVerifier);
      const authUrl = createOAuthAuthUrl(state, codeChallenge);
      sendJson(res, 200, { authUrl });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/gmail/callback') {
    const code = String(urlObj.searchParams.get('code') || '').trim();
    const state = String(urlObj.searchParams.get('state') || '').trim();
    const oauthErr = String(urlObj.searchParams.get('error') || '').trim();

    if (oauthErr) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<h3>Gmail Authorization Cancelled</h3><p>${oauthErr}</p><p><a href="/admin.html">Back to Admin</a></p>`);
      return true;
    }

    const parsedState = state ? verifyOAuthState(state) : null;
    if (!code || !parsedState) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h3>Invalid or expired OAuth state.</h3><p><a href="/admin.html">Back to Admin</a></p>');
      return true;
    }

    try {
      const info = await exchangeCodeForTokens(code, store, dataDir, parsedState.codeVerifier || '');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<h3>Gmail Connected: ${info.email}</h3><p>Read-only bank email sync is now active.</p><p><a href="/admin.html">Return to SnapCart Admin</a></p>`);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<h3>Gmail Connection Failed</h3><p>${err.message}</p><p><a href="/admin.html">Back to Admin</a></p>`);
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/gmail/disconnect') {
    const admin = await isAuthorizedAdmin(req);
    if (!admin.ok) {
      sendJson(res, 401, { error: 'Admin authorization required' });
      return true;
    }
    const result = await disconnectGmail(store, dataDir);
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/gmail/webhook') {
    const expectedToken = (process.env.GMAIL_PUBSUB_TOKEN || '').trim();
    const gotToken = String(urlObj.searchParams.get('token') || req.headers['x-pubsub-token'] || '').trim();
    if (expectedToken && gotToken !== expectedToken) {
      sendJson(res, 401, { error: 'Invalid Pub/Sub token' });
      return true;
    }
    try {
      await readJsonBody(req);
      const result = await syncBankEmailsFromGmail(store, dataDir);
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/gmail/status') {
    const admin = await isAuthorizedAdmin(req);
    if (!admin.ok) {
      sendJson(res, 401, { error: 'Admin authorization required' });
      return true;
    }
    const token = await store.getGmailToken();
    sendJson(res, 200, {
      connected: Boolean(token && token.status === 'connected'),
      status: token?.status || 'disconnected',
      email: token?.email || (process.env.GMAIL_USER_EMAIL || 'shreeramshreeram95@gmail.com'),
      lastSyncAt: token?.last_sync_at || null,
      lastError: token?.last_error || '',
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/gmail/sync') {
    const admin = await isAuthorizedAdmin(req);
    if (!admin.ok) {
      sendJson(res, 401, { error: 'Admin authorization required' });
      return true;
    }
    const result = await syncBankEmailsFromGmail(store, dataDir);
    sendJson(res, 200, result);
    return true;
  }

  // --- ADMIN UPI MANAGEMENT ---
  if (req.method === 'GET' && pathname === '/api/admin/upi/overview') {
    const admin = await isAuthorizedAdmin(req);
    if (!admin.ok) {
      sendJson(res, 401, { error: 'Admin authorization required' });
      return true;
    }
    const data = await store.listAdminData();
    sendJson(res, 200, {
      payments: data.payments,
      attempts: data.attempts,
      config: data.config,
      gmail: {
        connected: Boolean(data.gmailToken && data.gmailToken.status === 'connected'),
        status: data.gmailToken?.status || 'disconnected',
        email: data.gmailToken?.email || (process.env.GMAIL_USER_EMAIL || 'shreeramshreeram95@gmail.com'),
        lastSyncAt: data.gmailToken?.last_sync_at || null,
        lastError: data.gmailToken?.last_error || '',
      },
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/admin/upi/config') {
    const admin = await isAuthorizedAdmin(req);
    if (!admin.ok) {
      sendJson(res, 401, { error: 'Admin authorization required' });
      return true;
    }
    const body = await readJsonBody(req);
    const updated = await store.saveUpiConfig({
      merchant_upi_id: body.merchant_upi_id,
      merchant_payee_name: body.merchant_payee_name,
      trusted_senders: body.trusted_senders,
    });
    sendJson(res, 200, { ok: true, config: updated });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/admin/upi/retry') {
    const admin = await isAuthorizedAdmin(req);
    if (!admin.ok) {
      sendJson(res, 401, { error: 'Admin authorization required' });
      return true;
    }
    const body = await readJsonBody(req);
    const payment = await store.getPayment(String(body.orderId || ''));
    if (!payment || !payment.utr) {
      sendJson(res, 400, { error: 'No UTR submitted for this order yet' });
      return true;
    }
    const resVerify = await verifier.verifySubmission({
      orderId: payment.order_id,
      paymentToken: payment.payment_token,
      utr: payment.utr,
      ip,
      scheduleRetry: false,
    });
    sendJson(res, 200, resVerify);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/admin/upi/manual-approve') {
    const admin = await isAuthorizedAdmin(req);
    if (!admin.ok) {
      sendJson(res, 401, { error: 'Admin authorization required' });
      return true;
    }
    try {
      const body = await readJsonBody(req);
      const resApprove = await verifier.adminManualApprove({
        orderId: body.orderId,
        utr: body.utr,
        bankTxRef: body.bankTxRef,
        receivedRupees: body.receivedRupees,
        confirmedBankCredit: Boolean(body.confirmedBankCredit),
        note: body.note,
        adminEmail: admin.email,
      });
      sendJson(res, resApprove.ok ? 200 : 400, resApprove);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return true;
  }

  return false;
}
