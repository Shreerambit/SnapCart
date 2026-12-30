import { createHmac } from 'node:crypto';
import { readJsonBody, sendJson } from './upi-router.js';
import { createLive, settlement } from './anywear-client.js';

const env = process.env;
const idPattern = /^[\w-]{1,100}$/;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const categories = [
  'shirt',
  'tshirt',
  'top',
  'hoodie',
  'jacket',
  'sweatshirt',
  'kurti',
  'dress',
  'traditional',
  'saree',
];
export function policy(
  input = {
    enabled: false,
    seconds: Number(env.TRYON_SESSION_SECONDS || 15),
    limit: Number(env.TRYON_MAX_SESSIONS_PER_DAY || 2),
    budget: Number(env.TRYON_DAILY_CREDIT_BUDGET || 0),
    login: env.TRYON_REQUIRE_LOGIN !== 'false',
    quality: env.TRYON_DEFAULT_RESOLUTION || '540p',
    categories: ['shirt', 'tshirt', 'top'],
  },
) {
  const { enabled, seconds, limit, budget, login, quality, categories: list } = input;
  if (
    typeof enabled !== 'boolean' ||
    typeof login !== 'boolean' ||
    !['540p', '720p'].includes(quality) ||
    !Array.isArray(list) ||
    list.some((c) => !categories.includes(c)) ||
    ![
      [seconds, 10, 120],
      [limit, 1, 100],
      [budget, enabled ? 120 : 0, 1000000],
    ].every(([v, min, max]) => Number.isInteger(v) && v >= min && v <= max)
  )
    throw Error('settings');
  return { enabled, seconds, limit, budget, login, quality, categories: list };
}
function image(src) {
  if (typeof src !== 'string' || !src || src.length > 2048) return;
  try {
    const site = new URL(env.PUBLIC_BASE_URL);
    const u = new URL(src, site.origin);
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !/[.](png|jpe?g|webp)$/i.test(u.pathname)
    )
      return;
    if (
      (u.origin === site.origin && u.pathname.startsWith('/assets/')) ||
      (u.origin === new URL(env.SUPABASE_URL).origin &&
        u.pathname.startsWith('/storage/v1/object/public/tryon/')) ||
      (env.TRYON_IMAGE_ORIGINS || '').split(',').includes(u.origin)
    )
      return u.href;
  } catch {}
}
export function garments(p, settings) {
  const f = p.flags?.tryOn;
  if (
    !settings.enabled ||
    !p.active ||
    !(p.stock > 0 && p.price > 0) ||
    !idPattern.test(p.id) ||
    f?.enabled !== true ||
    f.approved !== true ||
    !settings.categories.includes(f.category) ||
    !/\b(shirts?|t-?shirts?|tops?|hoodies?|jackets?|sweatshirts?|kurtis?|kurtas?|dresses|dress|sarees?|traditional|clothing|apparel)\b/i.test(
      p.category,
    )
  )
    return [];
  const list = Array.isArray(p.variants) && p.variants.length ? p.variants : [''];
  return list.flatMap((v) => {
    const id = typeof v === 'string' ? v : v?.id;
    if (typeof id !== 'string' || id.length > 60 || v?.available === false || v?.stock === 0) return [];
    const opt = f.references?.find?.((r) => r.id === id);
    const url = image(opt?.src);
    return url
      ? [
          {
            product: p.id,
            variant: id,
            url,
            colour: v?.color || v?.colour || id || p.specs?.Colour || p.specs?.Color || '',
            hex: opt.hex,
            sizes: v?.sizes ?? p.flags.sizes,
            chart: image(f.chart),
            stock: Math.min(p.stock, v?.stock ?? p.stock),
            price: Number(p.price),
          },
        ]
      : [];
  });
}
async function db(path, body, method = body ? 'POST' : 'GET') {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(new URL('/rest/v1/' + path, env.SUPABASE_URL), {
    method,
    signal: AbortSignal.timeout(5000),
    headers: {
      apikey: key,
      ...(key.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + key }),
      'Content-Type': 'application/json',
      Prefer: 'return=representation,resolution=merge-duplicates',
    },
    body: body && JSON.stringify(body),
  });
  if (!r.ok) throw Error('database');
  return r.json();
}
async function user(req) {
  if (!req.headers.authorization) return null;
  const r = await fetch(new URL('/auth/v1/user', env.SUPABASE_URL), {
    signal: AbortSignal.timeout(4000),
    headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: req.headers.authorization },
  });
  if (!r.ok) throw Error('login');
  const u = await r.json();
  if (!uuid.test(u.id) || u.is_anonymous) throw Error('login');
  return u;
}
const patch = (id, data) => db('tryon_sessions?id=eq.' + id + '&reserved=gt.0', data, 'PATCH');
async function reconcile(filter) {
  const rows = await db(
    'tryon_sessions?select=id,provider_id&reserved=gt.0&provider_id=not.is.null&order=updated_at.asc&limit=8&' +
      filter,
  );
  const result = await Promise.allSettled(
    rows.map(async (row) => patch(row.id, await settlement(row.provider_id))),
  );
  return { checked: rows.length, errors: result.filter((x) => x.status === 'rejected').length };
}
const configured = () =>
  Boolean(
    env.TRYON_ENABLED === 'true' &&
      env.TRYON_BUSINESS_APPROVED === 'true' &&
      env.ANYWEAR_API_KEY?.trim() &&
      env.SUPABASE_URL &&
      env.SUPABASE_SERVICE_ROLE_KEY &&
      env.SUPABASE_ANON_KEY &&
      env.PUBLIC_BASE_URL?.startsWith('https://'),
  );
