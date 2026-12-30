/* SnapCart Admin */
let orders = [];
let products = [];

let banners = [];
let editImages = [];
let editorRevision = 0;
let originalForm = null;
let editingFlags = {};

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

document.addEventListener('DOMContentLoaded', async () => {
  initSupabase();
  seedStore();
  if (await isAdminLoggedIn()) showDash();

  $('loginForm').onsubmit = async (e) => {
    e.preventDefault();
    const res = await adminLogin($('loginEmail').value.trim(), $('loginPass').value);
    if (res.success) showDash();
    else {
      $('loginErr').textContent = res.error || 'Invalid credentials';
      $('loginErr').style.display = 'block';
    }
  };

  $('logoutBtn').onclick = async () => {
    await adminLogout();
    $('dashView').classList.remove('on');
    $('loginView').style.display = 'flex';
  };

  document.querySelectorAll('#tabs button').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('#tabs button').forEach((b) => b.classList.remove('on'));
      btn.classList.add('on');
      if (btn.dataset.p==='reviews') loadRevs();
      document.querySelectorAll('.panel').forEach((p) => p.classList.remove('on'));
      $('p-' + btn.dataset.p)?.classList.add('on');
      if ($('admPageTitle')) {
        $('admPageTitle').textContent = btn.querySelector('.sb-label')?.textContent || 'Admin';
      }
      $('admSidebar')?.classList.remove('mobile-open');
      $('sbBackdrop')?.classList.remove('on');
    };
  });

  $('sbCollapseBtn')?.addEventListener('click', () => {
    $('admSidebar')?.classList.toggle('collapsed');
  });
  $('mobileSbBtn')?.addEventListener('click', () => {
    $('admSidebar')?.classList.add('mobile-open');
    $('sbBackdrop')?.classList.add('on');
  });
  $('sbBackdrop')?.addEventListener('click', () => {
    $('admSidebar')?.classList.remove('mobile-open');
    $('sbBackdrop')?.classList.remove('on');
  });

  $('orderQ').oninput = renderOrders;
  $('orderF').onchange = renderOrders;
  $('refOrders').onclick = loadOrders;
  $('exportBtn').onclick = exportCSV;

  $('newProd').onclick = () => openProd(null);
  $('cancelProd').onclick = closeProductEditor;
  $('pPrice').oninput = $('pMrp').oninput = showProductDiscount;
  $('prodBody').addEventListener('click', event => {
    const button = event.target.closest('[data-edit-product]');
    if (button) editProd(button.dataset.editProduct);
    const target=event.target.closest('[data-feedback]');
    if(target){
      $('reviewProduct').value=target.dataset.feedback;
      document.querySelector('#tabs [data-p="reviews"]').click();
    }
  });
  $('saveProd').onclick = saveProd;
  $('pName').oninput = () => {
    if (!$('pSlug').dataset.lock) {
      $('pSlug').value = slugify($('pName').value);
      $('slugPrev').textContent = $('pSlug').value || '…';
    }
  };
  $('pSlug').onchange = () => {
    $('pSlug').dataset.lock = '1';
    $('slugPrev').textContent = slugify($('pSlug').value);
  };
  $('pFiles').onchange = async (e) => {
    const revision = editorRevision;
    for (const f of e.target.files) {
      try {
        const image = await fileToDataURL(f);
        if (revision !== editorRevision) return;
        editImages.push(image);
      } catch (_) {}
    }
    renderImgs();
    e.target.value = '';
  };
  $('addImgUrl').onclick = () => {
    const v = $('pImgUrl').value.trim();
    if (!v) return;
    editImages.push(v);
    $('pImgUrl').value = '';
    renderImgs();
  };

  const picker=$('reviewPicker');
  picker.ontoggle=()=>{
    if (!picker.open) return;
    renderReviewChoices();
    $('reviewSearch').focus();
  };
  $('reviewSearch').oninput=renderReviewChoices;
  picker.onkeydown=e=>{
    if(e.key==='Escape'){
      e.preventDefault();
      picker.open=false;
      picker.querySelector('summary').focus();
    }
    if(e.key==='Enter' && e.target===$('reviewSearch')) {
      e.preventDefault();
      $('reviewChoices').querySelector('button')?.focus();
    }
  };
  $('reviewChoices').onclick=e=>{
    const button=e.target.closest('button');
    if(!button || $('reviewProduct').disabled)return;
    $('reviewProduct').value=button.value;
    loadRevs();
    picker.querySelector('summary').focus();
  };

  $('addBan').onclick = () => {
    window.banners = window.banners || banners;
    window.banners.push({ id: Date.now(), text: 'New promo', active: true });
    banners = window.banners;
    renderBans();
  };
  $('saveBan').onclick = async () => {
    banners = window.banners || banners;
    await saveBanners(banners);
    toast('Banners saved');
  };

  $('saveSet').onclick = saveSet;
  $('sHeroFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) $('sHero').value = await fileToDataURL(f, 1600);
  };

  $('chgPass').onclick = async () => {
    if ($('newP').value !== $('newP2').value) return toast('Passwords do not match');
    const res = await changeAdminPassword($('curP').value, $('newP').value);
    toast(res.success ? 'Password updated' : res.error || 'Failed');
    if (res.success) {
      $('curP').value = '';
      $('newP').value = '';
      $('newP2').value = '';
    }
  };
});

async function showDash() {
  $('loginView').style.display = 'none';
  $('dashView').classList.add('on');
  await Promise.all([loadOrders(), loadProds(), loadBans(), loadSet(), loadUpiOverview()]);
  renderAdminExtraPanels();
}

/** Prefer Σ(price×qty) from line items when available (fixes legacy bad totals). */
function displayOrderTotal(o) {
  if (Array.isArray(o?.products) && o.products.length) {
    return o.products.reduce((s, p) => {
      const price = Number(p?.price) || 0;
      const qty = Math.max(0, parseInt(p?.qty, 10) || 0);
      return s + price * qty;
    }, 0);
  }
  return Number(o?.total) || 0;
}

