import {authorizedPush,renewBankWatch} from './gmail-push.js';
import { prepareCheckout } from './upi-checkout.js';
/**
 * Shared API Router for SnapCart UPI & Gmail Verification
 * Works in both Node http.Server (server.js) and Vercel Serverless (api/index.js).
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { UpiStore } from './upi-store.js';
import { UpiVerifier, PAYMENT_MESSAGES } from './upi-verifier.js';
import {
  bankRescanWindow,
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
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
    const required = ['TOKEN_ENCRYPTION_KEY','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_ANON_KEY','GMAIL_USER_EMAIL','GMAIL_CLIENT_ID','GMAIL_CLIENT_SECRET','ADMIN_EMAIL'];
    if (required.some(name => !process.env[name]?.trim())) throw new Error('Missing required payment environment configuration');
    if (!process.env.SUPABASE_URL.startsWith('https://')) throw new Error('Secure Supabase URL required');
  }
  const dataDir = options.dataDir || path.join(process.cwd(), '.data');
  const store = options.store || new UpiStore({ dataDir });
  const createProvider = options.createPaymentProvider || (settings => new UpiVerifier(settings));
  const verifier = options.verifier || createProvider({store,dataDir});
  return { dataDir, store, verifier, createProvider };
}

export function sendJson(res, status, data) {
  res.writeHead(status, { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export async function readJsonBody(req, maxBytes = 65536) {
  if (req.body !== undefined) {
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > maxBytes) throw new Error('Request body too large');
    return JSON.parse(raw);
  }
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

export async function isAuthorizedAdmin(req) {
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

  return { ok: false };
}

export async function handleUpiApiRequest(req, res, pathname, urlObj, ctx) {
  try { return await route(req,res,pathname,urlObj,ctx); }
  catch { sendJson(res, 503, { error: 'Verification service temporarily unavailable' }); return true; }
}

function paymentPollSeconds() {
  const values = String(process.env.UPI_POLL_SECONDS || '5,5,30').split(',').map(Number);
  return values.length === 3 && values.every(n=>Number.isInteger(n) && n>=5 && n<=120) ? values : [5,5,30];
}

function gmailStatus(token) {
  return { connected: Boolean(token?.refresh_token_enc && token.status !== 'revoked'),
    status: token?.status === 'revoked' ? 'revoked' : token?.refresh_token_enc ? 'authorized' : 'disconnected',
    lastScan:token?.last_scan, email: token?.email || '', lastSyncAt: token?.last_sync_at, lastAttemptAt: token?.last_attempt_at,
    lastError: token?.status === 'revoked' || token?.sync_failures ? token.last_error : '', detected: token?.detected_count || 0 };
}

async function route(req, res, pathname, urlObj, ctx) {
  const { store, verifier, dataDir } = ctx;
  const ip = String(req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();

  if (store.usesSupabase && ['/api/upi/create-payment','/api/upi/verify','/api/upi/submit-reference','/api/upi/payment-status'].includes(pathname)) {
    const client = process.env.VERCEL ? req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress : req.socket?.remoteAddress;
    const bucket = pathname + ':' + crypto.createHash('sha256').update(String(client)).digest('hex').slice(0,4);
    const allowed = await store._sbFetch('rpc/upi_allow_request', { method:'POST', body:JSON.stringify({
      bucket_key:bucket, ceiling:pathname.endsWith('payment-status') ? 180 : 30 }) });
    if (!allowed) { sendJson(res,429,{error:'Please retry shortly'}); return true; }
  }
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
      const started = performance.now();
      const order = await prepareCheckout(store, body, req.headers.authorization);
      if (order.payment_status === 'paid') {
        const settled = await store.getPayment(order.order_id);
        if (!settled || !['verified','manual_verified'].includes(settled.payment_status)) throw new Error('Order requires reconciliation');
        sendJson(res,200,{orderId:order.order_id,paymentToken:settled.payment_token,status:settled.payment_status,receivedPaise:settled.received_amount_paise,utr:settled.utr});
        return true;
      }
      const intent = await verifier.createIntent({ orderId: order.order_id, amountRupees: order.total, customerPhone:order.phone });
      const cfg = await store.getUpiConfig();

      console.info('[UPI checkout]',{creationMs:Math.round(performance.now()-started)});
      sendJson(res, 200, {
        orderId: intent.order_id,
        paymentToken: intent.payment_token,
        expectedAmountPaise: intent.expected_amount_paise,
        baseAmountPaise: intent.base_amount_paise,
        merchantReference: intent.intent_reference,
        createdAt:intent.created_at,
        pollSeconds:paymentPollSeconds(),
        upiId: intent.merchant_upi_id || cfg.merchant_upi_id,
        payeeName: cfg.merchant_payee_name || 'SnapCart',
        expiresAt: intent.expires_at,
        status: intent.payment_status,
      });
    } catch (err) {
      sendJson(res, err.status || (err.message.includes('database') ? 503 : 400), { error: err.message || 'Could not create UPI payment', code:err.code === 'EXPIRED' ? 'EXPIRED' : undefined });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/upi/submit-reference') {
    const {orderId,paymentToken,utr} = await readJsonBody(req);
    const result = await verifier.submitCustomerReference({orderId,paymentToken,utr,ip});
    sendJson(res,result.code === 'INVALID_TOKEN' ? 403 : 200,result);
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
    let token = String(req.headers['x-payment-token'] || urlObj.searchParams.get('token') || '').trim();
    const payment = await store.getPayment(orderId);
    if (payment && !token && store.usesSupabase && /^Bearer /i.test(req.headers.authorization || '')) {
      const response = await fetch(store.supabaseUrl+'/auth/v1/user',{headers:{apikey:process.env.SUPABASE_ANON_KEY,
        Authorization:req.headers.authorization},signal:AbortSignal.timeout(5000)});
      if (response.ok) {
        const user = await response.json();
        const orders = await store._sbFetch('orders?order_id=eq.'+encodeURIComponent(orderId)+'&select=customer_id&limit=1');
        if (user.id && orders[0]?.customer_id===user.id) token=payment.payment_token;
      }
    }
    if (!payment || !token || payment.payment_token !== token) {
      sendJson(res, 404, { error: 'Payment not found' });
      return true;
    }

    // Auto-check Gmail even when customer has not entered a UTR
    if (['pending', 'checking', 'awaiting_confirmation','manual_review'].includes(payment.payment_status)) {
      const started = Date.now();
      const recheck = await verifier.checkAutoPayment({
        orderId,
        paymentToken: token,
        ip,
      },payment);
      console.info('[Payment status]',{verificationMs:Date.now()-started,status:recheck.status});
      sendJson(res, 200, {
        orderId,
        receivedPaise: recheck.ok ? (recheck.receivedPaise ?? payment.received_amount_paise) : undefined,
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
      receivedPaise:payment.received_amount_paise,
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
      res.end(`<h3>Gmail Authorization Cancelled</h3><p><a href="/admin.html">Back to Admin</a></p>`);
      return true;
    }

    const parsedState = state ? verifyOAuthState(state) : null;
    if (!code || !parsedState) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h3>Invalid or expired OAuth state.</h3><p><a href="/admin.html">Back to Admin</a></p>');
      return true;
    }

    try {
      await exchangeCodeForTokens(code, store, dataDir, parsedState.codeVerifier || '');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<h3>Gmail Connected</h3><p>Read-only bank email sync is now active.</p><p><a href="/admin.html">Return to SnapCart Admin</a></p>`);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<h3>Gmail Connection Failed</h3><p><a href="/admin.html">Back to Admin</a></p>`);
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

  const scheduled = req.method === 'GET' && pathname === '/api/upi/reconcile';
  if (scheduled || (req.method === 'POST' && pathname === '/api/gmail/webhook')) {
    const expectedToken = (process.env.GMAIL_PUBSUB_TOKEN || '').trim();
    const gotToken = String(req.headers['x-pubsub-token'] || '').trim();
    const cronSecret = process.env.CRON_SECRET?.trim();
    const oidc = !scheduled && await authorizedPush(req.headers.authorization,process.env.GMAIL_PUSH_AUDIENCE,process.env.GMAIL_PUSH_SERVICE_ACCOUNT);
    const authorized = scheduled ? cronSecret && req.headers.authorization === 'Bearer ' + cronSecret
      : oidc || (expectedToken && gotToken === expectedToken);
    if (!authorized) {
      sendJson(res, 401, { error: 'Invalid Pub/Sub token' });
      return true;
    }
    try {
      if (oidc) {
        const envelope = await readJsonBody(req);
        const event = JSON.parse(Buffer.from(envelope.message?.data || '', 'base64').toString());
        if (event.emailAddress !== process.env.GMAIL_USER_EMAIL || !/^\d+$/.test(event.historyId)) {
          sendJson(res,400,{error:'Unexpected Gmail notification'}); return true;
        }
      }
      const result = await syncBankEmailsFromGmail(store, dataDir);
      const pending = await store._sbFetch('rpc/upi_claim_retries',{method:'POST',body:'{}'});
      const worker = ctx.createProvider({store,dataDir,syncFn:async()=>result});
      const statuses = {};
      for (const payment of pending) {
        const check = await worker.checkAutoPayment({orderId:payment.order_id,paymentToken:payment.payment_token});
        statuses[check.status] = (statuses[check.status] || 0) + 1;
      }
      const watch = scheduled && process.env.GMAIL_WATCH_TOPIC
        ? await renewBankWatch(store,dataDir,process.env.GMAIL_WATCH_TOPIC) : undefined;
      const retry = result.temporary || (oidc && (result.deferred || result.more));
      sendJson(res,retry ? 503 : 200,{ok:!retry,processed:pending.length,statuses,watch});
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
    sendJson(res, 200, gmailStatus(token));
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/gmail/sync') {
    const admin = await isAuthorizedAdmin(req);
    if (!admin.ok) {
      sendJson(res, 401, { error: 'Admin authorization required' });
      return true;
    }
    const body = req.body !== undefined || req.headers['content-length'] || req.headers['transfer-encoding']
      ? await readJsonBody(req) : {};
    if (body.rescanDate !== undefined) {
      try { bankRescanWindow(body.rescanDate); }
      catch { sendJson(res,400,{error:'Choose a valid rescan date'}); return true; }
    }
    if (body.reprocess !== undefined && (!['preview','apply'].includes(body.reprocess) || !body.rescanDate || body.recent)) {
      sendJson(res,400,{error:'Select a date and a valid reprocessing mode'}); return true;
    }
    if (body.recent === 'start') await store.startRecentScan();
    const result = await syncBankEmailsFromGmail(store, dataDir, {reprocess:body.reprocess,rescanDate:body.rescanDate,pageToken:body.pageToken,recentOnly:['start','continue'].includes(body.recent)});

    sendJson(res, result.temporary ? 503 : 200, result);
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
      payments: data.payments.map(({payment_token, ...payment})=>payment),
      attempts: data.attempts,
      config: data.config,
      gmail: {...gmailStatus(data.gmailToken), detected:data.bankEmailCount},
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
      min_discount_paise:body.min_discount_paise,max_discount_paise:body.max_discount_paise,
      session_minutes:body.session_minutes,reconciliation_hours:body.reconciliation_hours,
      auto_verify_reserved_amount: body.auto_verify_reserved_amount,
      unique_amounts: body.unique_amounts,
      reservation_hours: body.reservation_hours,
      merchant_bank_name: body.merchant_bank_name,
      merchant_account_last4: body.merchant_account_last4,
      merchant_upi_id: body.merchant_upi_id,
      merchant_payee_name: body.merchant_payee_name,
      trusted_senders: body.trusted_senders,
    });
    let rescan;
    if (updated.recent_bank_scan) {
      try { rescan = await syncBankEmailsFromGmail(store,dataDir,{recentOnly:true}); }
      catch { rescan = {deferred:true, reason:'Recent scan queued for retry'}; }
    }
    sendJson(res, 200, { ok:true,config:updated,rescan });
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
    if (!payment) {
      sendJson(res, 400, { error: 'Payment not found' });
      return true;
    }
    const resVerify = await verifier.checkAutoPayment({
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
        confirmedBankCredit: body.confirmedBankCredit === true,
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
