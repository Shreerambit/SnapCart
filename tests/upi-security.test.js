import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseBankEmail } from '../lib/bank-email-parser.js';
import { UpiStore } from '../lib/upi-store.js';
import { UpiVerifier } from '../lib/upi-verifier.js';

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcart-upi-test-'));
  const store = new UpiStore({ local: true, dataDir: dir, filePath: path.join(dir, 'store.json'), supabaseUrl: '', serviceRoleKey: '' });
  return { dir, store };
}

function makeGmailMessage({
  id = 'msg-1',
  from = 'HDFC Bank <alerts@hdfcbank.net>',
  subject = 'Credit Alert: Rs. 500.00 credited to your account',
  body = 'Dear Customer, Rs. 500.00 is credited to your account via UPI/CR/412345678901 to 6364541826-2@ibl.',
  html = '',
  auth = 'mx.google.com; spf=pass; dkim=pass; dmarc=pass header.from=hdfcbank.net',
  internalDate = String(Date.now()),
  extraHeaders = [],
}) {
  const orderRefs = {'gmail-1001':'SC-1001','gmail-1003':'SC-1003','gmail-1004':'SC-1004A','gmail-1005':'SC-1005A','gmail-1007':'SC-1007','g12a':'SC-1012A','g12b':'SC-1012B'};
  const metadata = ' Transaction time: ' + new Date(Number(internalDate)).toISOString() + ' ' + (orderRefs[id] || '');
  if (body) body += metadata;
  if (html) html += metadata;
  const parts = [];
  if (body) {
    parts.push({ mimeType: 'text/plain', body: { data: Buffer.from(body).toString('base64url') } });
  }
  if (html) {
    parts.push({ mimeType: 'text/html', body: { data: Buffer.from(html).toString('base64url') } });
  }
  return {
    id,
    internalDate,
    payload: {
      headers: [
        { name: 'From', value: from },
        { name: 'Subject', value: subject },
        { name: 'Authentication-Results', value: auth },
        ...extraHeaders,
      ],
      parts,
    },
  };
}

test('1. Genuine payment with correct UTR & HTML/plain email passes verification', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 0 }) });
  const intent = await verifier.createIntent({ orderId: 'SC-1001', amountRupees: 500 });

  const email = makeGmailMessage({
    id: 'gmail-1001',
    html: '<p>Amount <b>INR 500.00</b> credited to 6364541826-2@ibl. UPI Ref: <strong>412345678901</strong></p>',
    body: '',
  });
  const parsed = parseBankEmail(email);
  assert.equal(parsed.valid, true);
  await store.saveBankEmail(parsed.parsed);

  const res = await verifier.verifySubmission({
    orderId: 'SC-1001',
    paymentToken: intent.payment_token,
    utr: '412345678901',
    scheduleRetry: false,
  });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'verified');
});

test('2. Random or fake UTR is rejected and never confirms order', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 0 }) });
  const intent = await verifier.createIntent({ orderId: 'SC-1002', amountRupees: 499 });

  const res = await verifier.verifySubmission({
    orderId: 'SC-1002',
    paymentToken: intent.payment_token,
    utr: '999999999999',
    scheduleRetry: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'awaiting_confirmation');
  const saved = await store.getPayment('SC-1002');
  assert.notEqual(saved.payment_status, 'verified');
});

test('3. Correct UTR with incorrect amount is rejected (amount_mismatch)', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 0 }) });
  const intent = await verifier.createIntent({ orderId: 'SC-1003', amountRupees: 500 });

  const parsed = parseBankEmail(makeGmailMessage({
    id: 'gmail-1003',
    body: 'Rs. 100.00 credited to 6364541826-2@ibl. UTR: 412345678903',
  }));
  await store.saveBankEmail(parsed.parsed);

  const res = await verifier.verifySubmission({
    orderId: 'SC-1003',
    paymentToken: intent.payment_token,
    utr: '412345678903',
    scheduleRetry: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'amount_mismatch');
});

