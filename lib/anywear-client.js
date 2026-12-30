const base = 'https://api.anywear.studio/live/';
export async function anywear(path, body) {
  const key = process.env.ANYWEAR_API_KEY;
  if (!key) throw Error('disabled');
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { Authorization: key, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) {
    const code =
      data.reason === 'CreditInsufficient'
        ? data.metadata?.settling
          ? 'settling'
          : 'credits'
        : { 401: 'key', 429: 'busy', 400: 'reference' }[response.status] || 'provider';
    throw Object.assign(Error(code), {
      rejected: [400, 401, 413, 429].includes(response.status),
      retry:
        code === 'settling' ? Math.min(300, Math.max(1, Number(data.metadata.retry_after) || 30)) : undefined,
    });
  }
  return data;
}

export const createLive = (image_url, resolution) =>
  anywear('s_editing/realtime', {
    image_url,
    editing_type: 'virtual_tryon',
    resolution,
    managed_rtc: { provider: 'artc', enable_recording: false },
  });
export async function settlement(id) {
  const { live } = await anywear('v1/lives/' + encodeURIComponent(id));
  if (live?.id !== id) throw Error('provider');
  const patch = { updated_at: new Date().toISOString() };
  if (
    live.status !== 'ended' ||
    ![live.credits_cost, live.billed_seconds].every((n) => Number.isInteger(n) && n >= 0)
  )
    return patch;
  return {
    ...patch,
    status: 'ended',
    started_at: live.start_time,
    ended_at: live.end_time,
    reserved: 0,
    credits_used: live.credits_cost,
    billed_seconds: live.billed_seconds,
    close_reason: [
      'user_end',
      'timeout',
      'client_reconnect_timeout',
      'audit_violation',
      'render_internal_error',
    ].includes(live.close_reason)
      ? live.close_reason
      : 'other',
  };
}