function countsAsRevenue(order) {
  const status=String(order.order_status||'').toLowerCase();
  const payment=String(order.payment_status||'').toLowerCase();
  if (['cancelled','returned','refunded'].includes(status) || ['refunded','failed'].includes(payment)) return false;
  if (String(order.payment_method).toUpperCase()==='COD') return status==='delivered';
  return ['paid','verified','manual_verified'].includes(payment);
}

function stats() {
  const rev = orders
    .filter(countsAsRevenue)
    .reduce((s, o) => s + displayOrderTotal(o), 0);
  $('stOrders').textContent = orders.length;
  $('stRev').textContent = '₹' + rev.toLocaleString('en-IN');
  $('stProd').textContent = products.length;
  $('stPend').textContent = orders.filter((o) => (o.order_status || '') === 'pending').length;
}

async function loadOrders() {
  orders = await fetchOrders();
  stats();
  renderOrders();
}

function renderOrders() {
  const q = ($('orderQ').value || '').toLowerCase();
  const f = $('orderF').value;
  let list = [...orders];
  if (f) list = list.filter((o) => (o.order_status || '') === f);
  if (q)
    list = list.filter((o) =>
      [o.order_id, o.customer_name, o.phone, o.city].join(' ').toLowerCase().includes(q)
    );
  const tb = $('ordersBody');
  if (!list.length) {
    tb.innerHTML = '<tr><td colspan="8" class="empty">No orders</td></tr>';
    return;
  }
  tb.innerHTML = list
    .map((o) => {
      const st = (o.order_status || 'pending').toLowerCase();
      const d = o.created_at
        ? new Date(o.created_at).toLocaleString('en-IN', {
            day: '2-digit',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
          })
        : '—';
      return `<tr>
      <td><strong>${esc(o.order_id)}</strong>${(Array.isArray(o.products)?o.products:[]).filter(p=>p?.size).map(p=>'<br><small>Size '+esc(p.size)+' × '+esc(p.qty)+'</small>').join('')}</td>
      <td>${esc(o.customer_name)}<br><span style="font-size:11px;color:var(--g400)">${esc(o.house)}, ${esc(o.street)}</span></td>
      <td>${esc(o.phone)}</td>
      <td>${esc(o.city)}</td>
      <td><strong>₹${Number(displayOrderTotal(o)).toLocaleString('en-IN')}</strong></td>
      <td><span class="badge ${st}">${st}</span></td>
      <td>${d}</td>
      <td><div class="acts">
        <select ${o.payment_method==='UPI' && o.payment_status!=='paid' ? 'disabled' : ''} onchange="setStatus('${esc(o.order_id)}',this.value)">
          ${['pending', 'confirmed', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'cancelled']
            .map((s) => `<option ${s === st ? 'selected' : ''}>${s}</option>`)
            .join('')}
        </select>
        <button type="button" ${o.payment_method==='UPI' && o.payment_status!=='paid' ? 'disabled' : ''} onclick="editOrderShipping('${esc(o.order_id)}','${esc(o.courier_name || '')}','${esc(o.tracking_number || '')}')">Courier</button>
        <button type="button" class="danger" onclick="delOrder('${esc(o.order_id)}')">Delete</button>
      </div></td>
    </tr>`;
    })
    .join('');
}

async function setStatus(id, status) {
  const result = await updateOrderStatus(id,status);
  if (!result.success) {renderOrders(); return toast(result.error);}
  const o = orders.find((x) => x.order_id === id);
  if (o) o.order_status = status;
  stats();
  renderOrders();
  toast('Status → ' + status);
}
async function delOrder(id) {
  if (!confirm('Delete ' + id + '?')) return;
  await deleteOrder(id);
  orders = orders.filter((o) => o.order_id !== id);
  stats();
  renderOrders();
  toast('Deleted');
}

function exportCSV() {
  if (!orders.length) return toast('No orders');
  const h = [
    'order_id',
    'customer_name',
    'phone',
    'city',
    'state',
    'pincode',
    'total',
    'order_status',
    'created_at',
  ];
  const rows = orders.map((o) =>
    h
      .map((k) => {
        const s = o[k] == null ? '' : String(o[k]);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      })
      .join(',')
  );
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([[h.join(','), ...rows].join('\n')], { type: 'text/csv' }));
  a.download = 'snapcart-orders.csv';
  a.click();
}

async function loadProds() {
  products = await fetchAllProductsAdmin();
  const selector=$('reviewProduct');
  if(selector){
    if(!products.some(p=>String(p.id)===selector.value))selector.value=products[0]?.id ?? '';
    if($('p-reviews').classList.contains('on'))loadRevs();
  }
  stats();
  renderProds();
}

function renderProds() {
  const tb = $('prodBody');
  if (!products.length) {
    tb.innerHTML = '<tr><td colspan="6" class="empty">No products</td></tr>';
    return;
  }
  tb.innerHTML = products
    .map(
      (p) => `<tr>
    <td><img class="thumb" src="${esc(p.images?.[0] || 'assets/images/product-front.png')}" alt="" /></td>
    <td><strong>${esc(p.name)}</strong><br><span style="font-size:11px;color:var(--g400)">${esc(p.badge || '')}</span></td>
    <td><code>#product/${esc(p.slug)}</code></td>
    <td>₹${p.price}<br><s style="color:var(--g400)">₹${p.original_price || ''}</s></td>
    <td>${p.stock ?? '—'}</td>
    <td><div class="acts">
      <button type="button" data-feedback="${esc(p.id)}">Reviews</button>
      <button type="button" data-edit-product="${esc(p.id)}">Edit</button>
      <button type="button" class="danger" onclick="delProd('${esc(p.id)}')">Delete</button>
      <a class="btn btn-sm btn-secondary" href="index.html#product/${esc(p.slug)}" target="_blank">View</a>
    </div></td>
  </tr>`
    )
    .join('');
}

function closeProductEditor() {
  editorRevision++;
  originalForm = null;
  $('prodEditor').style.display = 'none';
}