test('4. Reused UTR cannot confirm a second order', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 0 }) });
  const i1 = await verifier.createIntent({ orderId: 'SC-1004A', amountRupees: 500 });
  const i2 = await verifier.createIntent({ orderId: 'SC-1004B', amountRupees: 500 });

  const parsed = parseBankEmail(makeGmailMessage({
    id: 'gmail-1004',
    body: 'Rs. 500.00 credited to 6364541826-2@ibl. UTR: 412345678904',
  }));
  await store.saveBankEmail(parsed.parsed);

  const r1 = await verifier.verifySubmission({ orderId: 'SC-1004A', paymentToken: i1.payment_token, utr: '412345678904', scheduleRetry: false });
  const r2 = await verifier.verifySubmission({ orderId: 'SC-1004B', paymentToken: i2.payment_token, utr: '412345678904', scheduleRetry: false });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, false);
  assert.equal(r2.status, 'duplicate_utr');
});

test('5. Simultaneous duplicate UTR submissions only allow one order to verify', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 0 }) });
  const i1 = await verifier.createIntent({ orderId: 'SC-1005A', amountRupees: 500 });
  const i2 = await verifier.createIntent({ orderId: 'SC-1005B', amountRupees: 500 });

  const parsed = parseBankEmail(makeGmailMessage({
    id: 'gmail-1005',
    body: 'Rs. 500.00 credited to 6364541826-2@ibl. UTR: 412345678905',
  }));
  await store.saveBankEmail(parsed.parsed);

  const [r1, r2] = await Promise.all([
    verifier.verifySubmission({ orderId: 'SC-1005A', paymentToken: i1.payment_token, utr: '412345678905', scheduleRetry: false }),
    verifier.verifySubmission({ orderId: 'SC-1005B', paymentToken: i2.payment_token, utr: '412345678905', scheduleRetry: false }),
  ]);
  assert.equal([r1.ok, r2.ok].filter(Boolean).length, 1);
});

test('6. Fake bank email (untrusted sender, forwarded, SPF fail) is rejected', () => {
  const untrusted = parseBankEmail(makeGmailMessage({ from: 'scammer@gmail.com' }));
  assert.equal(untrusted.valid, false);

  const forwarded = parseBankEmail(makeGmailMessage({ subject: 'Fwd: Rs. 500.00 credited' }));
  assert.equal(forwarded.valid, false);

  const spfFail = parseBankEmail(makeGmailMessage({ auth: 'mx.google.com; spf=fail' }));
  assert.equal(spfFail.valid, false);
});

test('7. Delayed bank confirmation email verifies on subsequent sync', async () => {
  const { dir, store } = makeTempEnv();
  let emailArrived = false;
  const verifier = new UpiVerifier({
    store,
    dataDir: dir,
    syncFn: async (s) => {
      if (emailArrived) {
        const parsed = parseBankEmail(makeGmailMessage({
          id: 'gmail-1007',
          body: 'Rs. 500.00 credited to 6364541826-2@ibl. UTR: 412345678907',
        }));
        await s.saveBankEmail(parsed.parsed);
      }
      return { synced: emailArrived ? 1 : 0 };
    },
  });

  const intent = await verifier.createIntent({ orderId: 'SC-1007', amountRupees: 500 });
  const first = await verifier.verifySubmission({ orderId: 'SC-1007', paymentToken: intent.payment_token, utr: '412345678907', scheduleRetry: false });
  assert.equal(first.status, 'awaiting_confirmation');

  emailArrived = true;
  const second = await verifier.verifySubmission({ orderId: 'SC-1007', paymentToken: intent.payment_token, utr: '412345678907', scheduleRetry: false });
  assert.equal(second.ok, true);
  assert.equal(second.status, 'verified');
});

test('8. Failed UPI transaction or debit email is ignored', () => {
  const failed = parseBankEmail(makeGmailMessage({ body: 'Your UPI transaction of Rs. 500.00 has failed. UTR: 412345678908' }));
  assert.equal(failed.valid, false);

  const debit = parseBankEmail(makeGmailMessage({ body: 'Rs. 500.00 debited from your account. UTR: 412345678908' }));
  assert.equal(debit.valid, false);
});

