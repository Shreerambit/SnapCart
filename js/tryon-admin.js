// Admins edit the approved references with the existing product form.
window.fittingAdmin = (() => {
  const by = (id) => document.getElementById(id);
  const kinds = [
    'shirt',
    'tshirt',
    'top',
    'hoodie',
    'jacket',
    'sweatshirt',
    'kurti',
    'dress',
    'traditional',
    'saree',
  ];
  let refs = [],
    base;
  const group = by('fitRefs');
  function read() {
    return [...group.querySelectorAll('section')].map((row) => ({
      id: row.dataset.id,
      src: row.querySelector('select').value,
      hex: row.querySelector('[type=color]').value,
    }));
  }
  function choices(select, value) {
    select.add(new Option('Choose an image', ''));
    for (const [i, url] of [
      ...new Set([...editImages, value].filter((x) => x && !x.startsWith('data:'))),
    ].entries()) {
      select.add(new Option(editImages.includes(url) ? 'Product image ' + (i + 1) : 'Dedicated image', url));
    }
    select.value = value || '';
  }
  function populate() {
    let variants = by('pVariants').value.trim();
    try {
      variants = variants.startsWith('[')
        ? JSON.parse(variants)
        : variants
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean);
    } catch {
      return;
    }
    if (!Array.isArray(variants)) return;
    if (group.children.length) refs = read();
    group.replaceChildren();
    const chart = by('fitChart'),
      value = chart.value;
    chart.replaceChildren();
    choices(chart, value);
    for (const v of variants.length ? variants : ['']) {
      const id = typeof v === 'string' ? v : v?.id;
      if (typeof id !== 'string') continue;
      const prior = refs.find((x) => x.id === id);
      const row = document.createElement('section');
      row.dataset.id = id;
      row.innerHTML =
        '<strong></strong><select aria-label="Garment reference"></select><input type="color" aria-label="Colour swatch"><img width="92" height="100" style="object-fit:contain" alt="Reference"><input type="file" accept="image/png,image/jpeg,image/webp" aria-label="Upload approved public garment photo"><small></small>';
      row.querySelector('strong').textContent = id || 'Main garment';
      const select = row.querySelector('select'),
        photo = row.querySelector('img'),
        msg = row.querySelector('small');
      row.querySelector('[type=color]').value = prior?.hex || '#000000';
      choices(select, prior?.src);
      select.onchange = () => {
        photo.hidden = !select.value;
        msg.textContent = '';
        if (select.value) {
          photo.src = select.value;
          msg.textContent = 'Checking…';
        } else photo.removeAttribute('src');
      };
      photo.onload = () => (msg.textContent = photo.naturalWidth + ' × ' + photo.naturalHeight + ' px');
      photo.onerror = () => (msg.textContent = 'Image cannot load');
      select.onchange();
      if (window.localCatalogue) row.querySelector('[type=file]').style.display = 'none';
      row.querySelector('[type=file]').onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          if (!sb || !(await isAdminLoggedIn())) throw Error();
          const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type];
          if (!ext || file.size > 4000000) throw Error();
          const img = new Image();
          img.src = URL.createObjectURL(file);
          try {
            await img.decode();
          } finally {
            URL.revokeObjectURL(img.src);
          }
          if (!confirm('Upload this garment image to public storage? Only use approved product images.'))
            return;
          const bucket = sb.storage.from('tryon'),
            path = crypto.randomUUID() + '.' + ext;
          const { error } = await bucket.upload(path, file);
          if (error) throw error;
          const url = bucket.getPublicUrl(path).data.publicUrl;
          select.add(new Option('Uploaded garment', url));
          select.value = url;
          select.onchange();
        } catch {
          msg.textContent = 'Upload failed. Check admin access, storage and file type (4 MB max).';
        }
      };
      group.append(row);
    }
  }
  by('pVariants').addEventListener('change', populate);
  by('fitKind').replaceChildren(...kinds.map((x) => new Option(x, x)));
  function open(p) {
    base = p?.flags?.tryOn;
    refs = base?.references || [];
    group.replaceChildren();
    by('fitKind').value = base?.category || 'shirt';
    by('fitEnable').checked = !!base?.enabled;
    by('fitApprove').checked = !!base?.approved;
    by('fitPreview').hidden = !p;
    if (window.localCatalogue) by('fitPreview').textContent = 'Open saved product · local preview only';
    if (p) by('fitPreview').href = '/?fitPreview=1#product/' + encodeURIComponent(p.slug);
    by('fitChart').replaceChildren();
    choices(by('fitChart'), base?.chart);
    populate();
  }
  function save(flags, validate) {
    const enabled = by('fitEnable').checked,
      approved = by('fitApprove').checked;
    if (!base && !enabled && !approved && !read().some((r) => r.src)) return;
    const value = {
      enabled,
      approved,
      category: by('fitKind').value,
      references: read(),
      chart: by('fitChart').value,
    };
    if (
      validate &&
      enabled &&
      (!approved ||
        !value.references.length ||
        value.references.some((r) => !/^((\/)?assets\/|https:\/\/).+\.(png|jpe?g|webp)$/i.test(r.src)) ||
        [...group.querySelectorAll('img')].some((i) => !i.complete || !i.naturalWidth))
    )
      throw Error('Approve and check the garment image for each colour first.');
    flags.tryOn = value;
  }
  const panel = by('fitDashboard'),
    form = by('fitPolicy'),
    notice = by('fitNotice');
  async function refresh(body = {}) {
    if (window.localCatalogue) {
      by('fitSync').hidden = form.hidden = true;
      by('fitSync').style.display = 'none';
      form.style.display = 'none';
      notice.textContent = 'Local preview · Anywear is off. You can check your camera without spending credits. Live settings and usage are available only on the connected server.';
      panel.replaceChildren();
      try {
        const { clothing } = await import('./tryon-local.js');
        const items = (await fetchAllProductsAdmin()).filter(clothing);
        if (!items.length) { panel.textContent = 'No in-stock clothing with photos.'; return; }
        const select = document.createElement('select');
        select.setAttribute('aria-label', 'Preview product');
        for (const p of items) select.add(new Option(p.name, p.slug));
        const link = document.createElement('a');
        link.className = 'btn btn-primary';
        link.style.marginTop = '12px';
        link.textContent = 'Open product for camera preview';
        select.onchange = () => { link.href = '/#product/' + encodeURIComponent(select.value); };
        select.onchange();
        panel.append(select, link);
      } catch { panel.textContent = 'Sign in again to load the local catalogue.'; }
      return;
    }
    notice.textContent = 'Checking configuration…';
    try {
      const { request } = await import('./tryon-api.js');
      const { settings: s, configured, staffOnly, stats: d } = await request('admin', body);
      notice.textContent = configured
        ? staffOnly
          ? 'Staff only. Use the saved product preview link.'
          : 'Server configuration present. Only approved products are eligible.'
        : 'Server disabled. Check the key, HTTPS URL, business approval and TRYON_ENABLED.';
      form.hidden = false;
      for (const k of ['enabled', 'login']) form.elements[k].checked = s[k];
      for (const k of ['seconds', 'limit', 'budget', 'quality']) form.elements[k].value = s[k];
      by('fitKinds').innerHTML = kinds
        .map(
          (k) =>
            `<label><input type="checkbox" value="${k}" ${s.categories.includes(k) ? 'checked' : ''}> ${k}</label>`,
        )
        .join('');
      const rate = (n) => (d.sessions ? Math.round((n * 1000) / d.sessions) / 10 + '%' : '—');
      panel.innerHTML =
        '<h3>Usage · UTC</h3>' +
        Object.entries({
          'Session requests': d.sessions,
          Today: d.today,
          Rendered: d.rendered,
          Failed: d.failed,
          'Credits consumed': d.credits,
          'Credits reserved': d.reserved,
          'Mean billed seconds': d.avgSeconds ?? '—',
          'Cart events': rate(d.carts),
          'Delivered within 7 days of cart event': rate(d.purchases),
        })
          .map(([k, v]) => `<p>${k} <b>${esc(String(v))}</b></p>`)
          .join('') +
        '<h3>Recent active days</h3>' +
        (d.days || [])
          .map(
            (t) =>
              `<p>${esc(t.day)} <meter max="${Math.max(...d.days.map((x) => x.n))}" value="${t.n}"></meter> ${t.n}</p>`,
          )
          .join('') +
        '<h3>Top starting products</h3>' +
        (d.top || []).map((t) => `<p>${esc(t.product_id)} · ${t.n}</p>`).join('') +
        '<h3>Recent errors</h3>' +
        (d.errors || []).map((t) => `<p>${esc(t.created_at)} · ${esc(t.close_reason)}</p>`).join('');
    } catch {
      notice.textContent =
        'Unavailable. Check admin access, SQL 27 and limits. Enabling requires at least 120 credits per day.';
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    const s = Object.fromEntries(new FormData(form));
    for (const k of ['enabled', 'login']) s[k] = form.elements[k].checked;
    for (const k of ['seconds', 'limit', 'budget']) s[k] = Number(s[k]);
    s.categories = [...by('fitKinds').querySelectorAll(':checked')].map((x) => x.value);
    refresh({ settings: s });
  };
  by('fitSync').onclick = () => refresh({ reconcile: true });
  document.querySelector('[data-p="tryon"]').addEventListener('click', () => refresh());
  return { open, save, populate };
})();