function showProductDiscount() {
  const price = Number($('pPrice').value), mrp = Number($('pMrp').value);
  $('pDiscount').textContent = mrp > price && price >= 0 ? Math.round(100 * (mrp - price) / mrp) + '% off MRP' : '';
}

function openProd(p) {
  editorRevision++;
  editingFlags = {...p?.flags};
  $('pImgUrl').value = $('pFiles').value = '';
  $('saveProd').disabled = false;
  $('saveProd').textContent = p ? 'Update Product' : 'Add Product';
  $('prodEditor').style.display = 'block';
  $('prodEditorTitle').textContent = p ? 'Edit Existing Product' : 'Add New Product';
  $('pSlug').dataset.lock = p ? '1' : '';
  $('pId').value = p?.id || '';
  $('pName').value = p?.name || '';
  $('pSlug').value = p?.slug || '';
  $('slugPrev').textContent = p?.slug || '…';
  $('pPrice').value = p?.price ?? 499;
  $('pMrp').value = p?.original_price ?? 1299;
  $('pStock').value = p?.stock ?? 50;
  $('pBadge').value = p?.badge || '';
  if ($('pCategory')) $('pCategory').value = p?.category || 'General';
  if ($('pPriority')) $('pPriority').value = p?.display_priority ?? 0;
  if ($('pModel3d')) $('pModel3d').value = p?.model_3d_url || '';
  if ($('pVariants')) $('pVariants').value = Array.isArray(p?.variants) ? (p.variants.every(v=>typeof v === 'string' && !v.includes(',')) ? p.variants.join(', ') : JSON.stringify(p.variants)) : '';
  $('pSizes').value=(p?.flags?.sizes ?? p?.sizes ?? (legacySizes(p?.slug))).join(', ');
  $('pDesc').value = p?.description || '';
  $('pActive').checked = p?.active !== false;
  ['bestseller', 'featured', 'trending', 'latest', 'flash_sale', 'recommended'].forEach((f) => {
    const el = $('f_' + f);
    if (el) el.checked = !!p?.flags?.[f];
  });
  editImages = [...(p?.images || ['assets/images/product-front.png'])];
  for (const [id, key] of Object.entries({pTagline:'tagline',pDelivery:'delivery_estimate',pVideo:'video',pAccent:'accent_color'})) {
    $(id).value = p?.[key] ?? '';
  }
  $('pSpecs').value = JSON.stringify(p?.specs ?? {}, null, 2);
  $('pFeatures').value = JSON.stringify(p?.features ?? [], null, 2);
  $('pPackage').value = JSON.stringify(p?.package_includes ?? [], null, 2);
  window.fittingAdmin?.open(p);
  originalForm = p ? readProductForm(false) : null;
  showProductDiscount();
  renderImgs();
  $('prodEditor').scrollIntoView({ behavior: 'smooth' });
}

function renderImgs() {
  window.fittingAdmin?.populate();
  $('pImgs').innerHTML = editImages
    .map(
      (src, i) =>
        `<div class="chip"><img src="${esc(src)}" alt="" /><button type="button" onclick="rmImg(${i})">×</button></div>`
    )
    .join('');
}
function rmImg(i) {
  editImages.splice(i, 1);
  renderImgs();
}

function readProductForm(validate=true) {
  const flags = {...editingFlags};
  window.fittingAdmin?.save(flags,validate);
  flags.sizes=[...new Set($('pSizes').value.toUpperCase().split(',').map(x=>x.trim()).filter(Boolean))];
  if(flags.sizes.some(x=>!/^[A-Z0-9 -]{1,20}$/.test(x)))throw Error('Use letters, numbers, spaces or hyphens for sizes.');
  for (const key of ['bestseller','featured','trending','latest','flash_sale','recommended']) flags[key] = $('f_' + key).checked;
  const variantText = $('pVariants').value.trim();
  const variants = variantText.startsWith('[') ? JSON.parse(variantText) : variantText.split(',').map(v=>v.trim()).filter(Boolean);
  const specs = JSON.parse($('pSpecs').value || '{}');
  const features = JSON.parse($('pFeatures').value || '[]');
  const packageIncludes = JSON.parse($('pPackage').value || '[]');
  if (!specs || typeof specs !== 'object' || Array.isArray(specs) || ![features,packageIncludes,variants].every(Array.isArray)) throw new Error('Check the product details JSON format.');
  return {name:$('pName').value.trim(),slug:slugify($('pSlug').value || $('pName').value),
    price:Number($('pPrice').value), original_price:Number($('pMrp').value), stock:Number($('pStock').value),
    category:$('pCategory').value.trim(),badge:$('pBadge').value.trim(),description:$('pDesc').value.trim(),
    model_3d_url:$('pModel3d').value.trim(),display_priority:Number($('pPriority').value),
    tagline:$('pTagline').value,delivery_estimate:$('pDelivery').value,video:$('pVideo').value,
    accent_color:$('pAccent').value, specs,features,package_includes:packageIncludes, variants,
    flags,active:$('pActive').checked, images:[...editImages]};
}

async function saveProd() {
  const button = $('saveProd');
  if (button.disabled) return;
  const revision = editorRevision;
  button.disabled = true;
  try {
    const form = readProductForm();
    if (!form.name || !form.slug || !(form.price > 0)) throw new Error('Name, slug and positive price required.');
    const id = $('pId').value;
    const changes = Object.fromEntries(Object.entries(form).filter(([key,value]) =>
      !originalForm || JSON.stringify(value) !== JSON.stringify(originalForm[key])));
    if (Object.keys(changes).length) await persistProductForm(id,changes);
    if (revision === editorRevision) closeProductEditor();
    await loadProds();
    toast(id ? 'Product updated' : 'Product added');
  } catch (error) {
    toast(error.message || 'Could not save product');
  } finally {
    button.disabled = false;
  }
}

async function editProd(id) {
  closeProductEditor();
  const revision = editorRevision;
  try {
    const product = await fetchProductForEdit(id);
    if (revision === editorRevision) openProd(product);
  } catch (error) {
    if (revision === editorRevision) toast(error.message || 'Could not load product');
  }
}
async function delProd(id) {
  if (!confirm('Delete product?')) return;
  await deleteProduct(id);
  await loadProds();
  toast('Deleted');
}

