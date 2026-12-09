import { createUpiContext, handleUpiApiRequest, sendJson } from '../lib/upi-router.js';

const ctx = createUpiContext({
  dataDir: '/tmp/snapcart-data',
});

export default async function handler(req, res) {
  const url = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);
  const handled = await handleUpiApiRequest(req, res, pathname, url, ctx);
  if (!handled) {
    sendJson(res, 404, { error: 'API route not found' });
  }
}
