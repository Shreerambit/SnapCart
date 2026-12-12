/**
 * Unified UPI Payment Store (Supabase Service-Role + Local Atomic Fallback)
 * - Uses integer paise for all currency comparisons
 * - Enforces unique UTR & unique Gmail message ID constraints
 * - Never exposes service-role keys to frontend
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_TRUSTED_SENDERS } from './bank-email-parser.js';

export class UpiStore {
  constructor(options = {}) {
    this.supabaseUrl = (options.supabaseUrl ?? process.env.SUPABASE_URL ?? '').replace(/\/$/, '');
    this.serviceRoleKey = (options.serviceRoleKey ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
    this.dataDir = options.dataDir || path.join(process.cwd(), '.data');
    this.filePath = options.filePath || path.join(this.dataDir, 'upi-store.json');
    this.allowLocal = !process.env.VERCEL && process.env.NODE_ENV !== 'production' &&
      (options.local === true || process.env.PAYMENT_STORAGE === 'local');
    this._locks = new Map();
  }

  get usesSupabase() {
    return Boolean(this.supabaseUrl && this.serviceRoleKey);
  }

  async withLock(key, fn) {
    const prev = this._locks.get(key) || Promise.resolve();
    let release;
    const next = new Promise((r) => (release = r));
    const tail = prev.then(() => next);
    this._locks.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this._locks.get(key) === tail) {
        this._locks.delete(key);
      }
    }
  }

  _readLocal() {
    if (!this.allowLocal || this.usesSupabase) throw new Error('Durable payment storage is unavailable');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (!fs.existsSync(this.filePath)) {
      return {
        payments: {},
        bankEmails: {},
        attempts: [],
        gmailToken: null,
        config: {
          merchant_upi_id: (process.env.UPI_ID || '6364541826-2@ibl').trim(),
          merchant_payee_name: (process.env.UPI_PAYEE_NAME || 'SnapCart').trim(),
          trusted_senders: DEFAULT_TRUSTED_SENDERS.slice(),
          updated_at: new Date().toISOString(),
        },
      };
    }
    return JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
  }

  _writeLocal(data) {
    if (!this.allowLocal || this.usesSupabase) throw new Error('Durable payment storage is unavailable');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), {mode:0o600});
    fs.renameSync(tmp, this.filePath);
  }

  async _sbFetch(endpoint, opts = {}) {
    const res = await fetch(`${this.supabaseUrl}/rest/v1/${endpoint}`, {
      signal: AbortSignal.timeout(6000), ...opts,
      headers: {
        apikey: this.serviceRoleKey,
        ...(this.serviceRoleKey.startsWith('sb_secret_') ? {} : { Authorization: `Bearer ${this.serviceRoleKey}` }),
        'Content-Type': 'application/json',
        Prefer: opts.prefer || 'return=representation',
        ...(opts.headers || {}),
      },
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    if (!res.ok) {
      console.warn('[UpiStore] database request failed', res.status);
      const msg = 'Payment database request failed';
      const err = new Error(msg);
      err.status = res.status;
      err.code = json?.code;
      throw err;
    }
    if (opts.method === 'HEAD') {
      const total = res.headers.get('content-range')?.match(/\/(\d+)$/);
      if (!total) throw new Error('Bank email count unavailable');
      return Number(total[1]);
    }
    return json;
  }

  async getUpiConfig() {
    if (this.usesSupabase) {
      const rows = await this._sbFetch('upi_config?id=eq.main&limit=1');
      if (!rows?.[0]) throw new Error('Missing UPI configuration');
      return rows[0];
    }
    return this._readLocal().config;
  }

  newRecentScan() {
    return { id:randomUUID(), until:Math.ceil(Date.now()/1000), page:'' };
  }

  async startRecentScan() {
    // Two admin clicks can share an existing job, including its current page.
    const job = this.newRecentScan();
    if (this.usesSupabase) {
      await this._sbFetch('upi_config?id=eq.main&recent_bank_scan=is.null', {
        method:'PATCH', body:JSON.stringify({recent_bank_scan:job}),
      });
    } else {
      const db = this._readLocal();
      db.config.recent_bank_scan ??= job;
      this._writeLocal(db);
    }
  }

  async advanceRecentScan(job, page) {
    const next = page == null ? null : {...job,page};
    if (this.usesSupabase) {
      // A sender change can replace a job while its old Gmail request is running.
      await this._sbFetch('upi_config?id=eq.main&recent_bank_scan->>id=eq.' + encodeURIComponent(job.id), {
        method:'PATCH', body:JSON.stringify({recent_bank_scan:next}),
      });
    } else {
      const db = this._readLocal();
      if (db.config.recent_bank_scan?.id !== job.id) return;
      db.config.recent_bank_scan = next;
      this._writeLocal(db);
    }
  }

  async saveUpiConfig(updates) {
    const current = await this.getUpiConfig();
    const normalize = list => [...new Set(list.map(v=>String(v).trim().toLowerCase()).filter(Boolean))].sort();
    const senders = Array.isArray(updates.trusted_senders) ? normalize(updates.trusted_senders) : null;
    if (senders?.some(s => !/^(?:[a-z0-9._%+-]+)?@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(s))) throw new Error('Invalid trusted sender address');
    const changed = senders && JSON.stringify(senders) !== JSON.stringify(normalize(current.trusted_senders || []));
    const receiver = {};
    if (updates.merchant_bank_name !== undefined || updates.merchant_account_last4 !== undefined) {
      const bank = String(updates.merchant_bank_name ?? '').trim();
      const ending = String(updates.merchant_account_last4 ?? '').trim();
      if (Boolean(bank) !== Boolean(ending) || (ending && !/^[0-9]{4}$/.test(ending))) {
        throw new Error('Enter the receiving bank and exactly four account digits together.');
      }
      Object.assign(receiver, {merchant_bank_name: bank, merchant_account_last4: ending});
    } else if (updates.merchant_upi_id && updates.merchant_upi_id.trim() !== current.merchant_upi_id) {
      Object.assign(receiver, {merchant_bank_name: '', merchant_account_last4: ''});
    }
    if (updates.reservation_hours !== undefined && (!Number.isInteger(updates.reservation_hours) ||
        updates.reservation_hours < 24 || updates.reservation_hours > 720)) throw new Error('Choose a reservation period between 24 and 720 hours');
    const policy = {};
    for (const [key,min,max] of [['min_discount_paise',1,99],['max_discount_paise',1,99],
      ['session_minutes',1,60],['reconciliation_hours',1,720]]) {
      if (updates[key] === undefined) continue;
      if (!Number.isInteger(updates[key]) || updates[key]<min || updates[key]>max) throw new Error('Invalid payment setting: '+key);
      policy[key]=updates[key];
    }
    if ((policy.min_discount_paise ?? current.min_discount_paise ?? 1) > (policy.max_discount_paise ?? current.max_discount_paise ?? 99)) throw new Error('Minimum adjustment exceeds maximum adjustment');
    const fields = {
      ...(typeof updates.auto_verify_reserved_amount === 'boolean' ? {auto_verify_reserved_amount:updates.auto_verify_reserved_amount} : {}),
      ...policy,
      ...receiver,
      ...(typeof updates.unique_amounts === 'boolean' ? {unique_amounts:updates.unique_amounts} : {}),
      ...(updates.reservation_hours !== undefined ? {reservation_hours:updates.reservation_hours} : {}),
      ...(updates.merchant_upi_id ? { merchant_upi_id: String(updates.merchant_upi_id).trim() } : {}),
      ...(updates.merchant_payee_name ? { merchant_payee_name: String(updates.merchant_payee_name).trim() } : {}),
      ...(senders ? {trusted_senders:senders} : {}),
      ...(changed ? {recent_bank_scan:senders.length ? this.newRecentScan() : null} : {}),
      updated_at: new Date().toISOString(),
    };
    if (this.usesSupabase) {
      const rows = await this._sbFetch('upi_config?id=eq.main', {
        method: 'PATCH',
        body: JSON.stringify(fields),
      });
      if (!rows?.[0]) throw new Error('UPI configuration was not saved');
      return rows[0];
    }
    const db = this._readLocal();
    Object.assign(db.config,fields);
    this._writeLocal(db);
    return db.config;
  }

  async getGmailToken() {
    if (this.usesSupabase) {
      const rows = await this._sbFetch('upi_gmail_tokens?id=eq.primary&limit=1');
      return rows?.[0] || null;
    }
    return this._readLocal().gmailToken;
  }

  async saveGmailToken(token) {
    const row = { id: 'primary', ...token, updated_at: new Date().toISOString() };
    if (this.usesSupabase) {
      await this._sbFetch('upi_gmail_tokens', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: JSON.stringify(row),
      });
      return row;
    }
    const db = this._readLocal();
    db.gmailToken = row;
    this._writeLocal(db);
    return row;
  }

  async patchToken(fields) {
    if (this.usesSupabase) {
      const rows = await this._sbFetch('upi_gmail_tokens?id=eq.primary', { method: 'PATCH', body: JSON.stringify(fields) });
      if (!rows?.length) throw new Error('Gmail token record unavailable');
      return;
    }
    const current = await this.getGmailToken();
    if (!current) throw new Error('Gmail token record unavailable');
    await this.saveGmailToken({ ...current, ...fields });
  }

  async withGmailLease(fn, busy) {
    if (!this.usesSupabase) return this.withLock('gmail', fn);
    const owner = randomUUID();
    const lease = acquire => this._sbFetch('rpc/upi_gmail_lease', {
      method: 'POST', body: JSON.stringify({ owner_id: owner, acquire }),
    });
    if (!await lease(true)) {
      if (busy) return busy;
      throw new Error('Gmail operation in progress. Retry shortly.');
    }
    try { return await fn(); } finally { await lease(false); }
  }

  async clearGmailToken() {
    if (this.usesSupabase) {
      await this._sbFetch('upi_gmail_tokens?id=eq.primary', { method: 'DELETE' });
      return;
    }
    const db = this._readLocal();
    db.gmailToken = null;
    this._writeLocal(db);
  }

  async hasBankEmail(gmailMessageId) {
    if (this.usesSupabase) {
      const rows = await this._sbFetch(`upi_bank_emails?gmail_message_id=eq.${encodeURIComponent(gmailMessageId)}&select=gmail_message_id&limit=1`);
      return Boolean(rows?.length);
    }
    const db = this._readLocal();
    return Boolean(db.bankEmails[gmailMessageId]);
  }

  bankEmailFields(parsed) {
    return {
      gmail_message_id: parsed.gmailMessageId,
      sender_email: parsed.senderEmail,
      bank_name: parsed.bankName || '',
      utr: String(parsed.utr).trim().toUpperCase(),
      amount_paise: Number(parsed.amountPaise),
      tx_type: 'CREDIT',
      tx_timestamp: parsed.txTimestamp,
      receiving_account: parsed.receivingAccount || '',
      order_ref: parsed.orderRef || '',
      auth_passed: Boolean(parsed.authPassed),
      evidence_version: 2,
      raw_snippet: parsed.rawSnippet || '',
      payer_name: parsed.payerName || '',
      tx_date: parsed.txDate || null,
      gmail_received_at: parsed.gmailReceivedAt || null,
      parser_version: 3,
      processed_at: new Date().toISOString(),
    };
  }

  async recordEmailRejection(messageId,reason) {
    const fields = {gmail_message_id:messageId,reason,parser_version:3,last_checked:new Date().toISOString()};
    if (this.usesSupabase) {
      await this._sbFetch('upi_email_rejections?on_conflict=gmail_message_id',{method:'POST',
        prefer:'resolution=merge-duplicates,return=minimal',body:JSON.stringify(fields)});
    } else {
      const db = this._readLocal();
      db.emailRejections ??= {};
      db.emailRejections[messageId] = fields;
      this._writeLocal(db);
    }
  }

  async reprocessBankEmail(parsed, apply) {
    if (!this.usesSupabase) throw new Error('Reprocessing requires durable database storage');
    return this._sbFetch('rpc/upi_reprocess_credit',{method:'POST',
      body:JSON.stringify({candidate:this.bankEmailFields(parsed),apply_change:apply})});
  }

  async saveBankEmail(parsed) {
    const row = this.bankEmailFields(parsed);
    if (this.usesSupabase) {
      try {
        const inserted = await this._sbFetch('upi_bank_emails', {
          method:'POST', prefer:'resolution=ignore-duplicates,return=representation', body:JSON.stringify(row),
        });
        return inserted?.[0] || null;
      } catch (error) {
        if (error.code === '23505' && await this.findBankEmailByUtr(row.utr)) return null;
        throw error;
      }
    }
    const db = this._readLocal();
    if (!db.bankEmails[row.gmail_message_id]) {
      // Also prevent duplicate UTR in local bank emails
      const dupUtr = Object.values(db.bankEmails).some((e) => e.utr === row.utr);
      if (!dupUtr) {
        db.bankEmails[row.gmail_message_id] = row;
        this._writeLocal(db);
        return row;
      }
    }
    return null;
  }

  async isClaimedByAnotherOrder(orderId, utr) {
    if (this.usesSupabase) {
      const rows = await this._sbFetch('upi_payments?select=id&payment_status=in.(verified,manual_verified)&utr=eq.' +
        encodeURIComponent(utr) + '&order_id=neq.' + encodeURIComponent(orderId) + '&limit=1');
      return Boolean(rows.length);
    }
    return Object.values(this._readLocal().payments).some(row => row.order_id !== orderId &&
      ['verified','manual_verified'].includes(row.payment_status) && row.utr === utr);
  }

  async findBankEmailByUtr(utr) {
    const norm = String(utr || '').trim().toUpperCase();
    if (!norm) return null;
    if (this.usesSupabase) {
      const rows = await this._sbFetch(`upi_bank_emails?utr=eq.${encodeURIComponent(norm)}&limit=1`);
      return rows?.[0] || null;
    }
    const db = this._readLocal();
    return Object.values(db.bankEmails).find((e) => e.utr === norm) || null;
  }

  async findUnclaimedBankEmailForOrder({ orderId, expectedPaise, createdAt, expiresAt, intentReference }) {
    let emails = [];
    let payments = [];
    if (this.usesSupabase) {
      return this._sbFetch('rpc/upi_assess_candidates',{method:'POST',body:JSON.stringify({target_order:orderId})});
    }
    if (!emails.length && !this.usesSupabase) {
      const db = this._readLocal();
      emails = Object.values(db.bankEmails).filter((e) => Number(e.amount_paise) === Number(expectedPaise));
      payments = Object.values(db.payments);
    }

    const usedUtrs = new Set(
      payments
        .filter((p) => p.payment_status === 'verified' || p.payment_status === 'manual_verified')
        .map((p) => String(p.utr || '').trim().toUpperCase())
        .filter(Boolean)
    );

    const minMs = Date.parse(createdAt) - 60_000;
    const maxMs = Date.parse(expiresAt) + 300_000;

    const candidates = emails.filter((e) => {
      const u = String(e.utr || '').trim().toUpperCase();
      if (!u || usedUtrs.has(u)) return false;
      if (Number(e.amount_paise) !== Number(expectedPaise)) return false;
      if (e.tx_timestamp) {
        const t = Date.parse(e.tx_timestamp);
        if (Number.isFinite(t) && (t < minMs || t > maxMs)) return false;
      }
      return true;
    });

    if (!candidates.length) return { email: null, ambiguous: false };

    // Prefer exact order reference match
    const exact = candidates.filter(e => e.order_ref && [orderId,intentReference].includes(e.order_ref));
    if (exact.length) return {email:exact.length===1 ? exact[0] : null,ambiguous:exact.length>1};

    return { email: null, ambiguous: candidates.some(e => !e.order_ref) };
  }

  async createPaymentIntent(intent) {
    const row = {
      order_id: intent.orderId,
      payment_token: intent.paymentToken,
      intent_reference: intent.reference,
      expected_amount_paise: Number(intent.expectedAmountPaise),
      received_amount_paise: null,
      utr: null,
      bank_tx_ref: '',
      gmail_message_id: null,
      tx_timestamp: null,
      payment_status: 'pending',
      verification_method: 'gmail_api',
      verification_failure_reason: '',
      verification_timestamp: null,
      merchant_bank_name: intent.merchantBankName || '',
      merchant_account_last4: intent.merchantAccountLast4 || '',
      merchant_upi_id: intent.merchantUpiId,
      customer_phone: intent.customerPhone || '',
      expires_at: intent.expiresAt,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    if (this.usesSupabase) {
      try {
        const started = performance.now();
        const saved = await this._sbFetch('rpc/upi_allocate_intent',{method:'POST',
          body:JSON.stringify({p_order:intent.orderId,p_token:intent.paymentToken,p_reference:intent.reference})});
        console.info('[UPI allocation]',{rpcMs:Math.round(performance.now()-started)});
        return Array.isArray(saved) ? saved[0] : saved;
      } catch (error) {
        if (error.code === 'P0013') throw new Error('Below the UPI payment minimum. Choose another payment method.');
        if (error.code === 'P0011') throw new Error('All eligible UPI amounts are reserved. Try later or choose Cash on Delivery.');
        throw error;
      }
    }

    const db = this._readLocal();
    if (db.payments[row.order_id]) return db.payments[row.order_id];
    db.payments[row.order_id] = row;
    this._writeLocal(db);
    return row;
  }

  async getPayment(orderId) {
    if (this.usesSupabase) {
      const rows = await this._sbFetch(`upi_payments?order_id=eq.${encodeURIComponent(orderId)}&limit=1`);
      return rows?.[0] || null;
    }
    return this._readLocal().payments[orderId] || null;
  }

  async recordReferenceForReview(orderId, reference, reason) {
    const current = await this.getPayment(orderId);
    if (current?.payment_status === 'manual_review' && current.utr === reference && current.verification_failure_reason === reason) return true;
    const fields = {utr:reference, payment_status:'manual_review', verification_failure_reason:reason,
      updated_at:new Date().toISOString()};
    const statuses = ['pending','checking','awaiting_confirmation','expired','manual_review'];
    if (this.usesSupabase) {
      const rows = await this._sbFetch('upi_payments?order_id=eq.' + encodeURIComponent(orderId) +
        '&payment_status=in.(' + statuses.join(',') + ')&or=(utr.is.null,utr.eq.,utr.eq.' + reference + ',verification_failure_reason.eq.Waiting%20for%20bank%20notification%20for%20submitted%20reference)', {
          method:'PATCH',body:JSON.stringify(fields)
        });
      return Boolean(rows.length);
    }
    const db = this._readLocal();
    const payment = db.payments[orderId];
    if (!payment || !statuses.includes(payment.payment_status) || (payment.utr && payment.utr !== reference && payment.verification_failure_reason !== 'Waiting for bank notification for submitted reference')) return false;
    Object.assign(payment,fields);
    this._writeLocal(db);
    return true;
  }

  async updatePaymentFields(orderId, fields) {
    const nextFields = { ...fields, updated_at: new Date().toISOString() };
    if (this.usesSupabase) {
      const rows = await this._sbFetch(`upi_payments?order_id=eq.${encodeURIComponent(orderId)}&payment_status=not.in.(verified,manual_verified)`, {
        method: 'PATCH',
        body: JSON.stringify(nextFields),
      });
      return rows[0] || null;
    }
    const db = this._readLocal();
    if (db.payments[orderId] && !['verified','manual_verified'].includes(db.payments[orderId].payment_status)) {
      db.payments[orderId] = { ...db.payments[orderId], ...nextFields };
      this._writeLocal(db);
      return db.payments[orderId];
    }
    return null;
  }

  async logAttempt(attempt) {
    const row = {
      order_id: attempt.orderId,
      utr: attempt.utr || '',
      attempt_status: attempt.status,
      reason: attempt.reason || '',
      expected_paise: attempt.expectedPaise ?? null,
      received_paise: attempt.receivedPaise ?? null,
      actor: attempt.actor || 'system',
      ip_address: attempt.ip || '',
      created_at: new Date().toISOString(),
    };
    if (this.usesSupabase) {
      await this._sbFetch('upi_verification_attempts', {
        method: 'POST',
        body: JSON.stringify(row),
      });
      return row;
    }
    const db = this._readLocal();
    db.attempts.unshift(row);
    db.attempts = db.attempts.slice(0, 500);
    this._writeLocal(db);
    return row;
  }

  async verifyAtomic({ orderId, utr, receivedPaise, gmailMessageId, bankTxRef, txTimestamp, method = 'gmail_api', actor = 'system' }) {
    const normUtr = String(utr || '').trim().toUpperCase();

    if (this.usesSupabase) {
      const rpcRes = await this._sbFetch('rpc/verify_upi_payment_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_order_id: orderId,
          p_utr: normUtr,
          p_received_paise: Number(receivedPaise),
          p_gmail_message_id: gmailMessageId || null,
          p_bank_tx_ref: bankTxRef || '',
          p_tx_timestamp: txTimestamp || null,
          p_method: method,
          p_actor: actor,
        }),
      });
      if (rpcRes && typeof rpcRes.ok === 'boolean') {
        return rpcRes;
      }
      throw new Error('Invalid payment database response');
    }

    // Atomic local verification serialized by UTR and order locks
    return this.withLock(`utr:${normUtr}`, async () => {
      return this.withLock(`order:${orderId}`, async () => {
        const db = this._readLocal();
        const payment = db.payments[orderId];
        if (!payment) return { ok: false, code: 'ORDER_NOT_FOUND' };

        if (payment.payment_status === 'verified' || payment.payment_status === 'manual_verified') {
          if (String(payment.utr || '').trim().toUpperCase() === normUtr) {
            return { ok: true, code: 'ALREADY_VERIFIED', status: payment.payment_status };
          }
          return { ok: false, code: 'ORDER_ALREADY_PAID' };
        }

        if (Date.parse(payment.expires_at) < Date.now() && method === 'gmail_api') {
          payment.payment_status = 'expired';
          payment.verification_failure_reason = 'Payment window expired';
          payment.updated_at = new Date().toISOString();
          this._writeLocal(db);
          return { ok: false, code: 'EXPIRED' };
        }

        const usedBy = Object.values(db.payments).find(
          (p) =>
            p.order_id !== orderId &&
            (p.payment_status === 'verified' || p.payment_status === 'manual_verified') &&
            String(p.utr || '').trim().toUpperCase() === normUtr
        );

        if (usedBy) {
          await this.logAttempt({
            orderId,
            utr: normUtr,
            status: 'duplicate_utr',
            reason: `UTR already used for order ${usedBy.order_id}`,
            expectedPaise: payment.expected_amount_paise,
            receivedPaise,
            actor,
          });
          return { ok: false, code: 'DUPLICATE_UTR', used_by: usedBy.order_id };
        }

        if (Number(receivedPaise) !== Number(payment.expected_amount_paise)) {
          payment.payment_status = 'amount_mismatch';
          payment.received_amount_paise = Number(receivedPaise);
          payment.utr = normUtr;
          payment.gmail_message_id = gmailMessageId || payment.gmail_message_id;
          payment.verification_failure_reason = `Received ${receivedPaise} paise, expected ${payment.expected_amount_paise} paise`;
          payment.updated_at = new Date().toISOString();
          this._writeLocal(db);
          await this.logAttempt({
            orderId,
            utr: normUtr,
            status: 'amount_mismatch',
            reason: payment.verification_failure_reason,
            expectedPaise: payment.expected_amount_paise,
            receivedPaise,
            actor,
          });
          return { ok: false, code: 'AMOUNT_MISMATCH' };
        }

        const finalStatus = method === 'manual_admin' ? 'manual_verified' : 'verified';
        payment.payment_status = finalStatus;
        payment.received_amount_paise = Number(receivedPaise);
        payment.utr = normUtr;
        payment.bank_tx_ref = bankTxRef || '';
        payment.gmail_message_id = gmailMessageId || payment.gmail_message_id;
        payment.tx_timestamp = txTimestamp || null;
        payment.verification_method = method;
        payment.verification_failure_reason = '';
        payment.verification_timestamp = new Date().toISOString();
        payment.updated_at = new Date().toISOString();
        this._writeLocal(db);

        await this.logAttempt({
          orderId,
          utr: normUtr,
          status: 'verified',
          reason: `Verified via ${method}`,
          expectedPaise: payment.expected_amount_paise,
          receivedPaise,
          actor,
        });

        return { ok: true, code: 'VERIFIED', status: finalStatus };
      });
    });
  }

  async listAdminData() {
    if (this.usesSupabase) {
      const [payments, attempts, token, config, bankEmailCount] = await Promise.all([
        this._sbFetch('upi_payments?order=created_at.desc&limit=200'),
        this._sbFetch('upi_verification_attempts?order=created_at.desc&limit=100'),
        this.getGmailToken(),
        this.getUpiConfig(),
        this._sbFetch("upi_bank_emails?select=gmail_message_id&limit=1", {method:"HEAD",prefer:"count=exact"}),
      ]);
      const refs = [...new Set(payments.map(p=>p.utr).filter(r=>/^[A-Z0-9]{10,24}$/.test(r)))];
      const credits = refs.length ? await this._sbFetch('upi_bank_emails?select=utr,gmail_received_at,amount_paise&auth_passed=eq.true&utr=in.('+refs.join(',')+')') : [];
      const byReference = new Map(credits.map(e=>[e.utr,e]));
      return {payments:payments.map(p=>({...p,reference_credit:byReference.get(p.utr)})),attempts,gmailToken:token,config,bankEmailCount};
    }
    const db = this._readLocal();
    return {
      payments: Object.values(db.payments).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
      attempts: db.attempts || [],
      bankEmailCount: Object.keys(db.bankEmails).length,
      gmailToken: db.gmailToken,
      config: db.config,
    };
  }
}
