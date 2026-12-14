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
    if (part.filename || /^attachment\b/i.test((part.headers || []).find(h => h.name?.toLowerCase() === 'content-disposition')?.value || '')) return;
    const mime = (part.mimeType || '').toLowerCase().split(';')[0].trim();
    if (part.body?.data && ['text/plain','text/html'].includes(mime)) {
      const decoded = decodeBase64Url(part.body.data);
      if (mime === 'text/plain') texts.push(decoded);
      else if (mime === 'text/html') htmls.push(decoded);

    }
    if ((!mime || mime.startsWith('multipart/')) && Array.isArray(part.parts)) {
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
    map[h.name.toLowerCase()] ??= String(h.value || '').trim();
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
  const money = '(?:rs\\.?|inr|₹)\\s*([0-9]+(?:,[0-9]{2,3})*(?:\\.[0-9]{1,2})?)(?![\\d.,]\\d)';
  const credit = '(?:credited|received|deposited)';
  const patterns = [new RegExp(money + '\\s+(?:is\\s+|was\\s+|has\\s+been\\s+)?(?:successfully\\s+)?' + credit,'ig'),
    new RegExp(credit + '\\s+(?:(?:with|by|for)\\s+)?' + money,'ig')];
  const amounts = new Set();
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      const paise = Math.round(Number(match[1].replace(/,/g,''))*100);
      if (Number.isSafeInteger(paise) && paise > 0) amounts.add(paise);
    }
  }
  if (amounts.size === 1) return [...amounts][0];
  return null;
}

