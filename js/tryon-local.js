// Local catalogue only. No provider SDK, uploads, credentials or session requests.
export function clothing(p) {
  return !!(p && p.active !== false && p.stock > 0 && p.images?.[0] &&
    /\b(t-?shirts?|shirts?|tops?|hoodies?|jackets?|sweatshirts?|kurtis?|kurtas?|dress(?:es)?|sarees?)\b/i.test(p.category));
}

export function openCamera(p) {
  if (!window.localCatalogue || !clothing(p) || document.getElementById('fitting')) return;
  if (!document.getElementById('mirror-style')) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.id = 'mirror-style';
    link.href = '/js/tryon.css';
    document.head.append(link);
  }
  const room = document.createElement('dialog');
  room.id = 'fitting';
  room.className = 'front';
  room.setAttribute('aria-label', 'Local camera preview');
  room.innerHTML = `<header><button type="button" aria-label="Close preview">×</button>
    <strong>SnapCart <i>Camera preview</i></strong><span>Local</span></header>
    <section class="mirror"><img class="still" alt=""><video playsinline muted hidden></video>
    <span hidden>Original camera</span></section>
    <aside><div class="title"><strong></strong><b></b></div>
    <p>Check your camera and positioning. This preview stays on your device. It won’t overlay the outfit or use AI credits.</p>
    <div role="status"></div><button type="button" class="primary">Start camera</button>
    <button type="button" class="leave">Back to product</button></aside>`;
  const video = room.querySelector('video');
  const img = room.querySelector('img');
  const start = room.querySelector('.primary');
  const status = room.querySelector('[role=status]');
  const life = new AbortController();
  img.src = p.images[0];
  room.querySelector('.title strong').textContent = p.name;
  room.querySelector('.title b').textContent = INR(p.price);
  let stream;
  function close() {
    life.abort();
    stream?.getTracks().forEach(t => t.stop());
    video.srcObject = null;
    room.close();
    room.remove();
    document.documentElement.classList.remove('trying');
  }
  room.querySelector('header button').onclick = room.querySelector('.leave').onclick = close;
  room.oncancel = e => { e.preventDefault(); close(); };
  for (const event of ['pagehide','hashchange','popstate']) {
    window.addEventListener(event, close, {signal: life.signal});
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) close();
  }, {signal: life.signal});
  start.onclick = async () => {
    if (stream) return close();
    start.disabled = true;
    status.textContent = 'Allow camera access in your browser to continue.';
    try {
      stream = await navigator.mediaDevices.getUserMedia({audio:false, video:{facingMode:{ideal:'user'}}});
      if (!room.open) return stream.getTracks().forEach(t => t.stop());
      stream.getVideoTracks()[0].onended = close;
      video.srcObject = stream;
      video.hidden = false;
      await video.play();
      if (!room.open) return;
      room.querySelector('.mirror span').hidden = false;
      img.className = '';
      img.style.cssText = 'width:60px;height:72px;object-fit:contain;border-radius:8px';
      room.querySelector('.title').prepend(img);
      status.textContent = 'Step back until your upper body is visible.';
      start.textContent = 'Stop camera';
      start.disabled = false;
    } catch (e) {
      stream?.getTracks().forEach(t => t.stop());
      video.srcObject = null;
      video.hidden = start.hidden = true;
      status.textContent = e.name === 'NotAllowedError'
        ? 'Allow camera access in site settings, then reopen the preview.'
        : 'Camera unavailable. Check your camera and close other apps using it.';
    }
  };
  document.body.append(room);
  document.documentElement.classList.add('trying');
  room.showModal();
}
