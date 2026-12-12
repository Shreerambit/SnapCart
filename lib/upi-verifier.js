/**
 * Secure UPI Payment Verifier
 * - Enforces backend-only payment approval
 * - Prevents fake/random UTRs, amount tampering, duplicate UTRs, and wrong-account credits
 * - Rechecks durable bank evidence on customer polls and worker invocations
 */
import crypto from 'node:crypto';
import { syncBankEmailsFromGmail } from './gmail-oauth.js';

export const PAYMENT_MESSAGES = {
  manual_review: 'Bank evidence requires manual review. Please keep your Order ID and do not pay again.',
  expired: 'Payment window expired. Contact support if you paid.',
  checking: 'Verifying your payment with our bank records.',
  verified: 'Your UPI payment has been verified successfully.',
  manual_verified: 'Your UPI payment has been verified successfully.',
  awaiting_confirmation: 'Your bank confirmation is pending. Please wait and do not pay again.',
  invalid_reference: 'We could not verify this transaction reference. Please check and try again.',
  amount_mismatch: 'The received amount does not match the required payment amount. Please contact support.',
};

const PAYMENT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes


export function isValidUtrFormat(utr) {
  const clean = String(utr || '').trim().toUpperCase();
  return /^[A-Z0-9]{10,24}$/.test(clean);
}

function receiverProblem(payment, email) {
  if (!email.auth_passed || email.evidence_version !== 2 || email.tx_type !== 'CREDIT') {
    return 'Authenticated bank credit required';
  }
  const receiver = String(email.receiving_account || '').trim().toLowerCase();
  const vpa = String(payment.merchant_upi_id || '').trim().toLowerCase();
  if (email.sender_email === 'bankalerts@kotak.bank.in' || !vpa.includes('@') || receiver !== vpa) {
    const last4 = payment.merchant_account_last4;
    const kotak = email.sender_email === 'bankalerts@kotak.bank.in' &&
      email.bank_name === 'Kotak Mahindra Bank' &&
      payment.merchant_bank_name?.trim().toLowerCase() === 'kotak mahindra bank';
    if (!kotak || !/^[0-9]{4}$/.test(last4) ||
        (receiver !== 'kotak-account-ending:' + last4 && receiver.replace(/^[x*]+/, '') !== last4)) {
      return 'Receiving bank or account ending does not match the payment settings';
    }
    // Legacy rows did not distinguish the credited account from other account mentions.
    if (email.tx_timestamp && receiver !== 'kotak-account-ending:' + last4) {
      return 'Original email must confirm the credited account ending';
    }
  }
  return '';
}

export function bankEvidenceProblem(payment, email) {
  const receiver = receiverProblem(payment, email);
  if (receiver) return receiver;
  if (email.tx_timestamp && email.parser_version !== 3) return 'Stored bank evidence requires reprocessing';
  if (!email.tx_timestamp && payment.intent_reference && email.order_ref === payment.intent_reference &&
      email.parser_version === 3 && email.receiving_account?.startsWith('kotak-account-ending:')) {
    const received = Date.parse(email.gmail_received_at);
    const issued = Date.parse(payment.created_at);
    const indianDate = ms => new Date(ms + 19800000).toISOString().slice(0,10);
    if (received >= issued && received <= Date.parse(payment.expires_at) &&
        email.tx_date === indianDate(received) && email.tx_date === indianDate(issued)) return '';
  }
  return Number.isFinite(Date.parse(email.tx_timestamp)) ? '' : 'Bank credit lacks a precise transaction time';
}

