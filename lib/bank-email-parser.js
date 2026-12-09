/**
 * Bank Transaction Confirmation Email Parser & Validator
 * Supports plain-text and HTML emails from Indian banks / UPI apps.
 * Only genuine incoming CREDIT notifications pass validation.
 */

export const DEFAULT_TRUSTED_SENDERS = [
  '@hdfcbank.net',
  '@hdfcbank.com',
  '@icicibank.com',
  '@sbi.co.in',
  '@alerts.sbi.co.in',
  '@axisbank.com',
  '@kotak.com',
  '@kotakbank.com',
  '@phonepe.com',
  '@yesbank.in',
  '@indusind.com',
  '@federalbank.co.in',
  '@bobibanking.com',
  '@idfcfirstbank.com',
  '@canarabank.com',
  '@pnb.co.in',
  '@unionbankofindia.bank.in',
];

function decodeBase64Url(data) {
  if (!data) return '';
  const b64 = String(data).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64, 'base64').toString('utf8');
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#8377;|&rsquo;|&#x20b9;/gi, '₹')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function extractEmailBodies(payload) {
  const texts = [];
  const htmls = [];

  function walk(part) {
    if (!part) return;
    const mime = (part.mimeType || '').toLowerCase();
    if (part.body?.data) {
      const decoded = decodeBase64Url(part.body.data);
      if (mime === 'text/plain') texts.push(decoded);
      else if (mime === 'text/html') htmls.push(decoded);
      else if (!part.parts) texts.push(decoded);
    }
    if (Array.isArray(part.parts)) {
      part.parts.forEach(walk);
    }
  }

  walk(payload);
  const plainText = texts.join('\n').trim();
  const htmlText = htmls.map(stripHtml).join('\n').trim();
  const combined = [plainText, htmlText].filter(Boolean).join('\n').trim();
  return { plainText, htmlText, combined };
}

export function parseHeaderMap(headers = []) {
  const map = {};
  for (const h of headers) {
    if (!h?.name) continue;
    map[h.name.toLowerCase()] = String(h.value || '').trim();
  }
  return map;
}

export function extractSenderEmail(fromHeader) {
  const raw = String(fromHeader || '').trim();
  const match = raw.match(/<([^>]+@[^>]+)>/);
  const email = (match ? match[1] : raw).trim().toLowerCase();
  return email;
}

export function isTrustedSender(senderEmail, trustedList = DEFAULT_TRUSTED_SENDERS) {
  if (!senderEmail || !senderEmail.includes('@')) return false;
  const normalized = senderEmail.toLowerCase().trim();
  return trustedList.some((entry) => {
    const t = String(entry || '').toLowerCase().trim();
    if (!t) return false;
    if (t.startsWith('@')) return normalized.endsWith(t);
    return normalized === t;
  });
}

export function detectBankName(senderEmail, text) {
  const combined = `${senderEmail} ${text}`.toLowerCase();
  if (combined.includes('hdfc')) return 'HDFC Bank';
  if (combined.includes('icici')) return 'ICICI Bank';
  if (combined.includes('sbi') || combined.includes('state bank')) return 'SBI';
  if (combined.includes('axis')) return 'Axis Bank';
  if (combined.includes('kotak')) return 'Kotak Mahindra Bank';
  if (combined.includes('yesbank') || combined.includes('yes bank')) return 'YES Bank';
  if (combined.includes('phonepe')) return 'PhonePe';
  if (combined.includes('indusind')) return 'IndusInd Bank';
  if (combined.includes('federal')) return 'Federal Bank';
  if (combined.includes('bob') || combined.includes('baroda')) return 'Bank of Baroda';
  return 'Bank';
}

export function parseAmountPaise(text) {
  const patterns = [
    /(?:rs\.?|inr|₹)\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/i,
    /(?:credited\s+(?:with|by|for)|received\s+(?:rs\.?|inr|₹)?|amount\s*[:\-]?\s*(?:rs\.?|inr|₹)?)\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const cleaned = m[1].replace(/,/g, '');
      const num = Number(cleaned);
      if (Number.isFinite(num) && num > 0) {
        return Math.round(num * 100);
      }
    }
  }
  return null;
}

