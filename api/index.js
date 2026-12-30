import { tryon } from '../lib/tryon-router.js';
import { createUpiContext, handleUpiApiRequest, sendJson } from '../lib/upi-router.js';

const ctx = createUpiContext();

export default async function handler(req, res) {
  const url = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);
  if (await tryon(req,res,pathname)) return;
  const handled = await handleUpiApiRequest(req, res, pathname, url, ctx);
  if (!handled) {
    sendJson(res, 404, { error: 'API route not found' });
  }
}