function parseKotakReference(text) {
  const label = /\b(?:UPI\s+(?:transaction\s+)?ref(?:erence)?(?:\s+(?:number|no\.?))?(?:\s*\(RRN\))?|RRN|UTR)\s*[:#-]?\s*(\d{12})(?![\w-])/gi;
  const references = new Set(Array.from(text.matchAll(label), match => match[1]));
  return references.size === 1 ? [...references][0] : null;
}

export function parseUtr(text) {
  const patterns = [
    /\bUPI\s+Reference(?:\s+Number)?(?:\s*\(RRN\))?\s*[:#-]?\s*(\d{12})\b/i,
    /(?:utr|upi\s*ref(?:erence)?(?:\s*no\.?|\s*id)?|rrn|ref(?:erence)?\s*(?:no\.?|id|#)|txnid|transaction\s*(?:id|ref(?:erence)?))\s*[:\-#]?\s*([A-Z0-9]{10,24})/i,
    /\bUPI\/(?:CR|P2M|P2A)\/([0-9]{12})\b/i,

  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      return m[1].trim().toUpperCase();
    }
  }
  return null;
}

function kotakCreditAccount(text) {
  const endings = [...text.matchAll(/\bcredited\s+to\s+your\s+Kotak\s+Bank\s+Account\s+ending\s+[x*]*(\d{4})(?![\w*])/gi)];
  const unique = new Set(endings.map(match => match[1]));
  return unique.size === 1 ? 'kotak-account-ending:' + endings[0][1] : '';
}

export function parseReceivingAccount(text) {
  const vpa = text.match(/(?:credited\s+to|received\s+(?:at|in)|\bto|beneficiary\s*(?:vpa)?\s*:)\s+([a-z0-9._-]+@[a-z]{2,20})(?![a-z0-9]|\.[a-z])/i);
  if (vpa && !vpa[1].includes('.com') && !vpa[1].includes('.net') && !vpa[1].includes('.in')) {
    return vpa[1].toLowerCase();
  }
  const acct = text.match(/(?:a\/c|account|acct)\s*(?:no\.?|ending|xx+|\*+)?\s*[:\-]?\s*([xX*]*[0-9]{3,6})/i);
  if (acct) return acct[1].toUpperCase();
  return '';
}

export function parseOrderRef(text) {
  const references = new Set(text.toUpperCase().match(/\bSC-[A-Z0-9-]{4,20}\b/g) || []);
  if (references.size > 1) return 'AMBIGUOUS';
  return [...references][0] || '';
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
  const gmailResults = (gmailMessage?.payload?.headers || []).filter(h =>
    h.name?.toLowerCase() === 'authentication-results' && /^mx\.google\.com;/i.test(String(h.value || '').trim()));
  if (gmailResults.length !== 1) return {valid:false,reason:'Missing or ambiguous Gmail authentication'};
  const authResults = String(gmailResults[0].value).trim().toLowerCase();

  // 1. Validate trusted sender
  if ((gmailMessage?.payload?.headers || []).filter(h => h.name?.toLowerCase() === 'from').length !== 1 || !isTrustedSender(senderEmail, trustedSenders)) {
    return { valid: false, reason: 'Untrusted sender' };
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

  if (/\b(?:OTP|one[- ]time password)\b/i.test(fullText)) return {valid:false,reason:'OTP notification ignored'};
  const debitWords = ['debited', 'withdrawn', 'paid to', 'sent to', 'debit alert', 'spent on'];
  if (debitWords.some((w) => lower.includes(w))) {
    return { valid: false, reason: 'Debit transaction ignored' };
  }

  const creditWords = ['credited', 'received', 'deposited', 'credit alert', 'upi/cr', 'payment received'];
  if (!creditWords.some((w) => lower.includes(w))) {
    return { valid: false, reason: 'Not a bank credit notification' };
  }

  // 5. Extract essential fields (prefer body over subject to avoid misleading subject text)
  if (/\b(?:pending|payment request|collect request|reversal)\b/i.test(fullText)) return {valid:false,reason:'Unsettled notification'};
  const amountPaise = parseAmountPaise(combined);
  const kotak = senderEmail === 'bankalerts@kotak.bank.in';
  const utr = kotak ? parseKotakReference(combined) : parseUtr(combined);
  if (!amountPaise || amountPaise <= 0) {
    return { valid: false, reason: 'Missing or invalid credited amount' };
  }
  if (!utr || utr.length < 10) {
    return { valid: false, reason: 'Missing or invalid UTR reference' };
  }

  const domain = senderEmail.split('@').pop();
  const verdict = authResults.split(';').find(part => /^\s*dmarc=pass\b/.test(part));
  const aligned = verdict?.match(/\bheader\.from=([a-z0-9.-]+)/)?.[1];
  if (!authResults.startsWith('mx.google.com;') || aligned !== domain || !gmailMessage.id) {
    return { valid:false, reason:'Missing aligned Gmail authentication' };
  }
  // Only use an unambiguous bank transaction time with an explicit UTC offset.
  const time = combined.match(/\b(?:transaction (?:time|date)|tx time)\s*:\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))/i);
  let ms = Date.parse(time?.[1]);
  if (!Number.isFinite(ms)) {
    const date = combined.match(/\b(?:on|transaction (?:date|time)[: ]+)\s*(\d\d)[/-](\d\d)[/-](\d{4})[ ,]+(?:at\s+)?(\d\d):(\d\d)(?::(\d\d))?\s*(?:IST|\+05:30)\b/i);
    if (date) ms = Date.parse(date[3]+'-'+date[2]+'-'+date[1]+'T'+date[4]+':'+date[5]+':'+(date[6] || '00')+'+05:30');
  }
  // A calendar date cannot establish a payment's time within its intent window.
  const day = senderEmail === 'bankalerts@kotak.bank.in' &&
    combined.match(/\baccount\s+ending\s+[\dx*]+\s+on\s+(\d{2})[-/](\d{2})[-/](\d{4}|\d{2})\s+from\b/i);
  let txDate = null;
  if (day) {
    const iso = (day[3].length === 2 ? '20' : '') + day[3] + '-' + day[2] + '-' + day[1];
    const epoch = Date.parse(iso + 'T00:00:00Z');
    if (Number.isFinite(epoch) && new Date(epoch).toISOString().slice(0,10) === iso) txDate = iso;
  }
  const txTimestamp = Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  const labels = [...combined.matchAll(/^[ \t]*merchant (?:transaction )?ref(?:erence)?[ \t]*:[ \t]*([^\r\n]+)$/gim)];
  const values = new Set(labels.map(m=>m[1].trim().toUpperCase()));
  const merchantReference = values.size === 1 && /^SP[A-F0-9]{32}$/.test([...values][0]) ? [...values][0] : (labels.length ? 'AMBIGUOUS' : '');
  const authPassed = true;

  return {
    valid: true,
    parsed: {
      gmailMessageId: String(gmailMessage.id || ''),
      senderEmail,
      bankName: kotak ? 'Kotak Mahindra Bank' : detectBankName(senderEmail, fullText),
      payerName: kotak ? (combined.match(/\bfrom\s+([^\r\n<>]{1,100}?)\s+under\s+(?:UPI|UTR|RRN)\b/i)?.[1]?.trim() || '') : '',
      utr,
      amountPaise,
      txType: 'CREDIT',
      status: 'SUCCESS',
      txTimestamp,
      txDate,
      gmailReceivedAt: /^\d{1,13}$/.test(gmailMessage.internalDate || '') ? new Date(Number(gmailMessage.internalDate)).toISOString() : null,
      receivingAccount: senderEmail === 'bankalerts@kotak.bank.in'
        ? kotakCreditAccount(fullText) : parseReceivingAccount(fullText),
      // The supported Kotak credit template has no merchant-order field. Payer
      // names and free-text remarks can contain arbitrary order-like strings.
      orderRef: merchantReference || (kotak ? '' : parseOrderRef(combined)),
      authPassed,
      rawSnippet: txDate ? 'Bank credit date: ' + txDate : fullText.slice(0, 300),
    },
  };
}
