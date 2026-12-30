import { Live } from './tryon-session.js';
import { camera } from './tryon-camera.js';
import { request } from './tryon-api.js';

const messages = {
  login: 'Sign in to start a live fitting.',
  limit: 'You have used today’s free sessions.',
  budget: 'Live fittings have finished for today.',
  busy: 'Both fitting rooms are busy. Please try later.',
  duplicate: 'A session is already starting or settling.',
  reference: 'This outfit is no longer available.',
  camera: 'Camera unavailable. Close any apps using it and check your site permissions.',
  unsupported: 'This browser cannot stream live video. Try a current version of Chrome or Safari.',
  connection: 'Live video stopped. Check your connection.',
  audit_violation: 'The provider ended this preview after a content check.',
  timeout: 'Your session has ended.',
  offline: 'Your internet connection was lost.',
  user_end: 'Your session has ended.',
};
export function openRoom(id, config) {
  if (document.getElementById('fitting')) return;
  const products = state.products.filter(
    (p) => p.active !== false && p.stock > 0 && config.looks.some((l) => l.product === p.id),
  );
  let p = products.find((x) => x.id === id);
  if (!p) return;
  const variants = () => config.looks.filter((x) => x.product === p.id);
  let look =
    variants().find((x) => x.variant === document.querySelector('#pdpVariantsWrap .on')?.textContent) ||
    variants()[0];
  let size = document.querySelector('.shirt-sizes input:checked')?.value || '';
  const room = document.createElement('dialog');
  room.id = 'fitting';
  room.setAttribute('aria-label', 'SnapCart AI Try-On');
  room.innerHTML = `<header><button data-el="close" aria-label="Close fitting room">×</button><strong>SnapCart <i>AI Try-On</i></strong><b data-el="time"></b><button data-el="help" aria-label="Positioning help">?</button></header>
  <section class="mirror">
    <img class="still" data-el="still" alt="">
    <video muted playsinline data-el="local" hidden></video>
    <video muted playsinline data-el="remote" hidden></video>
    <span data-el="label" hidden></span>
    <div data-el="guide" hidden>Keep your upper body in view. Step back into good light and hold steady. The timer continues during comparison.</div>
    <div class="tools">
      <button data-el="flip" hidden>Flip</button><button data-el="compare" hidden>Hold to compare</button>
      <button data-el="capture" hidden>Save photo</button><button data-el="stop" hidden>End</button>
    </div>
  </section>
  <aside>
    <div data-el="intro"><h2>See how it looks on you.</h2>
    <p>Check your camera first. When you start, Anywear processes your video to show this outfit. Your microphone stays off. Stop at any time. Ages 13+ with guardian consent if under 18.</p>
    <a target="_blank" rel="noopener noreferrer" href="https://anywear.studio/privacy-policy">Privacy ↗</a> <a target="_blank" rel="noopener noreferrer" href="https://anywear.studio/terms-of-use">Terms ↗</a>
    <button class="primary" data-el="allow">Continue with Camera</button>
    <button data-el="later">Maybe Later</button></div>
    <div data-el="status" role="status"></div>
    <button data-el="signin" hidden>Sign in</button><button data-el="retry" hidden>Try again</button>
    <button data-el="start" class="primary" hidden>Start Try-On</button>
    <div data-el="shop" hidden>
    <div class="strip" data-el="rail"></div>
    <div class="title"><strong data-el="name"></strong><b data-el="price"></b></div>
    <div data-el="colours" class="strip"></div>
    <div data-el="sizes" class="strip"></div>
    <button data-el="chart" hidden>Size chart</button>
    <button data-el="add" class="primary">Add to Cart</button>
    <div data-el="next" hidden><button data-el="more">Continue Trying</button><button data-el="cart">View Cart</button><button data-el="checkout">Checkout</button></div>
    <button data-el="shopmore" hidden>Continue Shopping</button>
    </div><small>AI preview is for style reference. Actual colour, fabric and fit may vary.</small>
  </aside>
  <dialog data-el="photo"><img alt="Preview" data-el="shot"><a data-el="download" download="snapcart.jpg">Download</a><button data-el="share">Share</button><button data-el="back">Back</button></dialog>`;
  const el = Object.fromEntries([...room.querySelectorAll('[data-el]')].map((n) => [n.dataset.el, n]));
  const life = new AbortController();
  let run,
    live,
    cam,
    sid,
    phase = 'idle',
    delay,
    slow,
    timeout,
    seq,
    generation = 0,
    front = true,
    blobUrl,
    adding = false;
  const network = navigator.connection;
  const hd =
    config.quality === '720p' &&
    network?.effectiveType === '4g' &&
    !network.saveData &&
    navigator.hardwareConcurrency >= 6;
  const say = (t) => {
    el.status.textContent = t;
  };
  const show = (names, visible) => names.split(' ').forEach((k) => (el[k].hidden = !visible));
  const identify = () => ({ product: p.id, variant: look.variant });
  const wait = (text, ms) => {
    clearTimeout(timeout);
    clearTimeout(slow);
    say(text);
    if (ms) {
      slow = setTimeout(() => say('Your outfit is taking a little longer to load.'), 6500);
      timeout = setTimeout(() => end('connection'), ms);
    }
  };
  function end(reason) {
    if (phase === 'ended') return;
    phase = 'ended';
    generation++;
    clearTimeout(delay);
    live?.close();
    live = null;
    run?.abort();
    cam = null;
    for (const v of [el.local, el.remote]) {
      v.srcObject?.getTracks().forEach((t) => t.stop());
      v.srcObject = null;
    }
    if (sid) {
      const finish = () => request('finish', { id: sid }).catch(() => {});
      finish();
      // One read after normal settlement if the shopper is still on the site.
      setTimeout(finish, 65000);
    }
    show('local remote guide flip compare capture stop label start intro time more', false);
    show('still shop shopmore', true);
    el.add.disabled = false;
    el.still.src = look.url;
    wait(messages[reason] || 'Live try-on is temporarily unavailable.');
    show('signin', reason === 'login');
    show('retry', !sid && !['denied', 'login', 'unsupported'].includes(reason));
    room.classList.remove('busy');
  }
  function close() {
    end('user_end');
    clearTimeout(delay);
    generation++;
    life.abort();
    URL.revokeObjectURL(blobUrl);
    room.close();
    room.remove();
    document.documentElement.classList.remove('trying');
  }
  function option(parent, label, selected, click) {
    const b = document.createElement('button');
    b.textContent = label;
    b.setAttribute('aria-pressed', selected);
    b.onclick = click;
    parent.append(b);
    return b;
  }
  function draw() {
    el.still.src = look.url;
    el.name.textContent = p.name;
    el.price.textContent = INR(look.price);
    el.next.hidden = true;
    for (const b of el.rail.children) b.setAttribute('aria-pressed', b.dataset.id === p.id);
    el.colours.replaceChildren();
    el.sizes.replaceChildren();
    for (const v of variants()) {
      if (!v.colour) continue;
      const b = option(el.colours, v.colour, v === look, () => select(p, v));
      if (/^#[a-f0-9]{6}$/i.test(v.hex)) b.style.setProperty('--swatch', v.hex);
    }
    const sizes = sizesFor(p.slug);
    if (!sizes.includes(size) || (look.sizes && !look.sizes.includes(size))) size = '';
    for (const s of sizes) {
      const b = option(el.sizes, s, s === size, () => {
        size = s;
        for (const x of el.sizes.children) x.setAttribute('aria-pressed', x === b);
      });
      b.disabled = !!look.sizes && !look.sizes.includes(s);
    }
    el.chart.hidden = !look.chart;
  }
  function select(product, v) {
    if (v === look || adding || !['ready', 'live', 'ended'].includes(phase)) return;
    p = product;
    look = v;
    size = '';
    draw();
    clearTimeout(delay);
    const rev = ++generation;
    el.add.disabled = true;
    el.start.disabled = true;
    delay = setTimeout(async () => {
      try {
        const checked = await check();
        if (rev !== generation) return;
        el.start.disabled = false;
        if (phase === 'live') {
          seq = live.change(checked.url);
          if (!seq) return end('connection');
          say('Trying your next look…');
          delay = setTimeout(() => {
            if (phase === 'live') say('Check the video against the selected outfit before buying.');
          }, 2500);
        }
        el.add.disabled = false;
      } catch {
        if (rev === generation) {
          if (phase === 'ended') {
            say(messages.reference);
            el.add.disabled = false;
          } else end('reference');
        }
      }
    }, 320);
  }
  async function check() {
    const current = look;
    const checked = await request('check', identify(), phase === 'ended' ? life.signal : run.signal);
    if (current !== look || checked.url !== current.url) throw Error('reference');
    return checked;
  }
  async function prepare() {
    if (!['idle', 'ended'].includes(phase)) return;
    phase = 'preparing';
    run = new AbortController();
    const signal = run.signal;
    front = true;
    room.classList.add('busy', 'front');
    show('intro retry shop signin', false);
    show('time stop', true);
    wait('Checking your outfit…', 30000);
    try {
      await check();
      signal.throwIfAborted();
      const img = new Image();
      img.src = look.url;
      await img.decode();
      signal.throwIfAborted();
      say('Preparing camera…');
      const device = await camera(signal, hd, end);
      signal.throwIfAborted();
      cam = device;
      cam.local.onended = () => {
        if (!signal.aborted) end('camera');
      };
      el.local.srcObject = new MediaStream([cam.local]);
      show('local label', true);
      el.label.textContent = 'Original';
      await el.local.play();
      const devices = await navigator.mediaDevices.enumerateDevices();
      signal.throwIfAborted();
      show('flip', devices.filter((d) => d.kind === 'videoinput').length > 1);
      el.flip.dataset.available = el.flip.hidden ? 'no' : 'yes';
      phase = 'ready';
      room.classList.remove('busy');
      el.start.disabled = false;
      show('still', false);
      show('start shop', true);
      wait('Step back so your upper body is visible. Use good lighting.');
    } catch (e) {
      if (signal.aborted) return;
      const denied =
        e.code === 17039621 ||
        (await navigator.permissions?.query({ name: 'camera' }).catch(() => null))?.state === 'denied' ||
        e.name === 'NotAllowedError';
      if (signal.aborted) return;
      end(denied ? 'denied' : messages[e.message] ? e.message : 'camera');
      if (!denied && e.message === 'camera') say(messages.camera);
      if (denied) say('Allow camera access in your browser’s site settings, then reopen Try On Live.');
    }
  }
  el.start.onclick = async () => {
    if (phase !== 'ready' || el.add.disabled || el.flip.disabled || adding) return;
    phase = 'starting';
    const signal = run.signal;
    show('start flip', false);
    el.add.disabled = true;
    room.classList.add('busy');
    wait('Connecting to AI…', 36000);
    try {
      const ref = new Image();
      ref.src = look.url;
      try {
        await ref.decode();
      } catch {
        throw Error('reference');
      }
      signal.throwIfAborted();
      if (el.local.srcObject.getVideoTracks()[0].readyState !== 'live') throw Error('camera');
      await cam.bind();
      signal.throwIfAborted();
      sid = crypto.randomUUID();
      const data = await request('start', { ...identify(), id: sid, hd }, signal);
      signal.throwIfAborted();
      if (!data.client_secret) throw Error();
      live = new Live(data, {
        time: (left) => {
          el.time.textContent = left + 's';
          el.time.classList.toggle('low', left <= 5);
        },
        state: say,
        end,
        failed: (n) => {
          if (n === seq) end('reference');
        },
        async publish(session) {
          say('Starting live preview…');
          try {
            await cam.publish(session, async (video) => {
              if (signal.aborted) return;
              el.remote.srcObject = new MediaStream([video]);
              el.remote.hidden = false;
              el.remote.style.opacity = '0';
              await el.remote.play();
              if (signal.aborted) return;
              video.onended = () => {
                if (!signal.aborted) end('connection');
              };
              el.remote.style.opacity = '1';
              phase = 'live';
              el.add.disabled = false;
              wait('');
              room.classList.remove('busy');
              el.label.textContent = 'AI preview';
              show('remote compare', true);
              show('capture', config.capture && !!HTMLCanvasElement.prototype.toBlob);
              show('flip', el.flip.dataset.available === 'yes');
            });
          } catch {
            if (!signal.aborted) end('connection');
          }
        },
      });
    } catch (e) {
      if (signal.aborted) return;
      end(e.message);
      if (e.retry) say('A previous session is settling. Try again in about ' + e.retry + ' seconds.');
    }
  };

  el.flip.onclick = async () => {
    if (!cam || el.flip.disabled || !['ready', 'live'].includes(phase)) return;
    el.flip.disabled = true;
    try {
      const t = await cam.flip();
      if (!cam) return;
      front = t.getSettings().facingMode ? t.getSettings().facingMode === 'user' : !front;
      room.classList.toggle('front', front);
      t.onended = () => {
        if (cam) end('camera');
      };
      el.local.srcObject = new MediaStream([t]);
      await el.local.play();
    } catch {
      end('camera');
    } finally {
      el.flip.disabled = false;
    }
  };
  function compare(held) {
    if (phase !== 'live') return;
    el.remote.style.opacity = held ? '0' : '1';
    el.label.textContent = held ? 'Original' : 'AI preview';
  }
  el.compare.onpointerdown = (e) => {
    el.compare.setPointerCapture(e.pointerId);
    compare(true);
  };
  el.compare.onlostpointercapture = el.compare.onblur = el.compare.onkeyup = () => compare(false);
  el.compare.onkeydown = (e) => {
    if (['Enter', ' '].includes(e.key)) {
      e.preventDefault();
      compare(true);
    }
  };
  function preview(url, file) {
    el.shot.src = url;
    el.download.hidden = !file;
    el.download.href = url;
    el.share.hidden = !file || !navigator.share;
    const link = location.origin + '/#product/' + encodeURIComponent(p.slug);
    el.share.onclick = () =>
      navigator
        .share(navigator.canShare?.({ files: [file] }) ? { files: [file], url: link } : { url: link })
        .catch(() => {});
    el.photo.showModal();
  }
  el.capture.onclick = () => {
    try {
      const v = el.remote,
        c = document.createElement('canvas'),
        ctx = c.getContext('2d');
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      if (front) {
        ctx.translate(c.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(v, 0, 0);
      c.toBlob(
        (blob) => {
          if (!blob || phase !== 'live' || el.photo.open) return;
          blobUrl = URL.createObjectURL(blob);
          preview(blobUrl, new File([blob], 'snapcart.jpg', { type: 'image/jpeg' }));
        },
        'image/jpeg',
        0.9,
      );
    } catch {
      say('This device cannot save the preview.');
    }
  };
  el.chart.onclick = () => preview(look.chart);
  el.photo.onclose = () => {
    URL.revokeObjectURL(blobUrl);
    el.shot.removeAttribute('src');
  };
  el.back.onclick = () => el.photo.close();
  el.add.onclick = async () => {
    if (adding || phase === 'starting') return;
    if (sizesFor(p.slug).length && !size) return say('Choose an available size.');
    adding = true;
    const selected = size;
    try {
      const fresh = await check();
      if (!room.open || selected !== size) return;
      if (fresh.price !== look.price) {
        look.price = fresh.price;
        draw();
        say('Price updated. Check the new price before adding.');
        return;
      }
      if (selected && fresh.sizes && !fresh.sizes.includes(selected)) throw Error();
      const line = {
        ...p,
        price: fresh.price,
        name: p.name + (look.variant ? ' - ' + fresh.colour : ''),
        images: [look.url],
      };
      const count = state.cart
        .filter((x) => x.id === p.id && (x.variant || '') === look.variant)
        .reduce((n, x) => n + x.qty, 0);
      if (
        count >= fresh.stock ||
        !addToCart(line, 1, { size: selected, variant: look.variant, stock: fresh.stock })
      )
        throw Error();
      if (sid) request('cart', { ...identify(), id: sid }).catch(() => {});
      show('next', true);
      say('Added to your cart ✓');
    } catch {
      say('Check availability on the product page.');
    } finally {
      adding = false;
    }
  };
  el.cart.onclick = () => {
    close();
    openCart();
  };
  el.checkout.onclick = () => {
    close();
    go('checkout');
  };
  el.more.onclick = () => {
    show('next', false);
    say('');
  };
  el.allow.onclick = el.retry.onclick = prepare;
  el.signin.onclick = () => {
    close();
    document.getElementById('authModal').hidden = false;
  };
  el.close.onclick = el.later.onclick = el.shopmore.onclick = close;
  el.stop.onclick = () => end('user_end');
  el.help.onclick = () => (el.guide.hidden = !el.guide.hidden);
  room.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  for (const product of products) {
    const first = config.looks.find((x) => x.product === product.id);
    const b = option(el.rail, '', product === p, () => select(product, first));
    b.dataset.id = product.id;
    b.setAttribute('aria-label', product.name);
    const img = new Image();
    img.loading = 'lazy';
    img.alt = '';
    img.src = first.url;
    b.append(img);
  }
  for (const name of ['pagehide', 'hashchange', 'popstate'])
    window.addEventListener(name, close, { signal: life.signal });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) close();
    },
    { signal: life.signal },
  );
  window.addEventListener('offline', () => end('offline'), { signal: life.signal });
  network?.addEventListener(
    'change',
    () => {
      if (network.effectiveType?.includes('2g')) say('Your internet connection is unstable.');
    },
    { signal: life.signal },
  );
  if (!document.getElementById('mirror-style')) {
    const link = document.createElement('link');
    link.id = 'mirror-style';
    link.rel = 'stylesheet';
    link.href = '/js/tryon.css';
    document.head.append(link);
  }
  draw();
  el.time.textContent = config.seconds + 's';
  document.body.append(room);
  document.documentElement.classList.add('trying');
  room.showModal();
  el.rail.querySelector('[aria-pressed=true]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}
