import {createPublicKey,verify} from 'node:crypto';
import {getValidAccessToken} from './gmail-oauth.js';

let cachedKeys = [];
let expiresAt = 0;

export async function authorizedPush(header, audience, serviceAccount) {
  if (!audience || !serviceAccount || !header?.startsWith('Bearer ') || header.length > 16384) return false;
  try {
    const parts = header.slice(7).split('.');
    if (parts.length !== 3) return false;
    const [meta,claims] = parts.slice(0,2).map(value=>JSON.parse(Buffer.from(value,'base64url')));
    const now = Date.now()/1000;
    if (meta.alg !== 'RS256' || !meta.kid || claims.aud !== audience ||
        !['accounts.google.com','https://accounts.google.com'].includes(claims.iss) ||
        claims.email !== serviceAccount || claims.email_verified !== true ||
        !Number.isFinite(claims.exp) || !Number.isFinite(claims.iat) ||
        claims.exp <= now || claims.iat > now + 60) return false;
    if (expiresAt <= now) {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/certs',{signal:AbortSignal.timeout(4000)});
      if (!res.ok) return false;
      cachedKeys = (await res.json()).keys;
      expiresAt = now + 300;
    }
    const key = cachedKeys.find(k=>k.kid === meta.kid && k.kty === 'RSA' && k.use === 'sig');
    return !!key && verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),
      createPublicKey({key,format:'jwk'}),Buffer.from(parts[2],'base64url'));
  } catch { return false; }
}

export async function renewBankWatch(store,dataDir,topicName) {
  const auth = await getValidAccessToken(store,dataDir);
  if (!auth) throw new Error('Gmail authorization required');
  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/watch',{
    method:'POST',signal:AbortSignal.timeout(5000),headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},
    body:JSON.stringify({topicName})
  });
  if (!response.ok) throw new Error('Gmail watch renewal HTTP '+response.status);
  const result = await response.json();
  return {expiresAt:new Date(Number(result.expiration)).toISOString()};
}
