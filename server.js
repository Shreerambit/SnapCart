import { configurePublicClient } from './lib/public-client.js';
import { marketplaceReviews } from './lib/local-meesho-reviews.js';
import { staffPreview } from './lib/local-staff-reviews.js';
import { receiveSupport } from './lib/local-support.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {rtcAsset} from './lib/tryon-assets.js';
import { tryon } from './lib/tryon-router.js';
import { createUpiContext, handleUpiApiRequest, sendJson } from './lib/upi-router.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 4000);
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const upiCtx = createUpiContext({ dataDir: path.join(__dirname, '.data') });

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(__dirname, safePath);
  const base = path.basename(fullPath);

  if (
    !/^(?:\/(?:assets|js)\/(?!.*(?:\.\.|\\\\))[^?]+|\/(?:index\.html|admin\.html|admin\.js|supabase\.js|script\.js|sw\.js|style\.css|robots\.txt|sitemap\.xml))$/.test(rel) ||
    !fullPath.startsWith(__dirname) ||
    fullPath.includes(`${path.sep}youpi-pg${path.sep}`) ||
    fullPath.includes(`${path.sep}.data${path.sep}`) ||
    fullPath.includes(`${path.sep}lib${path.sep}`) ||
    fullPath.includes(`${path.sep}api${path.sep}`) ||
    fullPath.includes(`${path.sep}tests${path.sep}`) ||
    base.startsWith('.env')
  ) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  if (rel === '/supabase.js') {
    try {
      const client = configurePublicClient(fs.readFileSync(fullPath,'utf8'));
      res.writeHead(200, {'Content-Type': MIME_TYPES['.js'], 'Cache-Control':'no-store'});
      res.end(client);
    } catch { sendJson(res,503,{error:'Public store configuration unavailable'}); }
    return;
  }
  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(fullPath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);
  res.setHeader('Permissions-Policy','camera=(self), microphone=()');
  res.setHeader('Content-Security-Policy', "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; worker-src 'self' blob:");
  const sdk=rtcAsset(pathname);
  if(sdk){res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-cache'});return res.end(sdk)}
  if (await tryon(req,res,pathname)) return;

  if (pathname === '/api/meesho-reviews') return marketplaceReviews(req,res,url,path.join(__dirname,'.data','meesho-reviews'));
  if (pathname === '/api/staff-review') return staffPreview(req,res,url,path.join(__dirname,'.data','staff-reviews'));
  if (pathname === '/api/support') return receiveSupport(req,res);
  if (pathname.startsWith('/api/')) {
    const handled = await handleUpiApiRequest(req, res, pathname, url, upiCtx);
    if (!handled) sendJson(res, 404, { error: 'API route not found' });
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, () => {
  console.log(`SnapCart server running at ${PUBLIC_BASE_URL}`);
});
