/**
 * Secure UPI Payment Verifier
 * - Enforces backend-only payment approval
 * - Prevents fake/random UTRs, amount tampering, duplicate UTRs, and wrong-account credits
 * - Automatically retries verification in background when bank email is delayed
 */
import crypto from 'node:crypto';
import { syncBankEmailsFromGmail } from './gmail-oauth.js';

export const PAYMENT_MESSAGES = {
  checking: 'Verifying your payment with our bank records.',
  verified: 'Your UPI payment has been verified successfully.',
  manual_verified: 'Your UPI payment has been verified successfully.',
  awaiting_confirmation: 'Your bank confirmation is pending. Please wait and do not pay again.',
  invalid_reference: 'We could not verify this transaction reference. Please check and try again.',
  amount_mismatch: 'The received amount does not match the required payment amount. Please contact support.',
};

const PAYMENT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RETRY_DELAYS_MS = [5000, 10000, 20000, 30000];

export function isValidUtrFormat(utr) {
  const clean = String(utr || '').trim().toUpperCase();
  return /^[A-Z0-9]{10,24}$/.test(clean);
}

export class UpiVerifier {
  constructor({ store, dataDir, syncFn = syncBankEmailsFromGmail }) {
    this.store = store;
    this.dataDir = dataDir;
    this.syncFn = syncFn;
    this._activeRetries = new Map();
  }

  async createIntent({ orderId, amountRupees, customerPhone = '' }) {
    const cleanOrderId = String(orderId || '').trim();
    const expectedAmountPaise = Math.round(Number(amountRupees) * 100);
    if (!cleanOrderId || !Number.isFinite(expectedAmountPaise) || expectedAmountPaise <= 0) {
      throw new Error('Valid orderId and positive amount are required.');
    }

    const existing = await this.store.getPayment(cleanOrderId);
    if (existing) {
      if (existing.payment_status === 'verified' || existing.payment_status === 'manual_verified') {
        throw new Error('This order has already been paid.');
      }
      if (Date.parse(existing.expires_at) > Date.now()) {
        return existing;
      }
    }

    const config = await this.store.getUpiConfig();
    const paymentToken = crypto.randomBytes(24).toString('hex');
    const expiresAt = new Date(Date.now() + PAYMENT_WINDOW_MS).toISOString();

    return this.store.createPaymentIntent({
      orderId: cleanOrderId,
      paymentToken,
      expectedAmountPaise,
      merchantUpiId: config.merchant_upi_id || '6364541826-2@ibl',
      customerPhone,
      expiresAt,
    });
  }

  async verifySubmission({ orderId, paymentToken, utr, ip = '', scheduleRetry = true }) {
    const cleanOrderId = String(orderId || '').trim();
    const normUtr = String(utr || '').trim().toUpperCase();

    const payment = await this.store.getPayment(cleanOrderId);
    if (!payment) {
      return { ok: false, status: 'failed', message: PAYMENT_MESSAGES.invalid_reference, code: 'ORDER_NOT_FOUND' };
    }

    // Ownership / anti-tampering check
    if (!paymentToken || payment.payment_token !== paymentToken) {
      await this.store.logAttempt({
        orderId: cleanOrderId,
        utr: normUtr,
        status: 'unauthorized',
        reason: 'Invalid payment token',
        expectedPaise: payment.expected_amount_paise,
        ip,
      });
      return { ok: false, status: 'failed', message: 'Unauthorized payment session.', code: 'INVALID_TOKEN' };
    }

    // Already verified?
    if (payment.payment_status === 'verified' || payment.payment_status === 'manual_verified') {
      if (String(payment.utr || '').toUpperCase() === normUtr) {
        return { ok: true, status: payment.payment_status, message: PAYMENT_MESSAGES.verified, utr: normUtr };
      }
      return { ok: false, status: 'failed', message: 'This order is already paid with another reference.' };
    }

    // Expired?
    if (Date.parse(payment.expires_at) < Date.now()) {
      await this.store.updatePaymentFields(cleanOrderId, {
        payment_status: 'expired',
        verification_failure_reason: 'Payment window expired',
      });
      return { ok: false, status: 'expired', message: 'Payment window expired. Please create a new order.' };
    }

    // Validate UTR format
    if (!isValidUtrFormat(normUtr)) {
      await this.store.logAttempt({
        orderId: cleanOrderId,
        utr: normUtr,
        status: 'invalid_utr_format',
        reason: 'UTR failed format check',
        expectedPaise: payment.expected_amount_paise,
        ip,
      });
      return { ok: false, status: 'invalid_reference', message: PAYMENT_MESSAGES.invalid_reference };
    }

    // Save submitted UTR and mark checking
    await this.store.updatePaymentFields(cleanOrderId, {
      utr: normUtr,
      payment_status: 'checking',
    });

    // Attempt Gmail sync (non-fatal if Gmail is temporarily unavailable)
    try {
      await this.syncFn(this.store, this.dataDir);
    } catch (err) {
      console.warn('[UpiVerifier] Gmail sync error:', err.message);
    }

    const res = await this._matchAgainstBankEmails(payment, normUtr, ip);
    if (!res.ok && res.status === 'awaiting_confirmation' && scheduleRetry) {
      this._scheduleBackgroundRetry(cleanOrderId, paymentToken, normUtr);
    }
    return res;
  }

