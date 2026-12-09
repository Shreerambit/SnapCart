/**
 * Unified UPI Payment Store (Supabase Service-Role + Local Atomic Fallback)
 * - Uses integer paise for all currency comparisons
 * - Enforces unique UTR & unique Gmail message ID constraints
 * - Never exposes service-role keys to frontend
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_TRUSTED_SENDERS } from './bank-email-parser.js';

export class UpiStore {
  constructor(options = {}) {
    this.supabaseUrl = (options.supabaseUrl ?? process.env.SUPABASE_URL ?? '').replace(/\/$/, '');
    this.serviceRoleKey = (options.serviceRoleKey ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
    this.dataDir = options.dataDir || path.join(process.cwd(), '.data');
    this.filePath = options.filePath || path.join(this.dataDir, 'upi-store.json');
    this._locks = new Map();
  }

  get usesSupabase() {
    return Boolean(this.supabaseUrl && this.serviceRoleKey);
  }

  async withLock(key, fn) {
    const prev = this._locks.get(key) || Promise.resolve();
    let release;
    const next = new Promise((r) => (release = r));
    this._locks.set(key, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this._locks.get(key) === next) {
        this._locks.delete(key);
      }
    }
  }

  _readLocal() {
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
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  async _sbFetch(endpoint, opts = {}) {
    const res = await fetch(`${this.supabaseUrl}/rest/v1/${endpoint}`, {
      ...opts,
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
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
      const msg = json?.message || json?.error || `Supabase error (${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      err.code = json?.code;
      throw err;
    }
    return json;
  }

  async getUpiConfig() {
    if (this.usesSupabase) {
      try {
        const rows = await this._sbFetch('upi_config?id=eq.main&limit=1');
        if (rows?.[0]) return rows[0];
      } catch (_) {}
    }
    return this._readLocal().config;
  }

  async saveUpiConfig(updates) {
    const current = await this.getUpiConfig();
    const next = {
      ...current,
      ...(updates.merchant_upi_id ? { merchant_upi_id: String(updates.merchant_upi_id).trim() } : {}),
      ...(updates.merchant_payee_name ? { merchant_payee_name: String(updates.merchant_payee_name).trim() } : {}),
      ...(Array.isArray(updates.trusted_senders)
        ? { trusted_senders: updates.trusted_senders.map((s) => String(s).trim().toLowerCase()).filter(Boolean) }
        : {}),
      updated_at: new Date().toISOString(),
    };
    if (this.usesSupabase) {
      await this._sbFetch('upi_config?id=eq.main', {
        method: 'PATCH',
        body: JSON.stringify(next),
      });
    }
    const db = this._readLocal();
    db.config = next;
    this._writeLocal(db);
    return next;
  }

  async getGmailToken() {
    if (this.usesSupabase) {
      try {
        const rows = await this._sbFetch('upi_gmail_tokens?id=eq.primary&limit=1');
        if (rows?.[0]) return rows[0];
      } catch (_) {}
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
    }
    const db = this._readLocal();
    db.gmailToken = row;
    this._writeLocal(db);
    return row;
  }

  async updateGmailStatus(status, lastError = '') {
    const cur = await this.getGmailToken();
    if (!cur) return;
    await this.saveGmailToken({ ...cur, status, last_error: lastError });
  }

  async markGmailSynced() {
    const cur = await this.getGmailToken();
    if (!cur) return;
    await this.saveGmailToken({ ...cur, status: 'connected', last_sync_at: new Date().toISOString(), last_error: '' });
  }

  async clearGmailToken() {
    if (this.usesSupabase) {
      try {
        await this._sbFetch('upi_gmail_tokens?id=eq.primary', { method: 'DELETE' });
      } catch (_) {}
    }
    const db = this._readLocal();
    db.gmailToken = null;
    this._writeLocal(db);
  }

  async hasBankEmail(gmailMessageId) {
    if (this.usesSupabase) {
      try {
        const rows = await this._sbFetch(`upi_bank_emails?gmail_message_id=eq.${encodeURIComponent(gmailMessageId)}&select=gmail_message_id&limit=1`);
        if (rows?.length) return true;
      } catch (_) {}
    }
    const db = this._readLocal();
    return Boolean(db.bankEmails[gmailMessageId]);
  }

  async saveBankEmail(parsed) {
    const row = {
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
      raw_snippet: parsed.rawSnippet || '',
      processed_at: new Date().toISOString(),
    };
    if (this.usesSupabase) {
      try {
        await this._sbFetch('upi_bank_emails', {
          method: 'POST',
          prefer: 'resolution=ignore-duplicates,return=representation',
          body: JSON.stringify(row),
        });
      } catch (_) {}
    }
    const db = this._readLocal();
    if (!db.bankEmails[row.gmail_message_id]) {
      // Also prevent duplicate UTR in local bank emails
      const dupUtr = Object.values(db.bankEmails).some((e) => e.utr === row.utr);
      if (!dupUtr) {
        db.bankEmails[row.gmail_message_id] = row;
        this._writeLocal(db);
      }
    }
    return row;
  }

  async findBankEmailByUtr(utr) {
    const norm = String(utr || '').trim().toUpperCase();
    if (!norm) return null;
    if (this.usesSupabase) {
      try {
        const rows = await this._sbFetch(`upi_bank_emails?utr=eq.${encodeURIComponent(norm)}&limit=1`);
        if (rows?.[0]) return rows[0];
      } catch (_) {}
    }
    const db = this._readLocal();
    return Object.values(db.bankEmails).find((e) => e.utr === norm) || null;
  }

  async findUnclaimedBankEmailForOrder({ orderId, expectedPaise, createdAt, expiresAt }) {
    let emails = [];
    let payments = [];
    if (this.usesSupabase) {
      try {
        [emails, payments] = await Promise.all([
          this._sbFetch(`upi_bank_emails?amount_paise=eq.${Number(expectedPaise)}&order=processed_at.desc&limit=20`),
          this._sbFetch('upi_payments?order=created_at.desc&limit=100'),
        ]);
      } catch (_) {}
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
    const exact = candidates.find((e) => String(e.order_ref || '').toUpperCase() === String(orderId).toUpperCase());
    if (exact) return { email: exact, ambiguous: false };

    // Otherwise only auto-match if there is a single active pending order for this amount
    const nowMs = Date.now();
    const activeSameAmount = payments.filter(
      (p) =>
        Number(p.expected_amount_paise) === Number(expectedPaise) &&
        ['pending', 'checking', 'awaiting_confirmation'].includes(p.payment_status) &&
        Date.parse(p.expires_at) > nowMs
    );

    if (activeSameAmount.length > 1) {
      return { email: null, ambiguous: true };
    }
    return { email: candidates[0], ambiguous: false };
  }

  async createPaymentIntent(intent) {
    const row = {
      order_id: intent.orderId,
      payment_token: intent.paymentToken,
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
      merchant_upi_id: intent.merchantUpiId,
      customer_phone: intent.customerPhone || '',
      expires_at: intent.expiresAt,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    if (this.usesSupabase) {
      try {
        await this._sbFetch('upi_payments', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=representation',
          body: JSON.stringify(row),
        });
      } catch (err) {
        console.warn('[UpiStore] Supabase createPaymentIntent:', err.message);
      }
    }

    const db = this._readLocal();
    db.payments[row.order_id] = row;
    this._writeLocal(db);
    return row;
  }

  async getPayment(orderId) {
    if (this.usesSupabase) {
      try {
        const rows = await this._sbFetch(`upi_payments?order_id=eq.${encodeURIComponent(orderId)}&limit=1`);
        if (rows?.[0]) return rows[0];
      } catch (_) {}
    }
    return this._readLocal().payments[orderId] || null;
  }

  async updatePaymentFields(orderId, fields) {
    const nextFields = { ...fields, updated_at: new Date().toISOString() };
    if (this.usesSupabase) {
      try {
        await this._sbFetch(`upi_payments?order_id=eq.${encodeURIComponent(orderId)}`, {
          method: 'PATCH',
          body: JSON.stringify(nextFields),
        });
      } catch (_) {}
    }
    const db = this._readLocal();
    if (db.payments[orderId]) {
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
      try {
        await this._sbFetch('upi_verification_attempts', {
          method: 'POST',
          body: JSON.stringify(row),
        });
      } catch (_) {}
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
      try {
        const rpcRes = await this._sbFetch('rpc/verify_upi_payment_atomic', {
          method: 'POST',
          body: JSON.stringify({
            p_order_id: orderId,
            p_utr: normUtr,
            p_received_paise: Number(receivedPaise),
            p_gmail_message_id: gmailMessageId || null,
            p_bank_tx_ref: bankTxRef || '',
            p_tx_timestamp: txTimestamp || new Date().toISOString(),
            p_method: method,
            p_actor: actor,
          }),
        });
        if (rpcRes && typeof rpcRes.ok === 'boolean') {
          // Also mirror to local store for fast reads
          if (rpcRes.ok) {
            const db = this._readLocal();
            if (db.payments[orderId]) {
              db.payments[orderId].payment_status = rpcRes.status;
              db.payments[orderId].utr = normUtr;
              db.payments[orderId].received_amount_paise = Number(receivedPaise);
              db.payments[orderId].verification_timestamp = new Date().toISOString();
              this._writeLocal(db);
            }
          }
          return rpcRes;
        }
      } catch (err) {
        console.warn('[UpiStore] RPC verify fallback:', err.message);
      }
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
        payment.tx_timestamp = txTimestamp || new Date().toISOString();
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
      try {
        const [payments, attempts, token, config] = await Promise.all([
          this._sbFetch('upi_payments?order=created_at.desc&limit=200'),
          this._sbFetch('upi_verification_attempts?order=created_at.desc&limit=100'),
          this.getGmailToken(),
          this.getUpiConfig(),
        ]);
        return { payments: payments || [], attempts: attempts || [], gmailToken: token, config };
      } catch (_) {}
    }
    const db = this._readLocal();
    return {
      payments: Object.values(db.payments).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
      attempts: db.attempts || [],
      gmailToken: db.gmailToken,
      config: db.config,
    };
  }
}
