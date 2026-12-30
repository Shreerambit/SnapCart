(() => {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  const button = document.getElementById('install-snapcart');
  let prompt;
  function hide() {
    prompt = null;
    button.style.display = 'none';
  }
  window.addEventListener('beforeinstallprompt', event => {
    if (matchMedia('(display-mode: standalone)').matches) return;
    event.preventDefault();
    prompt = event;
    button.style.display = 'inline-flex';
  });
  window.addEventListener('appinstalled', hide);
  button.addEventListener('click', async () => {
    if (!prompt) return;
    const request = prompt;
    hide();
    try {
      await request.prompt();
    } catch (error) {
      console.warn('SnapCart install prompt unavailable', error);
    }
  });
  navigator.serviceWorker.register('/sw.js').catch(error => {
    console.warn('SnapCart offline screen unavailable', error);
  });
})();