export async function tryon(req, res, path) {
  if (!path.startsWith('/api/tryon/')) return false;
  const op = path.slice('/api/tryon/'.length);
  const send = (status, data) => {
    sendJson(res, status, data);
    return true;
  };
  try {
    if (
      op === 'reconcile' &&
      req.method === 'GET' &&
      env.CRON_SECRET &&
      req.headers.authorization === 'Bearer ' + env.CRON_SECRET
    )
      return send(200, await reconcile('updated_at=lt.' + new Date(Date.now() - 30000).toISOString()));
    if (op === 'catalog' && !configured()) return send(200, { looks: [] });
    const admin = op === 'admin';
    if (req.method !== (op === 'catalog' ? 'GET' : 'POST')) return send(405, { error: 'method' });
    if (
      req.method === 'POST' &&
      (![
        env.PUBLIC_BASE_URL?.replace(/\/$/, ''),
        ...(!env.VERCEL && env.NODE_ENV !== 'production'
          ? ['http://localhost:', 'http://127.0.0.1:'].map((x) => x + (env.PORT || 4000))
          : []),
      ]
        .filter(Boolean)
        .includes(req.headers.origin) ||
        !req.headers['content-type']?.startsWith('application/json'))
    )
      return send(403, { error: 'origin' });
    const staffOnly = env.TRYON_STAFF_ONLY !== 'false';
    const u = op === 'catalog' && !staffOnly ? null : await user(req);
    if (staffOnly && u?.app_metadata?.snapcart_admin !== true) {
      return op === 'catalog' ? send(200, { looks: [] }) : send(403, { error: 'admin' });
    }
    if (admin && u?.app_metadata?.snapcart_admin !== true) return send(403, { error: 'admin' });
    const b = req.method === 'POST' ? await readJsonBody(req, 4096) : {};
    if (admin && b.settings)
      await db('tryon_settings', { id: 1, config: policy(b.settings), updated_at: new Date().toISOString() });
    const cfg = policy((await db('tryon_settings?id=eq.1'))[0]?.config);
    if (admin) {
      if (b.reconcile) await reconcile('updated_at=lt.' + new Date(Date.now() - 15000).toISOString());
      return send(200, {
        settings: cfg,
        staffOnly,
        configured: configured(),
        stats: await db('rpc/tryon_stats', {}),
      });
    }
    const ip = env.VERCEL ? req.headers['x-vercel-forwarded-for'] : req.socket?.remoteAddress;
    const hash = createHmac('sha256', env.SUPABASE_SERVICE_ROLE_KEY)
      .update(String(ip || 'unknown'))
      .digest('hex');
    const actor = u?.id || 'guest-' + hash;
    if (op === 'finish' && uuid.test(b.id) && env.ANYWEAR_API_KEY)
      return send(
        200,
        await reconcile(
          'actor=eq.' +
            actor +
            '&id=eq.' +
            b.id +
            '&updated_at=lt.' +
            new Date(Date.now() - 5000).toISOString(),
        ),
      );
    if (!configured() || !cfg.enabled)
      return op === 'catalog' ? send(200, { looks: [] }) : send(503, { error: 'disabled' });
    if (op !== 'catalog' && cfg.login && !u) throw Error('login');
    if (
      op !== 'catalog' &&
      (typeof b.product !== 'string' || !idPattern.test(b.product) || typeof b.variant !== 'string')
    )
      throw Error('reference');
    const rows = await db(
      'products?active=eq.true&stock=gt.0&select=id,price,stock,category,flags,variants,specs&flags->tryOn->>enabled=eq.true' +
        (op === 'catalog' ? '' : '&id=eq.' + b.product),
    );
    const looks = rows.flatMap((p) => garments(p, cfg));
    if (op === 'catalog')
      return send(200, {
        looks,
        login: cfg.login,
        seconds: cfg.seconds,
        quality: cfg.quality,
        capture: env.TRYON_CAPTURE_ALLOWED === 'true',
      });
    const look = looks.find((x) => x.variant === b.variant);
    if (!look) throw Error('reference');
    if (op === 'check') return send(200, look);
    if (!uuid.test(b.id)) throw Error('reference');
    if (op === 'cart') {
      await db(
        'tryon_sessions?id=eq.' + b.id + '&actor=eq.' + actor + '&provider_id=not.is.null&cart_at=is.null',
        { cart_at: new Date().toISOString(), cart_product: b.product },
        'PATCH',
      );
      return send(200, { ok: true });
    }
    if (op !== 'start' || Object.keys(b).some((k) => !['id', 'product', 'variant', 'hd'].includes(k)))
      throw Error('reference');
    await reconcile('actor=eq.' + actor + '&updated_at=lt.' + new Date(Date.now() - 10000).toISOString());
    const result = await db('rpc/tryon_reserve', {
      rid: b.id,
      who: actor,
      network_hash: hash,
      pid: b.product,
      vid: b.variant,
      policy: cfg,
    });
    if (result !== 'ok') return send(429, { error: result });
    try {
      const { live, rtc, client_secret, render_uid } = await createLive(
        look.url,
        b.hd === true ? cfg.quality : '540p',
      );
      if (typeof live?.id !== 'string' || !idPattern.test(live.id)) throw Error('provider');
      const saved = await patch(b.id, { provider_id: live.id, status: 'waiting' });
      if (
        !saved.length ||
        rtc?.provider !== 'artc' ||
        !rtc.token ||
        !rtc.user_id ||
        !client_secret ||
        !render_uid ||
        !(live.live_duration > 0)
      )
        throw Error('provider');
      return send(200, {
        id: live.id,
        seconds: Math.min(cfg.seconds, live.live_duration),
        client_secret,
        render_uid,
        rtc: { token: rtc.token, user_id: rtc.user_id, provider: rtc.provider },
      });
    } catch (e) {
      await patch(b.id, {
        status: e.rejected ? 'failed' : 'unknown',
        close_reason: e.rejected ? e.message : 'unconfirmed',
        ...(e.rejected ? { reserved: 0 } : {}),
      });
      throw e;
    }
  } catch (e) {
    const error = [
      'login',
      'settings',
      'database',
      'settling',
      'credits',
      'busy',
      'reference',
      'key',
    ].includes(e.message)
      ? e.message
      : 'unavailable';
    return send(error === 'login' ? 401 : 503, { error, retry: e.retry });
  }
}