function reviewProductLabel(product) {
  return esc(product.name)+'<small>'+esc([product.category,'ID '+product.id].filter(Boolean).join(' · '))+'</small>';
}

function renderReviewChoices(){
  const terms=$('reviewSearch').value.toLowerCase().trim().split(/\s+/);
  const matches=products.filter(p=>{
    const text=[p.name,p.category,p.id,p.slug].join(' ').toLowerCase();
    return terms.every(term=>text.includes(term));
  });
  $('reviewMatches').textContent=matches.length ? matches.length+' of '+products.length+' products' : 'No matching products. Try another name or ID.';
  $('reviewChoices').replaceChildren(...matches.map(p=>{
    const button=document.createElement('button');
    button.type='button';
    button.value=p.id;
    button.setAttribute('aria-pressed',String(p.id)===$('reviewProduct').value);
    button.innerHTML=reviewProductLabel(p);
    return button;
  }));
}

let inboxRequest=0;
async function loadRevs(page=0) {
  const seq=++inboxRequest;
  const box=$('reviewInbox'), pid=$('reviewProduct').value;
  if(!page) {
    const product=products.find(p=>String(p.id)===pid);
    $('reviewPicker').open=false;
    $('reviewSearch').value='';
    $('reviewSelected').innerHTML=product ? reviewProductLabel(product) : 'Select a product';
    loadStaffEditor(pid);
    loadMeeshoAdmin(product);
  }
  if(!pid){box.textContent='Select a product.';return;}
  box.textContent='Loading reviews…';
  try {
    const data=await reviewRpc('product_feedback',{pid,page_no:page});
    if(seq!==inboxRequest)return;
    box.innerHTML='<h3>'+data.count+' verified buyer review'+(data.count===1?'':'s')+'</h3>'+
      data.entries.map(r=>`<article><b>${r.rating} ★</b> · ${new Date(r.posted).toLocaleDateString('en-IN')}
      <p>${esc(r.body)}</p><form data-rid="${esc(r.id)}"><label>SnapCart reply
      <textarea maxlength="800" rows="2" placeholder="Write a public reply…">${esc(r.reply)}</textarea></label>
      <button class="btn btn-primary btn-sm">Save reply</button>
      ${r.reply?'<button class="btn btn-secondary btn-sm" value="remove">Remove reply</button>':''}</form></article>`).join('')+
      (page?'<button class="review-link" data-page="-1">Previous</button>':'')+
      ((page+1)*10<data.count?'<button class="review-link" data-page="1">Next</button>':'');
    box.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>loadRevs(page+Number(b.dataset.page)));
    box.querySelectorAll('form').forEach(f=>f.onsubmit=async e=>{
      e.preventDefault();
      const remove=e.submitter?.value==='remove',message=remove?'':f.querySelector('textarea').value.trim();
      if(!remove&&!message)return toast('Enter a reply');
      f.querySelectorAll('button').forEach(b=>b.disabled=true);
      try {
        await reviewRpc('reply_to_buyer',{rid:f.dataset.rid,message});
        toast(remove?'Reply removed':'Reply published');
        if(seq===inboxRequest)loadRevs(page);
      }catch{
        toast('Could not save. Check your admin permissions and connection.');
        f.querySelectorAll('button').forEach(b=>b.disabled=false);
      }
    });
  }catch{
    if(seq===inboxRequest)box.textContent='Buyer reviews are unavailable. Apply Supabase migration 16 to enable them.';
  }
}

async function loadBans() {
  try {
    banners = JSON.parse(localStorage.getItem(KEYS.banners) || '[]');
  } catch {
    banners = [];
  }
  if (!banners.length) banners = await fetchBanners();
  window.banners = banners;
  renderBans();
}
function renderBans() {
  banners = window.banners || banners;
  window.banners = banners;
  $('banList').innerHTML = banners
    .map(
      (b, i) => `<div style="display:flex;gap:8px;margin-bottom:8px;align-items:center">
    <input style="flex:1" value="${esc(b.text)}" onchange="window.banners[${i}].text=this.value" />
    <label style="font-size:12px;white-space:nowrap"><input type="checkbox" ${b.active !== false ? 'checked' : ''} onchange="window.banners[${i}].active=this.checked" /> On</label>
    <button type="button" class="danger" style="padding:6px 10px;border:1px solid #f5c6cb;border-radius:6px;background:#fff;color:var(--red)" onclick="window.banners.splice(${i},1);renderBans()">×</button>
  </div>`
    )
    .join('');
}

async function loadSet() {
  const s = await fetchSettings();
  $('sName').value = s.store_name || '';
  $('sEmail').value = s.support_email || '';
  $('sPhone').value = s.support_phone || '';
  $('sHero').value = s.hero_image || '';
  $('sTitle').value = s.hero_title || '';
  $('sSub').value = s.hero_subtitle || '';

  const sel = $('sFeaturedProd');
  if (sel) {
    sel.innerHTML = '<option value="">Auto (First Featured)</option>' +
      (products || []).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    sel.value = s.featured_product_id || '';
  }
  if ($('sCatImages')) {
    $('sCatImages').value = s.category_images && Object.keys(s.category_images).length ? JSON.stringify(s.category_images) : '';
  }
  const vc = s.visible_collections || {};
  ['featured', 'trending', 'latest', 'flash_sale', 'bestsellers'].forEach((k) => {
    const el = $('vis_' + k);
    if (el) el.checked = vc[k] !== false;
  });
}
async function saveSet() {
  let categoryImages = {};
  const rawCat = ($('sCatImages')?.value || '').trim();
  if (rawCat) {
    try {
      categoryImages = JSON.parse(rawCat);
    } catch {
      return toast('Category Images must be valid JSON');
    }
  }
  const visibleCollections = {};
  ['featured', 'trending', 'latest', 'flash_sale', 'bestsellers'].forEach((k) => {
    visibleCollections[k] = $('vis_' + k) ? $('vis_' + k).checked : true;
  });
  await saveSettings({
    store_name: $('sName').value.trim(),
    support_email: $('sEmail').value.trim(),
    support_phone: $('sPhone').value.trim(),
    hero_image: $('sHero').value.trim(),
    hero_title: $('sTitle').value.trim(),
    hero_subtitle: $('sSub').value.trim(),
    featured_product_id: $('sFeaturedProd')?.value || '',
    category_images: categoryImages,
    visible_collections: visibleCollections,
  });
  toast('Settings saved');
}