test('9. Payment made to wrong receiving account is held for manual review', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 0 }) });
  const intent = await verifier.createIntent({ orderId: 'SC-1009', amountRupees: 500 });

  const parsed = parseBankEmail(makeGmailMessage({
    id: 'gmail-1009',
    body: 'Rs. 500.00 credited to attacker@okaxis. UTR: 412345678909',
  }));
  await store.saveBankEmail(parsed.parsed);

  const res = await verifier.verifySubmission({ orderId: 'SC-1009', paymentToken: intent.payment_token, utr: '412345678909', scheduleRetry: false });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'manual_review');
});

test('10. Unauthorized payment status modification (wrong token) is blocked', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 0 }) });
  await verifier.createIntent({ orderId: 'SC-1010', amountRupees: 500 });

  const res = await verifier.verifySubmission({
    orderId: 'SC-1010',
    paymentToken: 'forged-token',
    utr: '412345678910',
    scheduleRetry: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INVALID_TOKEN');
});

test('11. Gmail API connection failure keeps payment pending without crashing', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({
    store,
    dataDir: dir,
    syncFn: async () => { throw new Error('Gmail API 503'); },
  });
  const intent = await verifier.createIntent({ orderId: 'SC-1011', amountRupees: 500 });

  const res = await verifier.verifySubmission({
    orderId: 'SC-1011',
    paymentToken: intent.payment_token,
    utr: '412345678911',
    scheduleRetry: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'temporary_issue');
});

test('12. Multiple customers paying identical amounts only verify their own matching UTR', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 0 }) });
  const c1 = await verifier.createIntent({ orderId: 'SC-1012A', amountRupees: 499 });
  const c2 = await verifier.createIntent({ orderId: 'SC-1012B', amountRupees: 499 });

  await store.saveBankEmail(parseBankEmail(makeGmailMessage({ id: 'g12a', body: 'Rs. 499.00 credited to 6364541826-2@ibl. UTR: 412345678912' })).parsed);
  await store.saveBankEmail(parseBankEmail(makeGmailMessage({ id: 'g12b', body: 'Rs. 499.00 credited to 6364541826-2@ibl. UTR: 412345678913' })).parsed);

  const r1 = await verifier.verifySubmission({ orderId: 'SC-1012A', paymentToken: c1.payment_token, utr: '412345678912', scheduleRetry: false });
  const r2 = await verifier.verifySubmission({ orderId: 'SC-1012B', paymentToken: c2.payment_token, utr: '412345678913', scheduleRetry: false });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
});

test('13. Payment received after order expiry is rejected', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 0 }) });
  const intent = await verifier.createIntent({ orderId: 'SC-1013', amountRupees: 500 });
  await store.updatePaymentFields('SC-1013', { expires_at: new Date(Date.now() - 60_000).toISOString() });

  const res = await verifier.verifySubmission({
    orderId: 'SC-1013',
    paymentToken: intent.payment_token,
    utr: '412345678914',
    scheduleRetry: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'expired');
});

test('14. Auto-verification via Gmail works WITHOUT customer entering UTR', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 1, connected: true }) });
  const intent = await verifier.createIntent({ orderId: 'SC-1014', amountRupees: 1 });

  await store.saveBankEmail(parseBankEmail(makeGmailMessage({
    id: 'gmail-1014',
    body: 'Rs. 1.00 credited to 6364541826-2@ibl. Order SC-1014 UTR: 412345678915',
  })).parsed);

  const res = await verifier.checkAutoPayment({ orderId: 'SC-1014', paymentToken: intent.payment_token });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'verified');
});

test('15. Auto-verification without UTR does NOT guess when two orders have identical amount', async () => {
  const { dir, store } = makeTempEnv();
  const verifier = new UpiVerifier({ store, dataDir: dir, syncFn: async () => ({ synced: 1, connected: true }) });
  const i1 = await verifier.createIntent({ orderId: 'SC-1015A', amountRupees: 499 });
  await verifier.createIntent({ orderId: 'SC-1015B', amountRupees: 499 });

  await store.saveBankEmail(parseBankEmail(makeGmailMessage({
    id: 'gmail-1015',
    body: 'Rs. 499.00 credited to 6364541826-2@ibl. UTR: 412345678916',
  })).parsed);

  const res = await verifier.checkAutoPayment({ orderId: 'SC-1015A', paymentToken: i1.payment_token });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'manual_review');
});