export function parseUtr(text) {
  const patterns = [
    /(?:utr|upi\s*ref(?:erence)?(?:\s*no\.?|\s*id)?|rrn|ref(?:erence)?\s*(?:no\.?|id|#)|txnid|transaction\s*(?:id|ref(?:erence)?))\s*[:\-#]?\s*([A-Z0-9]{10,24})/i,
    /\bUPI\/(?:CR|P2M|P2A)\/([0-9]{12})\b/i,
    /\b([0-9]{12})\b/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      return m[1].trim().toUpperCase();
    }
  }
  return null;
}

export function parseReceivingAccount(text) {
  const vpa = text.match(/\b([a-z0-9._-]+@[a-z]{2,20})\b/i);
  if (vpa && !vpa[1].includes('.com') && !vpa[1].includes('.net') && !vpa[1].includes('.in')) {
    return vpa[1].toLowerCase();
  }
  const acct = text.match(/(?:a\/c|account|acct)\s*(?:no\.?|ending|xx+|\*+)?\s*[:\-]?\s*([xX*]*[0-9]{3,6})/i);
  if (acct) return acct[1].toUpperCase();
  return '';
}

export function parseOrderRef(text) {
  const m = text.match(/\b(SC-[A-Z0-9-]{4,20})\b/i);
  return m ? m[1].toUpperCase() : '';
}

/**
 * Parses and validates a Gmail message object.
 * Returns { valid: true, parsed: {...} } or { valid: false, reason: string }.
 */
export function parseBankEmail(gmailMessage, options = {}) {
  const trustedSenders = options.trustedSenders || DEFAULT_TRUSTED_SENDERS;
  const headers = parseHeaderMap(gmailMessage?.payload?.headers || []);
  const subject = headers['subject'] || '';
  const fromHeader = headers['from'] || '';
  const senderEmail = extractSenderEmail(fromHeader);
  const authResults = (headers['authentication-results'] || '').toLowerCase();

  // 1. Validate trusted sender
  if (!isTrustedSender(senderEmail, trustedSenders)) {
    return { valid: false, reason: `Untrusted sender: ${senderEmail || 'unknown'}` };
  }

  // 2. Reject forwarded emails
  if (/^(fwd|fw)\s*:/i.test(subject) || headers['x-forwarded-to'] || headers['resent-from']) {
    return { valid: false, reason: 'Forwarded email rejected' };
  }

  // 3. Reject explicit SPF/DKIM/DMARC failures
  if (
    authResults.includes('spf=fail') ||
    authResults.includes('spf=softfail') ||
    authResults.includes('dkim=fail') ||
    authResults.includes('dmarc=fail')
  ) {
    return { valid: false, reason: 'Email authentication (SPF/DKIM/DMARC) failed' };
  }

  const { combined } = extractEmailBodies(gmailMessage?.payload);
  const fullText = `${subject}\n${combined}`.trim();
  if (!fullText) {
    return { valid: false, reason: 'Empty email body' };
  }

  if (/---------- Forwarded message ---------/i.test(fullText)) {
    return { valid: false, reason: 'Forwarded email content rejected' };
  }

  const lower = fullText.toLowerCase();

  // 4. Reject failed/declined/reversed/debit transactions
  const failWords = ['failed', 'declined', 'unsuccessful', 'reversed', 'cancelled', 'canceled', 'refunded'];
  if (failWords.some((w) => lower.includes(w))) {
    return { valid: false, reason: 'Transaction indicates failure/reversal' };
  }

  const debitWords = ['debited', 'withdrawn', 'paid to', 'sent to', 'debit alert', 'spent on'];
  if (debitWords.some((w) => lower.includes(w))) {
    return { valid: false, reason: 'Debit transaction ignored' };
  }

  const creditWords = ['credited', 'received', 'deposited', 'credit alert', 'upi/cr', 'payment received'];
  if (!creditWords.some((w) => lower.includes(w))) {
    return { valid: false, reason: 'Not a bank credit notification' };
  }

  // 5. Extract essential fields (prefer body over subject to avoid misleading subject text)
  const amountPaise = parseAmountPaise(combined) || parseAmountPaise(subject);
  const utr = parseUtr(combined) || parseUtr(subject);
  if (!amountPaise || amountPaise <= 0) {
    return { valid: false, reason: 'Missing or invalid credited amount' };
  }
  if (!utr || utr.length < 10) {
    return { valid: false, reason: 'Missing or invalid UTR reference' };
  }

  const internalMs = Number(gmailMessage?.internalDate);
  const headerDateMs = headers['date'] ? Date.parse(headers['date']) : NaN;
  const txTimestamp = Number.isFinite(internalMs)
    ? new Date(internalMs).toISOString()
    : Number.isFinite(headerDateMs)
      ? new Date(headerDateMs).toISOString()
      : new Date().toISOString();

  const authPassed =
    authResults.includes('spf=pass') ||
    authResults.includes('dkim=pass') ||
    authResults.includes('dmarc=pass');

  return {
    valid: true,
    parsed: {
      gmailMessageId: String(gmailMessage.id || ''),
      senderEmail,
      bankName: detectBankName(senderEmail, fullText),
      utr,
      amountPaise,
      txType: 'CREDIT',
      status: 'SUCCESS',
      txTimestamp,
      receivingAccount: parseReceivingAccount(fullText),
      orderRef: parseOrderRef(fullText),
      authPassed,
      rawSnippet: fullText.slice(0, 300),
    },
  };
}