function toast(msg) {
  const w = $('toastWrap');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  w.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .3s';
    setTimeout(() => el.remove(), 300);
  }, 2200);
}

window.setStatus = setStatus;
window.delOrder = delOrder;
window.editProd = editProd;
window.delProd = delProd;
window.rmImg = rmImg;

window.banners = banners;
window.renderBans = renderBans;


/* ---------- UPI Payment Verification & Gmail Admin ---------- */
let upiAdminData = { payments: [], attempts: [], gmail: {}, config: {} };

async function upiAdminHeaders() {
  const h = { 'Content-Type': 'application/json', 'X-Admin-Email': 'admin@snapcart.in' };
  try {
    if (typeof sb !== 'undefined' && sb) {
      const { data } = await sb.auth.getSession();
      if (data?.session?.access_token) {
        h.Authorization = `Bearer ${data.session.access_token}`;
      }
    }
  } catch (_) {}
  return h;
}

async function loadUpiOverview() {
  if (!$('upiPaymentsBody')) return;
  $('saveUpiCfgBtn').disabled=true;
  try {
    const res = await fetch('/api/admin/upi/overview', { headers: await upiAdminHeaders() });
    if (!res.ok) throw new Error('Payment service temporarily unavailable');
    upiAdminData = await res.json();
    renderUpiAdmin();
    $('saveUpiCfgBtn').disabled=false;
  } catch (err) {
    $('gmailStatusText').textContent='Status unavailable. Refresh to reload settings.';
    if ($('gmailSyncMeta')) $('gmailSyncMeta').textContent = 'Payment service temporarily unavailable';
  }
}

