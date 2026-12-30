import { request } from './tryon-api.js';
const button = document.querySelector('#liveTry');
if (
  window.isSecureContext &&
  window.RTCPeerConnection &&
  navigator.mediaDevices?.getUserMedia &&
  window.HTMLDialogElement &&
  window.crypto?.randomUUID &&
  !window.localCatalogue
) {
  request('catalog')
    .then((config) => {
      if (!config.looks?.length) return;
      const ids = new Set(config.looks.map((x) => x.product));
      window.liveGarments = ids;
      let revision = 0;
      const show = (p) => {
        const seq = ++revision;
        button.hidden = true;
        if (!ids.has(p?.id) || !(p.stock > 0)) return;
        const test = new Image();
        test.onload = () => {
          if (seq === revision) button.hidden = false;
        };
        test.src = config.looks.find((x) => x.product === p.id).url;
      };
      window.showLiveButton = show;
      show(state.product);
      document.querySelectorAll('[data-look]').forEach((el) => {
        el.hidden = !ids.has(el.dataset.look);
      });
      button.onclick = async () => {
        const id = state.product?.id;
        button.disabled = true;
        try {
          const { openRoom } = await import('./tryon.js');
          if (id === state.product?.id) openRoom(id, config);
        } catch {
          toast('Live try-on is temporarily unavailable.');
        } finally {
          button.disabled = false;
        }
      };
    })
    .catch(() => {});
}

if (window.localCatalogue && window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.HTMLDialogElement) {
  import('./tryon-local.js').then(({clothing,openCamera}) => {
    button.textContent = 'Preview camera';
    window.showLiveButton = product => { button.hidden = !clothing(product); };
    window.showLiveButton(state.product);
    button.onclick = () => openCamera(state.product);
  }).catch(() => { button.hidden = true; });
}