  /**
   * Automatic Gmail verification without requiring customer to enter UTR.
   */
  async checkAutoPayment({ orderId, paymentToken, ip = '' }) {
    const cleanOrderId = String(orderId || '').trim();
    const payment = await this.store.getPayment(cleanOrderId);
    if (!payment) {
      return { ok: false, status: 'failed', message: PAYMENT_MESSAGES.invalid_reference, code: 'ORDER_NOT_FOUND' };
    }
    if (!paymentToken || payment.payment_token !== paymentToken) {
      return { ok: false, status: 'failed', message: 'Unauthorized payment session.', code: 'INVALID_TOKEN' };
    }
    if (payment.payment_status === 'verified' || payment.payment_status === 'manual_verified') {
      return { ok: true, status: payment.payment_status, message: PAYMENT_MESSAGES.verified, utr: payment.utr };
    }
    if (Date.parse(payment.expires_at) < Date.now()) {
      await this.store.updatePaymentFields(cleanOrderId, {
        payment_status: 'expired',
        verification_failure_reason: 'Payment window expired',
      });
      return { ok: false, status: 'expired', message: 'Payment window expired. Please create a new order.' };
    }

    if (payment.utr) {
      return this.verifySubmission({ orderId: cleanOrderId, paymentToken, utr: payment.utr, ip, scheduleRetry: false });
    }

    let syncStatus = { connected: false };
    try {
      syncStatus = await this.syncFn(this.store, this.dataDir);
    } catch (err) {
      console.warn('[UpiVerifier] Auto Gmail sync error:', err.message);
    }

    const match = await this.store.findUnclaimedBankEmailForOrder({
      orderId: cleanOrderId,
      expectedPaise: payment.expected_amount_paise,
      createdAt: payment.created_at,
      expiresAt: payment.expires_at,
    });

    if (match.ambiguous) {
      return {
        ok: false,
        status: 'needs_utr',
        gmailConnected: Boolean(syncStatus.connected),
        message: 'Multiple orders with the same amount are active. Please enter your 12-digit UTR below to confirm.',
      };
    }

    if (!match.email) {
      return {
        ok: false,
        status: 'awaiting_confirmation',
        gmailConnected: Boolean(syncStatus.connected),
        message: PAYMENT_MESSAGES.awaiting_confirmation,
      };
    }

    return this._matchAgainstBankEmails(payment, match.email.utr, ip);
  }