function renderUpiAdmin() {
  const g = upiAdminData.gmail || {};
  if ($('gmailStatusText')) {
    $('gmailStatusText').textContent = g.connected
      ? `Connected: ${g.email || ''}`
      : `Not Connected (${g.status || 'disconnected'}) — ${g.email || ''}`;
    $('gmailStatusText').style.color = g.connected ? '#047857' : '#b45309';
  }
  if ($('gmailSyncMeta')) {
    const syncTime = g.lastSyncAt ? new Date(g.lastSyncAt).toLocaleString('en-IN') : 'Never';
    const rows = upiAdminData.payments || [];
    const count = (...states) => rows.filter(row=>states.includes(row.payment_status)).length;
    const duplicates = (upiAdminData.attempts || []).filter(a=>a.attempt_status === 'duplicate_utr').length;
    $('gmailSyncMeta').textContent = `Last successful sync: ${syncTime} · Last attempt: ${g.lastAttemptAt ? new Date(g.lastAttemptAt).toLocaleString() : 'Never'} · Recent payments: ${count('pending','checking','awaiting_confirmation')} pending, ${count('verified','manual_verified')} verified, ${count('expired')} expired, ${count('manual_review')} for review · Recent duplicate UTR attempts: ${duplicates} · Bank emails detected: ${g.detected || 0}${g.lastError ? ` · Error: ${g.lastError}` : ''}`;
  }

  if (g.lastScan && $('gmailSyncMeta')) {
    const scan = g.lastScan;
    $('gmailSyncMeta').textContent += ' · Last batch (' + scan.mode + '): ' + scan.found + ' found, ' +
      scan.parsed + ' parsed, ' + scan.stored + ' inserted, ' + (scan.updated || 0) + ' updated, ' +
      scan.skipped + ' skipped, ' + scan.rejected + ' rejected';
  }
  const cfg = upiAdminData.config || {};
  $('cfgAutoVerifyAmount').checked = cfg.auto_verify_reserved_amount === true;
  if ($('cfgUniqueAmount')) $('cfgUniqueAmount').checked = cfg.unique_amounts === true;
  for (const [id,value] of Object.entries({cfgMinPaise:cfg.min_discount_paise ?? 1,cfgMaxPaise:cfg.max_discount_paise ?? 99,
    cfgMinutes:cfg.session_minutes ?? 15,cfgReconcile:cfg.reconciliation_hours ?? 24})) if ($(id)) $(id).value=value;
  const reservationState = p => {
    if (!p.reserved_until) return 'Exact price';
    if (['verified','manual_verified'].includes(p.payment_status)) return 'Consumed';
    if (Date.parse(p.expires_at)>Date.now()) return 'Active';
    return Date.parse(p.reserved_until)>Date.now() ? 'Quarantined' : 'Released';
  };
  if ($('upiReservationSummary')) {
    const counts = {};
    for (const row of upiAdminData.payments || []) counts[reservationState(row)]=(counts[reservationState(row)] || 0)+1;
    $('upiReservationSummary').textContent='Recent reservations · '+Object.entries(counts).map(([label,n])=>label+' '+n).join(' · ');
  }
  if ($('cfgReserveHours')) $('cfgReserveHours').value = cfg.reservation_hours || 24;
  if ($('cfgBankName')) $('cfgBankName').value = cfg.merchant_bank_name || '';
  if ($('cfgAccountLast4')) $('cfgAccountLast4').value = cfg.merchant_account_last4 || '';
  if ($('cfgUpiId') && cfg.merchant_upi_id) $('cfgUpiId').value = cfg.merchant_upi_id;
  if ($('cfgSenders') && Array.isArray(cfg.trusted_senders)) {
    $('cfgSenders').value = [...new Set(cfg.trusted_senders.map(s=>s.trim().toLowerCase()).filter(Boolean))].join(', ');
  }

  const filter = $('upiFilter')?.value || 'all';
  let list = upiAdminData.payments || [];
  if (filter === 'verified') list = list.filter((p) => p.payment_status === 'verified' || p.payment_status === 'manual_verified');
  else if (filter === 'pending') list = list.filter((p) => ['pending', 'checking', 'awaiting_confirmation'].includes(p.payment_status));
  else if (filter === 'manual_review') list = list.filter((p) => p.payment_status === 'manual_review');
  else if (filter === 'failed') list = list.filter((p) => ['failed', 'expired', 'amount_mismatch', 'duplicate_utr'].includes(p.payment_status));

  $('upiPaymentsBody').innerHTML = list.length
    ? list
        .map((p) => {
          const exp = `₹${(Number(p.expected_amount_paise || 0) / 100).toFixed(2)}`;
          const rec = p.received_amount_paise != null ? `₹${(Number(p.received_amount_paise) / 100).toFixed(2)}` : '—';
          const isFinal = p.payment_status === 'verified' || p.payment_status === 'manual_verified';
          return `<tr>
            <td><strong>${esc(p.order_id)}</strong><br><small>${esc(new Date(p.created_at).toLocaleString('en-IN'))}</small></td>
            <td>${exp}<br><small>Subtotal INR ${((p.base_amount_paise ?? p.expected_amount_paise)/100).toFixed(2)} · ${p.expected_amount_paise < p.base_amount_paise ? 'UPI discount −' : 'Payment Verification Adjustment +'}INR ${(Math.abs((p.base_amount_paise ?? p.expected_amount_paise)-p.expected_amount_paise)/100).toFixed(2)}<br>${reservationState(p)}</small></td>
            <td>${rec}${p.reference_credit ? '<br><small>Credit for submitted UTR: INR '+(p.reference_credit.amount_paise/100).toFixed(2)+(p.reference_credit.gmail_received_at ? ' · Email '+esc(new Date(p.reference_credit.gmail_received_at).toLocaleString('en-IN')) : '')+'</small>' : ''}</td>
            <td><code>${esc(p.utr || '—')}</code></td>
            <td><span class="badge ${isFinal ? 'delivered' : 'pending'}">${esc(p.payment_status)}</span></td>
            <td><small>${esc(p.verification_failure_reason || p.verification_method || '')}</small></td>
            <td class="acts">
              ${!isFinal ? `<button type="button" onclick="retryUpiPayment('${esc(p.order_id)}')">Retry</button>` : ''}
              ${!isFinal ? `<button type="button" onclick="manualApproveUpi('${esc(p.order_id)}','${esc(p.utr || '')}')">Manual Approve</button>` : ''}
            </td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="7" class="empty">No UPI payment records yet.</td></tr>';

  const attempts = upiAdminData.attempts || [];
  $('upiAttemptsBody').innerHTML = attempts.length
    ? attempts
        .slice(0, 40)
        .map(
          (a) => `<tr>
            <td><small>${new Date(a.created_at).toLocaleString('en-IN')}</small></td>
            <td><strong>${esc(a.order_id)}</strong></td>
            <td><code>${esc(a.utr || '—')}</code></td>
            <td>${esc(a.attempt_status)}</td>
            <td><small>${esc(a.reason || '')}</small></td>
            <td><small>${esc(a.actor || 'system')}</small></td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="6" class="empty">No verification attempts logged yet.</td></tr>';
}

window.retryUpiPayment = async (orderId) => {
  const res = await fetch('/api/admin/upi/retry', {
    method: 'POST',
    headers: await upiAdminHeaders(),
    body: JSON.stringify({ orderId }),
  });
  const data = await res.json();
  toast(data.message || data.error || 'Retry completed');
  await loadUpiOverview();
};

window.manualApproveUpi = async (orderId, defaultUtr) => {
  const confirmed = confirm(
    `Confirm you have independent bank or provider evidence linking this specific transfer to Order ${orderId}?`
  );
  if (!confirmed) return;
  const utr = prompt('Enter verified UTR / Bank Reference:', defaultUtr || '');
  if (!utr) return;
  const note = prompt('Describe the independent evidence linking this transfer to the order (required).');
  if (!note) return;

  const res = await fetch('/api/admin/upi/manual-approve', {
    method: 'POST',
    headers: await upiAdminHeaders(),
    body: JSON.stringify({
      orderId,
      utr,
      confirmedBankCredit: true,
      note,
    }),
  });
  const data = await res.json();
  toast(data.ok ? 'Manually approved & logged' : data.error || data.code || 'Approval rejected');
  await loadUpiOverview();
};

document.addEventListener('DOMContentLoaded', () => {
  $('upiFilter')?.addEventListener('change', renderUpiAdmin);
  $('upiRefreshBtn')?.addEventListener('click', loadUpiOverview);
  $('gmailSyncBtn')?.addEventListener('click', async () => {
    const button = $('gmailSyncBtn');
    button.disabled = true;
    const totals = {found:0,parsed:0,rejected:0,stored:0,skipped:0};
    try {
      let more;
      do {
        const res = await fetch('/api/gmail/sync',{method:'POST',headers:await upiAdminHeaders()});
        const data = await res.json();
        if (!res.ok || !data.diagnostics) throw new Error(data.reason || data.error || 'Sync deferred');
        for (const key of Object.keys(totals)) totals[key] += data.diagnostics[key] || 0;
        $('gmailScanResult').textContent = Object.entries(totals).map(([key,n])=>key+' '+n).join(' · ');
        more = data.more;
        if (more) await new Promise(resolve=>setTimeout(resolve,1200));
      } while (more);
      await loadUpiOverview();
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  });
  let previewDate = '';
  async function runBankRescan(recent, firstPage, reprocess) {
    const button = $(recent ? 'gmailRecentBtn' : 'gmailRescanBtn');
    const date = $('gmailRescanDate').value;
    if (!recent && !date) return toast('Choose the date the bank email arrived');
    const totals = {found:0,parsed:0,rejected:0,stored:0,skipped:0};
    if (reprocess) Object.assign(totals,{reprocessed:0,updated:0,would_update:0});
    const reasons = {};
    let data = firstPage;
    let request = recent ? {recent:'start'} : {rescanDate:date,reprocess};
    button.disabled = true;
    try {
      do {
        if (!data) {
          const res = await fetch('/api/gmail/sync',{method:'POST',headers:await upiAdminHeaders(),body:JSON.stringify(request)});
          data = await res.json();
          if (!res.ok) throw new Error(data.reason || data.error || 'Rescan temporarily unavailable');
        }
        if (data.complete) break;
        if (!data.diagnostics) throw new Error(data.reason || 'Rescan deferred');
        for (const key of Object.keys(totals)) totals[key] += data.diagnostics[key] || 0;
        for (const [key,n] of Object.entries(data.diagnostics.reasons)) reasons[key] = (reasons[key] || 0) + n;
        $('gmailScanResult').textContent = Object.entries(totals).map(([key,n])=>key+' '+n).join(' · ') +
          ' ' + Object.entries(reasons).map(([key,n])=>key+' ('+n+')').join(', ');
        for (const [field,n] of Object.entries(data.diagnostics.fields || {})) reasons[field] = (reasons[field] || 0) + n;
        if (reprocess) $('gmailScanResult').textContent = Object.entries({...totals,...reasons}).map(([label,count])=>label.replaceAll('_',' ')+' '+count).join(' | ');
        if (!data.more) break;
        request = recent ? {recent:'continue'} : {rescanDate:date,pageToken:data.nextPageToken,reprocess};
        data = null;
      } while (true);
      if (reprocess === 'preview') {
        previewDate = date;
        $('repairCredits').disabled = !totals.would_update;
      }
      await loadUpiOverview();
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  }
  $('previewCredits')?.addEventListener('click',()=>runBankRescan(false,null,'preview'));
  $('gmailRescanDate')?.addEventListener('change',()=>{ previewDate=''; $('repairCredits').disabled=true; });
  $('repairCredits')?.addEventListener('click',()=>{
    if (previewDate === $('gmailRescanDate').value && confirm('Apply eligible evidence repairs for '+previewDate+'?')) {
      $('repairCredits').disabled=true;
      runBankRescan(false,null,'apply');
    }
  });
  $('gmailRecentBtn')?.addEventListener('click',()=>runBankRescan(true));
  $('gmailRescanBtn')?.addEventListener('click',()=>runBankRescan(false));
  $('gmailConnectBtn')?.addEventListener('click', async () => {
    const res = await fetch('/api/gmail/auth-url', { headers: await upiAdminHeaders() });
    const data = await res.json();
    if (data.authUrl) {
      window.open(data.authUrl, '_blank', 'noopener');
    } else {
      toast(data.error || 'Configure GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in environment variables first');
    }
  });
  $('gmailDisconnectBtn')?.addEventListener('click', async () => {
    if (!confirm('Disconnect Gmail bank email sync?')) return;
    const res = await fetch('/api/gmail/disconnect', { method: 'POST', headers: await upiAdminHeaders() });
    const data = await res.json();
    toast(data.disconnected ? 'Gmail disconnected' : data.error || 'Failed to disconnect');
    await loadUpiOverview();
  });
  $('saveUpiCfgBtn')?.addEventListener('click', async () => {
    const trusted = ($('cfgSenders')?.value || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await fetch('/api/admin/upi/config', {
      method: 'POST',
      headers: await upiAdminHeaders(),
      body: JSON.stringify({
        min_discount_paise:Number($('cfgMinPaise').value),max_discount_paise:Number($('cfgMaxPaise').value),
        session_minutes:Number($('cfgMinutes').value),reconciliation_hours:Number($('cfgReconcile').value),
        auto_verify_reserved_amount:$('cfgAutoVerifyAmount').checked,
        unique_amounts:$('cfgUniqueAmount').checked,
        reservation_hours:Number($('cfgReserveHours').value),
        merchant_bank_name: $('cfgBankName')?.value.trim(),
        merchant_account_last4: $('cfgAccountLast4')?.value.trim(),
        merchant_upi_id: $('cfgUpiId')?.value?.trim(),
        trusted_senders: trusted,
      }),
    });
    const data = await res.json();
    toast(data.ok ? 'UPI config saved' : data.error || 'Failed to save config');
    if (data.rescan) await runBankRescan(true,data.rescan);
    await loadUpiOverview();
  });
});


/* ---------- Admin 2.0 Overview, Categories, Inventory, Customers & Analytics ---------- */
function renderAdminExtraPanels() {
  renderOverviewPanel();
  renderCategoriesAdmin();
  renderInventoryAdmin();
  renderCustomersAdmin();
  renderAnalyticsAdmin();
}

function renderOverviewPanel() {
  const delivered = orders.filter((o) => (o.order_status || '').toLowerCase() === 'delivered').length;
  const lowStock = products.filter((p) => (Number(p.stock) || 0) <= 10).length;
  const upiList = upiAdminData?.payments || [];
  const upiOk = upiList.filter((p) => p.payment_status === 'verified' || p.payment_status === 'manual_verified').length;
  const upiPend = upiList.filter((p) => ['pending', 'checking', 'awaiting_confirmation', 'manual_review'].includes(p.payment_status)).length;

  if ($('stDeliv')) $('stDeliv').textContent = String(delivered);
  if ($('stLowStock')) $('stLowStock').textContent = String(lowStock);
  if ($('stUpiOk')) $('stUpiOk').textContent = String(upiOk);
  if ($('stUpiPend')) $('stUpiPend').textContent = String(upiPend);

  const statusChart = $('overviewStatusChart');
  if (statusChart) {
    const counts = {};
    orders.forEach((o) => {
      const s = (o.order_status || 'pending').toLowerCase();
      counts[s] = (counts[s] || 0) + 1;
    });
    const max = Math.max(1, ...Object.values(counts));
    const entries = Object.entries(counts);
    statusChart.innerHTML = entries.length
      ? entries
          .map(
            ([st, c]) => `<div class="chart-row">
              <span>${esc(st)}</span>
              <div class="chart-track"><div class="chart-fill" style="width:${Math.round((c / max) * 100)}%"></div></div>
              <strong style="text-align:right">${c}</strong>
            </div>`
          )
          .join('')
      : '<p style="color:var(--adm-muted);font-size:13px">No order data yet.</p>';
  }

  const bestEl = $('overviewBestProducts');
  if (bestEl) {
    const prodSales = {};
    orders.forEach((o) => {
      if (!countsAsRevenue(o)) return;
      (o.products || []).forEach((line) => {
        const name = line.name || 'Product';
        prodSales[name] = (prodSales[name] || 0) + (parseInt(line.qty, 10) || 1);
      });
    });
    const sorted = Object.entries(prodSales).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const maxQ = Math.max(1, ...sorted.map((x) => x[1]));
    bestEl.innerHTML = sorted.length
      ? sorted
          .map(
            ([name, qty]) => `<div class="chart-row">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(name)}</span>
              <div class="chart-track"><div class="chart-fill" style="width:${Math.round((qty / maxQ) * 100)}%"></div></div>
              <strong style="text-align:right">${qty} sold</strong>
            </div>`
          )
          .join('')
      : '<p style="color:var(--adm-muted);font-size:13px">No sales recorded yet.</p>';
  }
}

function renderCategoriesAdmin() {
  const tb = $('catBody');
  if (!tb) return;
  const map = new Map();
  products.forEach((p) => {
    const c = (p.category || 'General').trim();
    if (!map.has(c)) map.set(c, { name: c, count: 0, stock: 0 });
    const entry = map.get(c);
    entry.count += 1;
    entry.stock += Number(p.stock) || 0;
  });
  const list = [...map.values()];
  tb.innerHTML = list.length
    ? list.map((c) => `<tr><td><strong>${esc(c.name)}</strong></td><td>${c.count}</td><td>${c.stock} units</td></tr>`).join('')
    : '<tr><td colspan="3" class="empty">No categories yet.</td></tr>';
}

function renderInventoryAdmin() {
  const tb = $('invBody');
  if (!tb) return;
  tb.innerHTML = products.length
    ? products
        .map((p) => {
          const stk = Number(p.stock) || 0;
          const badge = stk <= 0 ? 'cancelled' : stk <= 10 ? 'pending' : 'delivered';
          const label = stk <= 0 ? 'Out of Stock' : stk <= 10 ? 'Low Stock' : 'In Stock';
          return `<tr>
            <td><strong>${esc(p.name)}</strong></td>
            <td>${esc(p.category || 'General')}</td>
            <td><strong>${stk}</strong></td>
            <td><span class="badge ${badge}">${label}</span></td>
            <td class="acts"><button type="button" onclick="quickStockUpdate('${esc(p.id)}', ${stk})">Update Stock</button></td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="5" class="empty">No products found.</td></tr>';
}

window.quickStockUpdate = async (id, current) => {
  const val = prompt('Enter new stock quantity:', String(current));
  if (val === null) return;
  const num = Math.max(0, parseInt(val, 10) || 0);
  const p = products.find((x) => x.id === id);
  if (!p) return;
  await saveProduct({ ...p, stock: num });
  await loadProds();
  renderAdminExtraPanels();
  toast('Stock updated');
};

function renderCustomersAdmin() {
  const tb = $('custBody');
  if (!tb) return;
  const map = new Map();
  orders.forEach((o) => {
    const key = String(o.phone || o.customer_name || 'guest').trim();
    if (!map.has(key)) {
      map.set(key, {
        name: o.customer_name || 'Guest',
        phone: o.phone || '—',
        city: `${o.city || ''}${o.state ? ', ' + o.state : ''}`,
        count: 0,
        spent: 0,
      });
    }
    const c = map.get(key);
    c.count += 1;
    if (countsAsRevenue(o)) {
      c.spent += Number(displayOrderTotal(o)) || 0;
    }
  });
  const list = [...map.values()];
  tb.innerHTML = list.length
    ? list
        .map(
          (c) => `<tr>
            <td><strong>${esc(c.name)}</strong></td>
            <td>${esc(c.phone)}</td>
            <td>${esc(c.city || '—')}</td>
            <td>${c.count}</td>
            <td><strong>₹${c.spent.toLocaleString('en-IN')}</strong></td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="5" class="empty">No customer orders yet.</td></tr>';
}

function renderAnalyticsAdmin() {
  const el = $('analyticsMethodChart');
  if (!el) return;
  let upiRev = 0;
  let codRev = 0;
  orders.forEach((o) => {
    if (!countsAsRevenue(o)) return;
    const amt = Number(displayOrderTotal(o)) || 0;
    if (String(o.payment_method || 'COD').toUpperCase() === 'UPI') upiRev += amt;
    else codRev += amt;
  });
  const max = Math.max(1, upiRev, codRev);
  el.innerHTML = `
    <div class="chart-row"><span>UPI Revenue</span><div class="chart-track"><div class="chart-fill" style="width:${Math.round((upiRev / max) * 100)}%"></div></div><strong>₹${upiRev.toLocaleString('en-IN')}</strong></div>
    <div class="chart-row"><span>COD Revenue</span><div class="chart-track"><div class="chart-fill" style="width:${Math.round((codRev / max) * 100)}%"></div></div><strong>₹${codRev.toLocaleString('en-IN')}</strong></div>
  `;
}

window.editOrderShipping = async (orderId, curCourier, curTrack) => {
  const courier = prompt('Courier Name (e.g. Delhivery, BlueDart):', curCourier || '');
  if (courier === null) return;
  const tracking = prompt('Tracking Number:', curTrack || '');
  if (tracking === null) return;
  if (typeof sb !== 'undefined' && sb) {
    const {error}=await sb.from('orders').update({ courier_name: courier.trim(), tracking_number: tracking.trim() }).eq('order_id', orderId);
    if (error) return toast('Shipping update declined.');
  }
  const o = orders.find((x) => x.order_id === orderId);
  if (o) {
    o.courier_name = courier.trim();
    o.tracking_number = tracking.trim();
  }
  toast('Courier & tracking updated');
};
