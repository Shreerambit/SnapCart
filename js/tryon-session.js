// One control channel per paid live. Never request a new live on transport errors.
export class Live {
  constructor(data, events) {
    this.data = data;
    this.events = events;
    this.conn = crypto.randomUUID();
    this.seq = 0;
    this.attempts = 0;
    this.retries = 0;
    this.open();
  }
  send(type, payload) {
    if (this.closed || this.socket?.readyState !== 1) return false;
    this.socket.send(
      JSON.stringify({ type, payload, seq_id: ++this.seq, live_id: this.data.id, conn_id: this.conn }),
    );
    return true;
  }
  init() {
    this.send(1, { conn_init: { version: 1 } });
    this.ack = this.seq + 1;
  }
  open() {
    if (this.closed) return;
    const query = new URLSearchParams({
      live_id: this.data.id,
      conn_id: this.conn,
      client_secret: this.data.client_secret,
    });
    const ws = (this.socket = new WebSocket('wss://api.anywear.studio/live/ws/live/connect?' + query));
    ws.onopen = () => this.init();
    ws.onmessage = (e) => {
      if (this.closed || this.socket !== ws) return;
      try {
        this.receive(JSON.parse(e.data));
      } catch {
        this.events.end('connection');
      }
    };
    ws.onclose = (e) => {
      if (this.closed) return;
      this.ready = false;
      clearTimeout(this.retry);
      if ([1000, 1008, 1009].includes(e.code) || ++this.attempts > 3) return this.events.end('connection');
      this.events.state('Reconnecting…');
      if (!this.deadline) this.deadline = setTimeout(() => this.events.end('connection'), 18000);
      this.retry = setTimeout(() => {
        try {
          this.open();
        } catch {
          this.events.end('connection');
        }
      }, 500 * this.attempts);
    };
  }
  receive({ type, live_id, conn_id, seq_id, payload = {}, error_code }) {
    if (live_id !== this.data.id || conn_id !== this.conn) return;
    if (type === 6) return this.events.end(payload.hangup?.hangup_reason);
    if (type === 14) return this.events.failed(seq_id - 1);
    if (type !== 2 || seq_id !== this.ack || this.ready) return;
    const a = payload.conn_init_ack;
    if (!a?.success) {
      if ((a?.error_code || payload.error_code || error_code) === 'NOT_READY' && this.retries++ < 6) {
        clearTimeout(this.retry);
        this.retry = setTimeout(() => this.init(), 650);
        return;
      }
      return this.events.end('connection');
    }
    clearTimeout(this.deadline);
    clearTimeout(this.retry);
    this.deadline = null;
    this.ready = true;
    if (this.started) return this.events.state('Connected');
    this.started = true;
    const until = Date.now() + this.data.seconds * 1000;
    const tick = () => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      this.events.time(left);
      if (!left) this.events.end('timeout');
    };
    this.timer = setInterval(tick, 180);
    tick();
    this.events.publish(this.data);
  }
  change(url) {
    return this.ready && this.send(13, { switch_prompt: { prompts: [{ type: 'image', content: url }] } })
      ? this.seq
      : null;
  }
  close() {
    if (this.closed) return;
    try {
      this.send(5, { hangup: { hangup_reason: 'user_end' } });
    } catch {}
    this.closed = true;
    clearTimeout(this.retry);
    clearTimeout(this.deadline);
    clearInterval(this.timer);
    const ws = this.socket;
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
    this.socket = this.data = null;
  }
}