  async _matchAgainstBankEmails(payment, normUtr, ip = '') {
    const emailRecord = await this.store.findBankEmailByUtr(normUtr);
    if (!emailRecord) {
      await this.store.updatePaymentFields(payment.order_id, {
        utr: normUtr,
        payment_status: 'awaiting_confirmation',
        verification_failure_reason: 'Bank confirmation email not yet received',
      });
      await this.store.logAttempt({
        orderId: payment.order_id,
        utr: normUtr,
        status: 'awaiting_confirmation',
        reason: 'Bank email not found yet',
        expectedPaise: payment.expected_amount_paise,
        ip,
      });
      return {
        ok: false,
        status: 'awaiting_confirmation',
        message: PAYMENT_MESSAGES.awaiting_confirmation,
      };
    }

    // Validate receiving account if extracted from bank email
    const config = await this.store.getUpiConfig();
    const expectedVpa = String(config.merchant_upi_id || payment.merchant_upi_id || '').toLowerCase().trim();
    const recAcct = String(emailRecord.receiving_account || '').toLowerCase().trim();
    if (recAcct && recAcct.includes('@') && expectedVpa && recAcct !== expectedVpa) {
      await this.store.updatePaymentFields(payment.order_id, {
        utr: normUtr,
        payment_status: 'manual_review',
        verification_failure_reason: `Payment received in wrong account (${recAcct} != ${expectedVpa})`,
      });
      await this.store.logAttempt({
        orderId: payment.order_id,
        utr: normUtr,
        status: 'wrong_account',
        reason: `Wrong receiving account: ${recAcct}`,
        expectedPaise: payment.expected_amount_paise,
        receivedPaise: emailRecord.amount_paise,
        ip,
      });
      return {
        ok: false,
        status: 'manual_review',
        message: PAYMENT_MESSAGES.invalid_reference,
      };
    }

    // Validate transaction timestamp within permitted window (created_at - 2m to expires_at + 5m)
    if (emailRecord.tx_timestamp) {
      const txMs = Date.parse(emailRecord.tx_timestamp);
      const minMs = Date.parse(payment.created_at) - 2 * 60 * 1000;
      const maxMs = Date.parse(payment.expires_at) + 5 * 60 * 1000;
      if (Number.isFinite(txMs) && (txMs < minMs || txMs > maxMs)) {
        await this.store.updatePaymentFields(payment.order_id, {
          utr: normUtr,
          payment_status: 'manual_review',
          verification_failure_reason: 'Transaction timestamp outside order payment window',
        });
        await this.store.logAttempt({
          orderId: payment.order_id,
          utr: normUtr,
          status: 'outside_window',
          reason: `Tx time ${emailRecord.tx_timestamp} outside order window`,
          expectedPaise: payment.expected_amount_paise,
          receivedPaise: emailRecord.amount_paise,
          ip,
        });
        return {
          ok: false,
          status: 'manual_review',
          message: PAYMENT_MESSAGES.invalid_reference,
        };
      }
    }

    // Atomic verification (checks duplicate UTR + exact paise amount)
    const atomic = await this.store.verifyAtomic({
      orderId: payment.order_id,
      utr: normUtr,
      receivedPaise: emailRecord.amount_paise,
      gmailMessageId: emailRecord.gmail_message_id,
      bankTxRef: emailRecord.bank_name,
      txTimestamp: emailRecord.tx_timestamp,
      method: 'gmail_api',
      actor: 'gmail_verifier',
    });

    if (!atomic.ok) {
      if (atomic.code === 'AMOUNT_MISMATCH') {
        return {
          ok: false,
          status: 'amount_mismatch',
          message: PAYMENT_MESSAGES.amount_mismatch,
        };
      }
      if (atomic.code === 'DUPLICATE_UTR') {
        return {
          ok: false,
          status: 'duplicate_utr',
          message: PAYMENT_MESSAGES.invalid_reference,
        };
      }
      return {
        ok: false,
        status: 'failed',
        message: PAYMENT_MESSAGES.invalid_reference,
      };
    }

    return {
      ok: true,
      status: atomic.status,
      message: PAYMENT_MESSAGES.verified,
      utr: normUtr,
      receivedPaise: emailRecord.amount_paise,
    };
  }

  _scheduleBackgroundRetry(orderId, paymentToken, utr, attemptIdx = 0) {
    if (attemptIdx >= RETRY_DELAYS_MS.length) return;
    if (this._activeRetries.has(orderId)) return;

    const timer = setTimeout(async () => {
      this._activeRetries.delete(orderId);
      try {
        const cur = await this.store.getPayment(orderId);
        if (!cur || cur.payment_status === 'verified' || cur.payment_status === 'manual_verified' || cur.payment_status === 'expired') {
          return;
        }
        const res = await this.verifySubmission({ orderId, paymentToken, utr, scheduleRetry: false });
        if (!res.ok && res.status === 'awaiting_confirmation') {
          this._scheduleBackgroundRetry(orderId, paymentToken, utr, attemptIdx + 1);
        }
      } catch (err) {
        console.warn('[UpiVerifier] Background retry error:', err.message);
      }
    }, RETRY_DELAYS_MS[attemptIdx]);

    if (typeof timer.unref === 'function') timer.unref();
    this._activeRetries.set(orderId, timer);
  }

  async adminManualApprove({ orderId, utr, bankTxRef, receivedRupees, confirmedBankCredit, note, adminEmail }) {
    if (!confirmedBankCredit) {
      throw new Error('Independent bank credit confirmation checkbox is required.');
    }
    if (!note || String(note).trim().length < 4) {
      throw new Error('Administrator audit note is required.');
    }
    const payment = await this.store.getPayment(orderId);
    if (!payment) throw new Error('Payment record not found');

    const receivedPaise = receivedRupees !== undefined && receivedRupees !== ''
      ? Math.round(Number(receivedRupees) * 100)
      : payment.expected_amount_paise;

    const res = await this.store.verifyAtomic({
      orderId,
      utr: utr || payment.utr,
      receivedPaise,
      gmailMessageId: null,
      bankTxRef: bankTxRef || 'MANUAL_BANK_CHECK',
      txTimestamp: new Date().toISOString(),
      method: 'manual_admin',
      actor: adminEmail || 'admin',
    });

    await this.store.logAttempt({
      orderId,
      utr: utr || payment.utr || '',
      status: res.ok ? 'manual_approved' : 'manual_approve_rejected',
      reason: `${note} (${res.code})`,
      expectedPaise: payment.expected_amount_paise,
      receivedPaise,
      actor: adminEmail || 'admin',
    });

    return res;
  }
}