export class UpiVerifier {
  constructor({ store, dataDir, syncFn = syncBankEmailsFromGmail }) {
    this.store = store;
    this.dataDir = dataDir;
    this.syncFn = syncFn;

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
      if (Date.parse(existing.expires_at) <= Date.now()) throw Object.assign(new Error('Payment window expired. Contact support if you paid.'),{code:'EXPIRED'});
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
      reference:'SP'+crypto.randomBytes(16).toString('hex').toUpperCase(),
      expectedAmountPaise,
      merchantBankName: config.merchant_bank_name,
      merchantAccountLast4: config.merchant_account_last4,
      merchantUpiId: config.merchant_upi_id || '6364541826-2@ibl',
      customerPhone,
      expiresAt,
    });
  }

  async submitCustomerReference({orderId, paymentToken, utr, ip = ''}) {
    const payment = await this.store.getPayment(String(orderId || '').trim());
    if (!paymentToken || payment?.payment_token !== paymentToken) {
      return {ok:false, code:'INVALID_TOKEN', message:'Unauthorized payment session.'};
    }
    const reference = typeof utr === 'string' ? utr.trim().replace(/[ -]/g,'') : '';
    const unavailable = {ok:false, status:'invalid_reference',
      message:'Unable to match that reference. Check the 12 digits in your UPI app, or try again after the bank email arrives.'};
    if (!/^\d{12}$/.test(reference)) return {...unavailable,code:'INVALID_FORMAT',message:'Enter the 12-digit bank UTR or RRN from the receipt.'};
    if (['verified','manual_verified'].includes(payment.payment_status)) {
      return payment.utr === reference ? {ok:true,status:payment.payment_status,utr:reference} : unavailable;
    }
    const credit = await this.store.findBankEmailByUtr(reference);
    if (!credit) {
      const saved = await this.store.recordReferenceForReview(payment.order_id,reference,'Waiting for bank notification for submitted reference');
      return saved ? {ok:false,status:'manual_review',code:'WAITING_FOR_CREDIT',
        message:'Reference saved. We will check it again when the bank notification arrives.'} : unavailable;
    }
    const rejection = receiverProblem(payment,credit) ||
      (credit.amount_paise !== payment.expected_amount_paise && 'Credited amount mismatch') ||
      (credit.order_ref && credit.order_ref !== payment.intent_reference && credit.order_ref !== payment.order_id && 'Different bank order reference') ||
      (await this.store.isClaimedByAnotherOrder(payment.order_id,reference) && 'Reference already used');
    if (rejection) {
      await this.store.logAttempt({orderId:payment.order_id,utr:reference,status:'claim_rejected',reason:rejection,ip});
      return {...unavailable,message:'This reference could not be accepted for this order. Check your UPI receipt or contact support with your order ID.'};
    }

    if (credit.order_ref && [payment.order_id,payment.intent_reference].includes(credit.order_ref) && !bankEvidenceProblem(payment,credit) && Date.parse(payment.expires_at) > Date.now()) {
      return this._matchAgainstBankEmails(payment,reference,ip);
    }
    // A customer-supplied reference can identify a deposit without identifying its owner.
    const reason = credit.tx_timestamp && (Date.parse(credit.tx_timestamp) < Date.parse(payment.created_at) ||
      Date.parse(credit.tx_timestamp) > Date.parse(payment.expires_at))
      ? 'Transaction outside the order payment window'
      : 'Customer reference matches bank credit. Independent order-to-credit evidence required.';
    const saved = await this.store.recordReferenceForReview(payment.order_id,reference,reason);
    if (!saved) return unavailable;
    return {ok:false,status:'manual_review',message:'Reference recorded for review. Keep your UPI receipt and order ID. Please do not pay again.'};
  }

  async verifySubmission({ orderId, paymentToken, utr, ip = '' }) {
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
      return {ok:false,status:'expired',message:PAYMENT_MESSAGES.expired};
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

    let sync;
    try {
      sync = await this.syncFn(this.store, this.dataDir);
    } catch (err) {
      sync = {temporary:true};
    }

    const res = await this._matchAgainstBankEmails(payment, normUtr, ip);
    if (res.status === 'awaiting_confirmation' && (sync?.temporary || sync?.connected === false)) return {ok:false,status:'temporary_issue',message:'Verification temporarily unavailable. Please do not pay again.'};
    return res;
  }

  /**
   * Automatic Gmail verification without requiring customer to enter UTR.
   */
  async checkAutoPayment({ orderId, paymentToken, ip = '' }, loadedPayment) {
    const cleanOrderId = String(orderId || '').trim();
    const payment = loadedPayment?.order_id === cleanOrderId ? loadedPayment : await this.store.getPayment(cleanOrderId);
    if (!payment) {
      return { ok: false, status: 'failed', message: PAYMENT_MESSAGES.invalid_reference, code: 'ORDER_NOT_FOUND' };
    }
    if (!paymentToken || payment.payment_token !== paymentToken) {
      return { ok: false, status: 'failed', message: 'Unauthorized payment session.', code: 'INVALID_TOKEN' };
    }
    if (payment.payment_status === 'verified' || payment.payment_status === 'manual_verified') {
      return { ok: true, status: payment.payment_status, message: PAYMENT_MESSAGES.verified, utr: payment.utr };
    }
    if (payment.payment_status === 'manual_review' && /^\d{12}$/.test(payment.utr || '')) {
      if (payment.verification_failure_reason === 'Waiting for bank notification for submitted reference') {
        try { await this.syncFn(this.store,this.dataDir); } catch { /* Stored evidence remains available. */ }
      }
      return this.submitCustomerReference({orderId:cleanOrderId,paymentToken,utr:payment.utr,ip});
    }
    if (Date.parse(payment.expires_at) < Date.now()) {
      const late = await this.store.findUnclaimedBankEmailForOrder({orderId:cleanOrderId,expectedPaise:payment.expected_amount_paise,
        createdAt:payment.created_at,expiresAt:payment.expires_at,intentReference:payment.intent_reference});
      if (late.email || late.ambiguous) {
        if (payment.payment_status !== 'manual_review') await this.store.updatePaymentFields(cleanOrderId,
          {payment_status:'manual_review',verification_failure_reason:'Credit found for expired session; check independent order evidence'});
        return {ok:false,status:'manual_review',message:PAYMENT_MESSAGES.manual_review};
      }
      if (payment.payment_status === 'manual_review') {
        return {ok:false,status:'manual_review',message:PAYMENT_MESSAGES.manual_review};
      }
      await this.store.updatePaymentFields(cleanOrderId, {
        payment_status: 'expired',
        verification_failure_reason: 'Payment window expired',
      });
      return { ok:false,status:'expired',message:PAYMENT_MESSAGES.expired };
    }

    if (payment.utr) {
      return this.verifySubmission({ orderId: cleanOrderId, paymentToken, utr: payment.utr, ip, scheduleRetry: false });
    }

    const lookup = () => this.store.findUnclaimedBankEmailForOrder({
      orderId:cleanOrderId,expectedPaise:payment.expected_amount_paise,
      createdAt:payment.created_at,expiresAt:payment.expires_at,intentReference:payment.intent_reference
    });
    const started = Date.now();
    let match = await lookup();
    console.info('[UPI matching]',{lookupMs:Date.now()-started,correlated:Boolean(match.email)});
    let syncStatus = {};
    if (!match.email) {
      try {
        syncStatus = await this.syncFn(this.store,this.dataDir,{poll:true});
        if (syncStatus.synced || syncStatus.diagnostics?.updated) match = await lookup();
      } catch { syncStatus = {temporary:true}; }
    }
    if (match.ambiguous) {
      // Keep polling for a later credit carrying the exact order reference.
      const reason = match.reason || 'Matching credit requires independent order evidence';
      if (payment.verification_failure_reason !== reason) await this.store.updatePaymentFields(cleanOrderId,{payment_status:'manual_review',verification_failure_reason:reason});
      return {ok:false,status:'manual_review',message:PAYMENT_MESSAGES.manual_review};
    }

    if (!match.email) {
      if (syncStatus.temporary || syncStatus.connected === false) return { ok:false, status:'temporary_issue', message:'Verification is temporarily unavailable. Please do not pay again.' };
      return {
        ok: false,
        status: 'awaiting_confirmation',
        gmailConnected: Boolean(syncStatus.connected),
        message: PAYMENT_MESSAGES.awaiting_confirmation,
      };
    }

    return this._matchAgainstBankEmails(payment, match.email.utr, ip, null, match.amount_policy === true);
  }

  async _matchAgainstBankEmails(payment, normUtr, ip = '', manual = null, amountPolicy = false) {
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

    const reason = amountPolicy ? receiverProblem(payment,emailRecord) : bankEvidenceProblem(payment, emailRecord);
    if (reason) {
      await this.store.updatePaymentFields(payment.order_id, {
        utr: normUtr,
        payment_status: 'manual_review',
        verification_failure_reason: reason,
      });
      await this.store.logAttempt({
        orderId: payment.order_id,
        utr: normUtr,
        status: 'manual_review',
        reason,
        expectedPaise: payment.expected_amount_paise,
        receivedPaise: emailRecord.amount_paise,
        ip,
      });
      return {
        ok: false,
        status: 'manual_review',
        message: PAYMENT_MESSAGES.manual_review,
      };
    }

    // Validate transaction timestamp within permitted window (created_at - 2m to expires_at + 5m)
    if (emailRecord.tx_timestamp) {
      const txMs = Date.parse(emailRecord.tx_timestamp);
      const minMs = Date.parse(payment.created_at);
      const maxMs = Date.parse(payment.expires_at);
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

    if (await this.store.isClaimedByAnotherOrder(payment.order_id,normUtr)) {
      await this.store.logAttempt({orderId:payment.order_id,utr:normUtr,status:'duplicate_utr',reason:'Credit already claimed',actor:manual || 'gmail_verifier',ip});
      return {ok:false,status:'duplicate_utr',message:PAYMENT_MESSAGES.invalid_reference};
    }
    if (!amountPolicy && (!manual || emailRecord.order_ref) && !(emailRecord.order_ref && [payment.order_id,payment.intent_reference].includes(emailRecord.order_ref))) {
      await this.store.updatePaymentFields(payment.order_id,{payment_status:'manual_review',verification_failure_reason:'Bank reference does not identify this order'});
      return {ok:false,status:'manual_review',message:PAYMENT_MESSAGES.manual_review};
    }
    // Atomic verification (checks duplicate UTR + exact paise amount)
    const settlementStarted = performance.now();
    const atomic = await this.store.verifyAtomic({
      orderId: payment.order_id,
      utr: normUtr,
      receivedPaise: emailRecord.amount_paise,
      gmailMessageId: emailRecord.gmail_message_id,
      bankTxRef: emailRecord.bank_name,
      txTimestamp: emailRecord.tx_timestamp,
      method: manual ? 'manual_admin' : 'gmail_api',
      actor: manual || 'gmail_verifier',
    });

    const ingested = Date.parse(emailRecord.processed_at);
    console.info('[UPI settlement]',{rpcMs:Math.round(performance.now()-settlementStarted),
      ...(atomic.ok && Number.isFinite(ingested) ? {sinceIngestMs:Date.now()-ingested} : {}),code:atomic.code});
    if (!atomic.ok) {
      if (atomic.code === 'STOCK_REVIEW') return {ok:false,status:'manual_review',message:PAYMENT_MESSAGES.manual_review};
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

  async adminManualApprove({ orderId, utr, bankTxRef, receivedRupees, confirmedBankCredit, note, adminEmail }) {
    if (!confirmedBankCredit) {
      throw new Error('Independent bank credit confirmation checkbox is required.');
    }
    if (!note || String(note).trim().length < 4) {
      throw new Error('Administrator audit note is required.');
    }
    const payment = await this.store.getPayment(orderId);
    if (!payment) throw new Error('Payment record not found');

    const reference = String(utr || '').trim().toUpperCase();
    if (!isValidUtrFormat(reference) || !adminEmail) throw new Error('Administrator and valid bank reference required');
    if (!await this.store.findBankEmailByUtr(reference)) throw new Error('Authenticated bank credit evidence required');
    return this._matchAgainstBankEmails(payment, reference, '', adminEmail + ' / ' + String(note).trim().slice(0,300));
  }
}
