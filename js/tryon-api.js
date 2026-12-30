export async function request(op, body, signal) {
  const headers = { 'Content-Type': 'application/json' };
  if ((body || location.search.includes('fitPreview=1')) && sb) {
    const token = (await sb.auth.getSession()).data.session?.access_token;
    if (token) headers.Authorization = 'Bearer ' + token;
  }
  const timeout = new AbortController();
  const abort = () => timeout.abort();
  const timer = setTimeout(abort, op === 'start' ? 25000 : 12000);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    const res = await fetch('/api/tryon/' + op, {
      method: body ? 'POST' : 'GET',
      headers,
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: timeout.signal,
      keepalive: op === 'finish',
    });
    const data = await res.json();
    if (!res.ok) throw Object.assign(Error(data.error), { retry: data.retry });
    return data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
