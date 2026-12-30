/* SnapCart — Storefront app */
const state = {
  products: [],
  product: null,
  banners: [],
  settings: {},
  qty: 1,
  cart: [],
  wishlist: [],
  user: null,
  customerOrders: [],
  orderFilter: 'all',
  orderQuery: '',
  activeCategory: 'all',
  sortBy: 'priority',
  galleryIndex: 0,
  page: 'home',
  submitting: false,
};

const INR = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const PAGES = [
  'home', 'product', 'about', 'contact', 'track', 'checkout', 'success',
  'account', 'orders', 'order-detail',
  'privacy', 'shipping', 'refund', 'terms', '404',
];

/* ---------- Boot ---------- */
document.addEventListener('DOMContentLoaded', async () => {
  try {
    state.cart = JSON.parse(localStorage.getItem(KEYS.cart) || '[]');
  } catch {
    state.cart = [];
  }
  try {
    state.wishlist = JSON.parse(localStorage.getItem('sc_wishlist_v1') || '[]');
  } catch {
    state.wishlist = [];
  }
  /* Fix any legacy duplicate cart rows from older builds */
  state.cart = mergeCartLines(state.cart);
  try {
    localStorage.setItem(KEYS.cart, JSON.stringify(state.cart));
  } catch (_) {}

  initLoader();
  initNav();
  const client = initSupabase();
  if (client) {
    console.info('[SnapCart] Boot: Supabase ready');
  } else {
    console.warn('[SnapCart] Boot: running OFFLINE (orders stay in this browser only)');
  }
  await seedStore();

  /* Render immediately from localStorage cache so products appear without waiting on network */
  state.products = window.localCatalogue ? await fetchProducts() : load(KEYS.products, DEFAULT_PRODUCTS).filter((p) => p.active !== false);
  if (!client && state.products.some(p=>p.id==='sc-kurti-hjqqmz' && p.price===620)) {
    const stale=state.cart.filter(item=>item.id==='sc-kurti-hjqqmz' && item.price===599);
    if (stale.length) {
      stale.forEach(item=>item.price=620);
      persistCart();
    }
  }
  state.product = state.products[0] || null;

  state.banners = load(KEYS.banners, DEFAULT_BANNERS);
  state.settings = load(KEYS.settings, DEFAULT_SETTINGS);
  renderAllUI();

  initQty();
  initBuy();
  initCart();
  initOverlayFocus();
  initGallery();
  initFAQ();
  initForms();
  initPaymentRecovery(true);
  const refreshPendingOrders = () => {
    if (!document.hidden && state.page==='orders') {
      for (const order of (state.customerOrders || []).filter(upiUnpaid).slice(0,3)) checkOrderPayment(order.order_id);
    }
  };
  document.addEventListener('visibilitychange',refreshPendingOrders);
  window.addEventListener('pageshow',refreshPendingOrders);
  setInterval(refreshPendingOrders,15000);
  initSearch();
  initWishlist();
  initQuickView();
  initShopControls();
  initNewsletter();
  initCustomerSystem();
  initCheckoutEnhancements();
  initReveal();
  init3DEffects();
  initSticky();
  initSupport();

  // Load the WebGL model only when the storefront hero is visible.
  const delivery = document.getElementById('page-home');
  if (delivery && 'IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches &&
      !navigator.connection?.saveData && !(navigator.deviceMemory <= 2)) {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      import('./js/delivery-journey-3d.js?v=24').then(m=>m.initDeliveryJourney3D()).catch(()=>{});
    });
    observer.observe(delivery);
  }
  import('./js/animations.js').then((m) => {
    m.initScrollAnimations();

  }).catch(() => {});

  window.addEventListener('hashchange', onRoute);

  /* Debounced admin/live updates — never loop with seedStore */
  let _refreshTimer = null;
  let _refreshing = false;
  window.addEventListener('sc:data', () => {
    if (_refreshing) return;
    clearTimeout(_refreshTimer);
    _refreshTimer = setTimeout(async () => {
      if (_refreshing) return;
      _refreshing = true;
      try {
        await refreshData(false);
      } finally {
        _refreshing = false;
      }
    }, 120);
  });

  onRoute();
  /* Sync latest data from Supabase in background */
  refreshData(false).catch(() => {});
});

function renderAllUI() {
  renderAnnounce();
  renderHero();
  renderCategories();
  renderFeaturedShowcase();
  renderGrids();
  renderProductUI(state.product);
  renderGallery(state.product);
  renderCart();
  renderWishlistBadge();
  updateSummary();
  if (typeof init3DEffects === 'function') init3DEffects();
}

async function refreshData(resetProduct = true) {
  const [products, banners, settings] = await Promise.all([
    fetchProducts(),
    fetchBanners(),
    fetchSettings(),
  ]);
  const oldProductId = state.product?.id;
  state.products = products;
  if (resetProduct || !state.product) {
    state.product = state.products[0] || null;
  } else {
    /* keep current product in sync if still exists */
    const cur = state.products.find((p) => p.id === state.product.id || p.slug === state.product.slug);
    state.product = cur || state.products[0] || state.product;
  }
  state.banners = banners;
  state.settings = settings;

  renderAllUI();
  if (state.page==='product' && state.product) {
    productDetails(state.product);
    renderRelatedProducts(state.product);
    if (oldProductId!==state.product.id) renderReviews();
  }
}

/* ---------- Loader / Nav ---------- */
function initLoader() {
  const el = document.getElementById('loader');
  if (!el) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const elapsed = el.querySelector('.parcel-box')?.getAnimations?.()[0]?.currentTime ?? 0;
  const dismiss = () => {
    el.classList.add('hide');
    el.setAttribute('aria-hidden','true');
    setTimeout(() => el.remove(), reduced ? 0 : 260);
  };
  setTimeout(dismiss, reduced ? 0 : Math.max(0, 850 - elapsed));
}

function initNav() {
  const nav = document.getElementById('navbar');
  const toggle = document.getElementById('navToggle');
  const menu = document.getElementById('mobileMenu');

  window.addEventListener('scroll', () => nav?.classList.toggle('scrolled', scrollY > 16), { passive: true });

  toggle?.addEventListener('click', () => {
    const open = menu.classList.toggle('open');
    toggle.classList.toggle('open', open);
    document.body.style.overflow = open ? 'hidden' : '';
  });

  document.querySelectorAll('[data-nav]').forEach((el) => {
    el.addEventListener('click', (e) => {
      const page = el.getAttribute('data-nav');
      const scroll = el.getAttribute('data-scroll');
      if (!page) return;
      e.preventDefault();
      menu?.classList.remove('open');
      toggle?.classList.remove('open');
      document.body.style.overflow = '';
      if (page === 'home' && scroll) {
        location.hash = 'home';
        setTimeout(() => document.getElementById(scroll)?.scrollIntoView({ behavior: 'smooth' }), 80);
      } else {
        go(page);
      }
    });
  });
}

/* ---------- Routing ---------- */
function go(page) {
  if (!page) return;
  if (page === 'product' && state.product) {
    page = 'product/' + state.product.slug;
  }
  const next = '#' + String(page).replace(/^#/, '');
  if (location.hash === next) {
    onRoute();
    return;
  }
  location.hash = next.slice(1);
}

function onRoute() {
  if (document.getElementById('cartDrawer')?.classList.contains('open')) closeCart();
  const raw = (location.hash || '#home').slice(1);
  const parts = raw.split('/').filter(Boolean);
  const root = parts[0] || 'home';

  if (['shop','categories','new-arrivals','offers'].includes(root)) {
    showPage('home');
    requestAnimationFrame(()=>document.getElementById(root)?.scrollIntoView());
    return;
  }
  if (root==='checkout' && !state.cart.length) {
    history.replaceState(null,'','#home');
    showPage('home');
    openCart();
    return;
  }
  if (root==='success' && (!sessionStorage.getItem('sc_last_order') || !sessionStorage.getItem('sc_confirmation'))) {
    history.replaceState(null,'','#home');
    showPage('home');
    return;
  }
  if (root === 'product') {
    const slug = parts[1];
    openProduct(slug);
    return;
  }

  if (!PAGES.includes(root)) {
    showPage('404');
    return;
  }

  showPage(root);
  if (root === 'home') {
    state.product = state.products[0] || state.product;
    renderProductUI(state.product);
    renderGallery(state.product);
    document.title = `${state.settings?.store_name || 'SnapCart'} — ${state.settings?.hero_title || 'Discover More. Shop Smarter.'}`;
  }
  if (root === 'checkout') {
    updateSummary();
    loadCheckoutSavedAddresses();
  }
  if (root === 'account') renderAccountPage();
  if (root === 'orders') renderMyOrdersPage();
  if (root === 'order-detail') renderOrderDetailPage(parts[1]);
  if (root === 'success') {
    const id = sessionStorage.getItem('sc_last_order');
    if (id) {
      document.getElementById('successOrderId').textContent = id;
      document.getElementById('successPayMsg').textContent=sessionStorage.getItem('sc_confirmation');
      document.getElementById('successReceiptBtn').hidden=!state.user;
      confetti();
    }
  }
}

function sizesFor(slug) {
  const product=state.products.find(p=>p.slug===slug);
  return product?.flags?.sizes ?? product?.sizes ?? legacySizes(slug);
}
function showSizes(wrap,sizes) {
  wrap.hidden=false;
  wrap.innerHTML = '<fieldset class="shirt-sizes"><legend>Select Size</legend>'+
    sizes.map(size=>`<label><input type="radio" name="shirtSize" value="${esc(size)}"><span>${esc(size)}</span></label>`).join('')+
    '<small role="alert"></small></fieldset>';
  wrap.onchange=()=>{wrap.querySelector('small').textContent='';};
}
function promptSize(p) {
  if (state.page!=='product' || location.hash!=='#product/'+p.slug) {
    closeCart();
    go('product/'+p.slug);
    toast('Select your size first');
    return;
  }
  const wrap=document.querySelector('.shirt-sizes');
  if (!wrap) return;
  wrap.querySelector('small').textContent='Choose a size to continue.';
  wrap.scrollIntoView({block:'center'});
  wrap.querySelector('input').focus({preventScroll:true});
}

async function openProduct(slug) {
  if (!slug) {
    if (state.product?.slug) {
      if (location.hash !== '#product/' + state.product.slug) {
        location.hash = 'product/' + state.product.slug;
      }
      return;
    }
    return showPage('404');
  }

  let p = state.products.find((x) => x.slug === slug);
  if (!p) p = await fetchProductBySlug(slug);
  if (!p) return showPage('404');

  /* Skip full re-render if already showing this product page */
  const already =
    state.page === 'product' && state.product && state.product.slug === slug;
  state.product = p;
  if (!already) state.qty = 1;
  syncQty();
  showPage('product');
  renderProductUI(p);
  renderGallery(p);

  const crumb = document.getElementById('productCrumb');
  if (crumb) {
    const cat = p.category ? `<span>${esc(p.category)}</span> <span class="crumb-sep">/</span> ` : '';
    crumb.innerHTML = `<a href="#home" data-nav="home">Home</a> <span class="crumb-sep">/</span> ${cat}<span class="crumb-current">${esc(p.name)}</span>`;
    crumb.querySelector('[data-nav]')?.addEventListener('click', (e) => {
      e.preventDefault();
      go('home');
    });
  }


  // Dynamic PDP Category, Delivery, Specs, Variants & Optional 3D Model
  const catEl = document.getElementById('pdpCategory');
  if (catEl) catEl.textContent = p.category || 'Product';
  const delEl = document.getElementById('pdpDeliveryEst');
  if (delEl) delEl.textContent = p.delivery_estimate || state.settings?.delivery_info || '3–6 Days';

  productDetails(p);

  const varWrap = document.getElementById('pdpVariantsWrap');
  if (varWrap) {
    varWrap.onchange=null;
    const sizes=sizesFor(p.slug);
    const anchor = sizes.length ? '.pdp-title' : '.shipping-box';
    document.querySelector('.pdp-info ' + anchor)?.after(varWrap);
    if (sizes.length) {
      showSizes(varWrap,sizes);
    } else if (Array.isArray(p.variants) && p.variants.length) {
      varWrap.hidden = false;
      varWrap.innerHTML = p.variants
        .map((v, idx) => `<button type="button" class="var-pill ${idx === 0 ? 'on' : ''}">${esc(v)}</button>`)
        .join('');
      varWrap.querySelectorAll('.var-pill').forEach((b) => {
        b.onclick = () => {
          varWrap.querySelectorAll('.var-pill').forEach((x) => x.classList.remove('on'));
          b.classList.add('on');
        };
      });
    } else {
      varWrap.hidden = true;
    }
  }

  renderPdpModel(p);
  renderRelatedProducts(p);

  const wishBtnPdp = document.getElementById('wishBtnPdp');
  if (wishBtnPdp) {
    wishBtnPdp.setAttribute('aria-pressed', String(state.wishlist.includes(p.slug)));
    wishBtnPdp.onclick = () => toggleWishlist(p.slug);
  }

  renderReviews();

  // Dynamic SEO & JSON-LD
  document.title = `${p.name} — ${INR(p.price)} | SnapCart`;
  const jsonLdEl = document.getElementById('dynamicJsonLd');
  if (jsonLdEl) {
    jsonLdEl.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: p.name,
      image: p.images || [],
      description: p.description || '',
      category: p.category || '',
      brand: { '@type': 'Brand', name: 'SnapCart' },
      offers: {
        '@type': 'Offer',
        priceCurrency: 'INR',
        price: String(p.price || 0),
        availability: p.stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      },
    });
  }
  updateSummary();
}

function showPage(name) {
  state.page = name;
  const titles = {home:'Home',checkout:'Checkout',contact:'Contact & Support',track:'Track Order',about:'About Us',
    account:'My Account',orders:'My Orders','order-detail':'Order Details',success:'Order Confirmation',
    shipping:'Shipping Policy',privacy:'Privacy Policy',refund:'Refund Policy',terms:'Terms & Conditions','404':'Page Not Found'};
  if (titles[name]) document.title=titles[name]+' | SnapCart';
  document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));
  const el = document.getElementById('page-' + name);
  (el || document.getElementById('page-404')).classList.add('active');
  document.querySelectorAll('.nav-links a[data-nav]').forEach((a) => {
    a.classList.toggle('active', a.dataset.nav === name && !a.dataset.scroll);
  });
  window.scrollTo(0, 0);
  /* Sticky buy bar ONLY on product detail page — never home/cart/track/etc. */
  const showSticky = name === 'product';
  document.body.classList.toggle('show-sticky', showSticky);
  const sb = document.getElementById('stickyBuy');
  if (sb) sb.style.display = showSticky ? '' : 'none';
}

/* ---------- Render helpers ---------- */
function renderAnnounce() {
  const track = document.getElementById('announceTrack');
  if (!track) return;
  const items = state.banners.filter(b=>b.active!==false && b.text?.trim());
  if (!items.length) items.push({text:'Free Shipping Across India'});
  const group = document.createElement('div');
  group.innerHTML = items.map(b=>'<span>'+esc(b.text)+'</span>').join('');
  track.replaceChildren(group);
  const width = group.offsetWidth || 200;
  const copies = Math.max(1, Math.ceil(Math.max(screen.width,innerWidth,1920)/width));
  const repeat = group.innerHTML;
  group.innerHTML += repeat.repeat(copies-1);
  const clone = group.cloneNode(true);
  clone.setAttribute('aria-hidden','true');
  track.append(clone);
  track.style.animationDuration = Math.max(24,group.offsetWidth/65)+'s';
}

function renderHero() {
  const s = state.settings || {};
  const t = document.getElementById('heroTitle');
  const sub = document.getElementById('heroSub');
  if (t && s.hero_title) {
    const parts = String(s.hero_title).split('.');
    if (parts.length > 1 && parts[1].trim()) {
      t.innerHTML = `${esc(parts[0])}.<br><span>${esc(parts.slice(1).join('.'))}</span>`;
    } else {
      t.textContent = s.hero_title;
    }
  }
  if (sub && s.hero_subtitle) sub.textContent = s.hero_subtitle;

  window.supportChannels(s);

}

function renderCategories() {
  const bento = document.getElementById('categoryBento');
  const pills = document.getElementById('catFilters');
  const sec = document.getElementById('categories');
  const products = state.products || [];

  const catMap = new Map();
  products.forEach((p) => {
    const cat = (p.category || 'General').trim();
    if (!catMap.has(cat)) {
      catMap.set(cat, {
        name: cat,
        count: 0,
        image: state.settings?.category_images?.[cat] || p.images?.[0] || 'assets/images/product-front.png',
      });
    }
    catMap.get(cat).count += 1;
  });

  const cats = [...catMap.values()];
  if (sec) sec.hidden = !cats.length;

  if (bento) {
    bento.innerHTML = cats
      .map(
        (c) => `<button type="button" class="bento-card" data-cat-pick="${esc(c.name)}">
          <div>
            <div class="bento-count">${c.count} Product${c.count > 1 ? 's' : ''}</div>
            <div class="bento-title">${esc(c.name)}</div>
          </div>
          <img class="bento-thumb" src="${esc(c.image)}" alt="${esc(c.name)}" loading="lazy" />
        </button>`
      )
      .join('');
    bento.querySelectorAll('[data-cat-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeCategory = btn.dataset.catPick;
        renderCategories();
        renderGrids();
        document.getElementById('shop')?.scrollIntoView({ behavior: 'smooth' });
      });
    });
  }

  if (pills) {
    const allCats = ['all', ...cats.map((c) => c.name)];
    pills.innerHTML = allCats
      .map(
        (c) => `<button type="button" class="cat-pill ${state.activeCategory === c ? 'on' : ''}" data-cat="${esc(c)}">${c === 'all' ? 'All Products' : esc(c)}</button>`
      )
      .join('');
    pills.querySelectorAll('.cat-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeCategory = btn.dataset.cat;
        renderCategories();
        renderGrids();
      });
    });
  }
}

function renderFeaturedShowcase() {
  const sec = document.getElementById('featuredShowcase');
  if (!sec) return;
  const vis = state.settings?.visible_collections?.featured !== false;
  const products = state.products || [];
  if (!vis || !products.length) {
    sec.hidden = true;
    return;
  }

  const prefId = state.settings?.featured_product_id;
  const p =
    products.find((x) => x.id === prefId || x.slug === prefId) ||
    products.find((x) => x.flags?.featured) ||
    products[0];

  if (!p) {
    sec.hidden = true;
    return;
  }
  sec.hidden = false;

  const off = discountOf(p);
  const imgs = p.images?.length ? p.images : ['assets/images/product-front.png'];
  const imgEl = document.getElementById('featuredImg');
  if (imgEl) {
    imgEl.src = imgs[0];
    imgEl.alt = p.name;
  }
  const thumbs = document.getElementById('featuredThumbs');
  if (thumbs) {
    thumbs.innerHTML = imgs
      .slice(0, 5)
      .map((src, i) => `<button type="button" class="gallery-thumb ${i === 0 ? 'active' : ''}" data-fimg="${esc(src)}"><img src="${esc(src)}" alt="" loading="lazy" /></button>`)
      .join('');
    thumbs.querySelectorAll('[data-fimg]').forEach((b) => {
      b.onclick = () => {
        if (imgEl) imgEl.src = b.dataset.fimg;
        thumbs.querySelectorAll('.gallery-thumb').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
      };
    });
  }

  document.getElementById('featuredTitle').textContent = p.name;
  document.getElementById('featuredDesc').textContent = p.description || p.tagline || '';
  document.getElementById('featuredPrice').textContent = INR(p.price);

  const wasEl = document.getElementById('featuredWas');
  if (wasEl) {
    wasEl.hidden = !(p.original_price > p.price);
    wasEl.textContent = INR(p.original_price);
  }
  const offEl = document.getElementById('featuredOff');
  if (offEl) {
    offEl.hidden = !off;
    offEl.textContent = `${off}% OFF`;
  }
  const stockEl = document.getElementById('featuredStock');
  if (stockEl) stockEl.textContent = p.stock > 0 ? `In Stock · ${p.stock} available` : 'Out of Stock';

  const specsEl = document.getElementById('featuredSpecs');
  if (specsEl) specsEl.innerHTML = (p.features || []).slice(0, 4).map((f) => `<li>${esc(f)}</li>`).join('');

  const buyBtn = document.getElementById('featuredBuyBtn');
  const cartBtn = document.getElementById('featuredCartBtn');
  const detBtn = document.getElementById('featuredDetailsBtn');
  if (buyBtn) {
    buyBtn.disabled = p.stock <= 0;
    buyBtn.onclick = () => {
      state.product = p;
      state.qty = 1;
      if (!addToCart(p, 1)) return;
      go('checkout');
    };
  }
  if (cartBtn) {
    cartBtn.disabled = p.stock <= 0;
    cartBtn.onclick = () => addToCart(p, 1);
  }
  if (detBtn) {
    detBtn.href = `#product/${p.slug}`;
  }
}

function cardHTML(p) {
  const off = discountOf(p);
  const img = p.images?.[0] || 'assets/images/product-front.png';
  const img2 = p.images?.[1] || '';
  const inWish = state.wishlist.includes(p.slug);
  const out = p.stock <= 0;
  return `<article class="p-card" data-reveal>
    <div class="p-card-img"><span data-look="${esc(p.id)}" ${!out && window.liveGarments?.has(p.id) ? "" : "hidden"}>AI Try-On</span>
      ${p.badge ? `<span class="p-badge">${esc(p.badge)}</span>` : ''}
      ${off ? `<span class="p-off">-${off}%</span>` : ''}
      <button type="button" class="p-wish-btn ${inWish ? 'on' : ''}" data-wish="${esc(p.slug)}" aria-label="Save to wishlist">${inWish ? '♥' : '♡'}</button>
      <a href="#product/${esc(p.slug)}" class="p-card-link" style="display:flex;width:100%;height:100%;align-items:center;justify-content:center">
        <img src="${esc(img)}" alt="${esc(p.name)}" loading="lazy" width="320" height="320" />
        ${img2 ? `<img class="img-sec" src="${esc(img2)}" alt="" loading="lazy" width="320" height="320" />` : ''}
      </a>
    </div>
    <div class="p-card-body">
      <span class="p-cat-pill">${esc(p.category || 'General')}</span>
      <a href="#product/${esc(p.slug)}"><h3 class="p-card-title">${esc(p.name)}</h3></a>
      <div class="p-card-price">
        <strong>${INR(p.price)}</strong>
        ${p.original_price > p.price ? `<s>${INR(p.original_price)}</s>` : ''}
      </div>
      <div class="p-card-stock ${out ? 'out' : ''}">${out ? 'Out of Stock' : `In Stock (${p.stock})`}</div>
      <div class="p-card-actions">
        <button type="button" class="btn btn-primary btn-sm" data-add="${esc(p.slug)}" ${out ? 'disabled' : ''}>${out ? 'Sold Out' : 'Add to Cart'}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-qv="${esc(p.slug)}">Quick View</button>
      </div>
    </div>
  </article>`;
}

function renderGrids() {
  const all = (state.products || []).slice();
  const vis = state.settings?.visible_collections || {};

  // Filter & sort main shop grid
  let filtered = state.activeCategory === 'all' ? all : all.filter((p) => (p.category || 'General') === state.activeCategory);
  if (state.sortBy === 'price-asc') filtered.sort((a, b) => a.price - b.price);
  else if (state.sortBy === 'price-desc') filtered.sort((a, b) => b.price - a.price);
  else if (state.sortBy === 'newest') filtered.sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
  else filtered.sort((a, b) => (b.display_priority || 0) - (a.display_priority || 0));

  const gridAll = document.getElementById('grid-all');
  if (gridAll) {
    gridAll.classList.toggle('grid-compact', filtered.length <= 2);
    gridAll.innerHTML = filtered.length
      ? filtered.map(cardHTML).join('')
      : '<p style="color:#94a3b8;padding:24px 0">No products match this category yet.</p>';
  }

  // Avoid repeating the exact same 1 product across every collection section
  const hideDuplicates = all.length <= 1;
  const sections = [
    { secId: 'trending', gridId: 'grid-trending', key: 'trending', items: hideDuplicates ? [] : all.filter((p) => p.flags?.trending) },
    { secId: 'new-arrivals', gridId: 'grid-latest', key: 'latest', items: hideDuplicates ? [] : all.filter((p) => p.flags?.latest) },
    { secId: 'offers', gridId: 'grid-flash', key: 'flash_sale', items: hideDuplicates ? [] : all.filter((p) => p.flags?.flash_sale || discountOf(p) > 0) },
    { secId: 'bestsellers', gridId: 'grid-bestsellers', key: 'bestsellers', items: hideDuplicates ? [] : all.filter((p) => p.flags?.bestseller) },
  ];

  sections.forEach(({ secId, gridId, key, items }) => {
    const sec = document.getElementById(secId);
    const grid = document.getElementById(gridId);
    const enabled = vis[key] !== false;
    if (sec) sec.hidden = !enabled || !items.length;
    if (grid && enabled && items.length) {
      grid.classList.toggle('grid-compact', items.length <= 2);
      grid.innerHTML = items.map(cardHTML).join('');
    }
  });

  // Bind Quick View & Wishlist buttons inside grids
  document.querySelectorAll('[data-qv]').forEach((b) => {
    b.onclick = () => openQuickView(b.dataset.qv);
  });
  document.querySelectorAll('[data-wish]').forEach((b) => {
    b.onclick = () => toggleWishlist(b.dataset.wish);
  });

  initFlashTimer();
  initReveal();
  if (typeof init3DEffects === 'function') init3DEffects();
}

function renderProductUI(p) {
  window.showLiveButton?.(p);
  if (!p) return;
  const off = discountOf(p);
  const set = (id, val) => {
    document.querySelectorAll('#' + id + ', [data-bind="' + id + '"]').forEach((el) => {
      el.textContent = val;
    });
  };
  set('productName', p.name);
  set('priceNow', INR(p.price));
  set('priceWas', INR(p.original_price));
  set('priceOff', off ? off + '% OFF' : '');
  set('stickyPrice', INR(p.price));
  for (const id of ['buyNowBtnPdp','addCartBtnPdp','stickyBuyBtn']) {
    const button=document.getElementById(id);
    if (button) button.disabled=!(Number(p.stock)>0);
  }
  set('stockStatus', p.stock > 0 ? `In Stock — only ${p.stock} left` : 'Out of Stock');

  const badges = ['Limited Time Offer', "Today's Deal", 'Best Value', 'Special Offer'];
  if (off >= 50) badges.unshift('Save ' + off + '%');
  const html = badges.slice(0, 4).map((b, i) => `<span class="deal deal-${i}">${b}</span>`).join('');
  ['offerBadges', 'offerBadgesPdp'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
  });

  const hf = document.getElementById('homeFeatures');
  if (hf) hf.innerHTML = (p.features || []).map((f) => `<li>${esc(f)}</li>`).join('');
}

function renderGallery(p) {
  const images = p?.images?.length ? p.images : ['assets/images/product-front.png'];
  const html = images
    .map(
      (src, i) =>
        `<button type="button" class="gallery-thumb ${i === 0 ? 'active' : ''}" data-i="${i}" aria-label="Image ${i + 1}">
          <img src="${esc(src)}" alt="" loading="lazy" />
        </button>`
    )
    .join('');
  ['galleryThumbs', 'galleryThumbsPdp'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = html;
    el.querySelectorAll('.gallery-thumb').forEach((btn) => {
      btn.addEventListener('click', () => {
        setGallery(+btn.dataset.i);
      });
    });
  });
  state.galleryIndex = 0;
  setGallery(0);
}

function setGallery(i) {
  const images = state.product?.images || ['assets/images/product-front.png'];
  state.galleryIndex = ((i % images.length) + images.length) % images.length;
  const src = images[state.galleryIndex];
  ['mainImage', 'mainImagePdp'].forEach((id) => {
    const img = document.getElementById(id);
    if (img) img.src = src;
  });
  document.querySelectorAll('.gallery-thumb').forEach((t) => {
    t.classList.toggle('active', +t.dataset.i === state.galleryIndex);
  });
}

function initGallery() {
  const open = () => {
    const lb = document.getElementById('lightbox');
    const img = document.getElementById('lbImg');
    const images = state.product?.images || [];
    if (!images.length) return;
    img.src = images[state.galleryIndex];
    lb.classList.add('open');
    document.body.style.overflow = 'hidden';
  };
  const close = () => {
    document.getElementById('lightbox')?.classList.remove('open');
    document.body.style.overflow = '';
  };
  document.getElementById('galleryMain')?.addEventListener('click', open);
  document.getElementById('galleryMainPdp')?.addEventListener('click', open);
  document.getElementById('galleryMainPdp')?.addEventListener('keydown',e=>{
    if (e.key==='Enter' || e.key===' ') {e.preventDefault();open();}
  });
  document.getElementById('lbClose')?.addEventListener('click', close);
  document.getElementById('lightbox')?.addEventListener('click', (e) => {
    if (e.target.id === 'lightbox') close();
  });
  document.getElementById('lbPrev')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setGallery(state.galleryIndex - 1);
    document.getElementById('lbImg').src = state.product.images[state.galleryIndex];
  });
  document.getElementById('lbNext')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setGallery(state.galleryIndex + 1);
    document.getElementById('lbImg').src = state.product.images[state.galleryIndex];
  });
}

/* ---------- Qty / Buy / Cart ---------- */
function initQty() {
  const minus = () => {
    if (state.qty > 1) {
      state.qty--;
      syncQty();
    }
  };
  const plus = () => {
    if (state.qty < 10) {
      state.qty++;
      syncQty();
    }
  };
  document.getElementById('qtyMinus')?.addEventListener('click', minus);
  document.getElementById('qtyPlus')?.addEventListener('click', plus);
  document.getElementById('qtyMinusPdp')?.addEventListener('click', minus);
  document.getElementById('qtyPlusPdp')?.addEventListener('click', plus);
}

function syncQty() {
  document.querySelectorAll('#qtyVal, #qtyValPdp').forEach((el) => {
    el.textContent = state.qty;
  });
  updateSummary();
}

function initBuy() {
  const add = (e) => {
    e?.preventDefault?.();
    if (!addToCart(state.qty || 1)) return;
    toast('Added to cart');
    openCart();
  };
  const buy = (e) => {
    e?.preventDefault?.();
    if (!addToCart(state.qty || 1)) return;
    closeCart();
    go('checkout');
  };

  ['addCartBtn', 'addCartBtnPdp'].forEach((id) =>
    document.getElementById(id)?.addEventListener('click', add)
  );
  ['buyNowBtn', 'buyNowBtnPdp', 'stickyBuyBtn', 'heroBuyBtn', 'ctaBuyBtn'].forEach((id) =>
    document.getElementById(id)?.addEventListener('click', buy)
  );

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-add]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const p = state.products.find((x) => x.slug === btn.getAttribute('data-add'));
    if (!p) return;
    state.product = p;
    if (!addToCart(1)) return;
    toast('Added to cart');
    openCart();
  });

  document.getElementById('cartCheckout')?.addEventListener('click', () => {
    closeCart();
    go('checkout');
  });
}

/* ---------- Single source of truth for money math ---------- */
function lineTotal(item) {
  const price = Number(item?.price) || 0;
  const qty = Math.max(0, parseInt(item?.qty, 10) || 0);
  return price * qty;
}

/** Total = Σ (unit price × quantity). Never anything else. */
function calcOrderTotal(items) {
  if (!Array.isArray(items) || !items.length) return 0;
  return items.reduce((sum, item) => sum + lineTotal(item), 0);
}

function calcOrderQty(items) {
  if (!Array.isArray(items) || !items.length) return 0;
  return items.reduce((sum, item) => sum + (Math.max(0, parseInt(item?.qty, 10) || 0)), 0);
}

/**
 * Merge duplicate product rows into one line each.
 * Key = id if present, else slug. Qty is summed; price taken from latest.
 */
function mergeCartLines(items) {
  const map = new Map();
  (items || []).forEach((raw) => {
    if (!raw) return;
    const id = raw.id != null && raw.id !== '' ? String(raw.id) : '';
    const slug = raw.slug != null && raw.slug !== '' ? String(raw.slug) : '';
    if (!id && !slug) return;
    const size=typeof raw.size==='string' && /^[A-Z0-9 -]{1,20}$/.test(raw.size) ? raw.size : '';
    const key = JSON.stringify([id || slug,size,raw.variant||""]);
    const qty = Math.max(0, parseInt(raw.qty, 10) || 0);
    if (qty <= 0) return;
    const price = Number(raw.price) || 0;
    if (map.has(key)) {
      const cur = map.get(key);
      cur.qty = Math.min(10, cur.qty + qty);
      /* keep a valid unit price */
      if (price > 0) cur.price = price;
      if (raw.original_price != null) cur.original_price = Number(raw.original_price) || cur.original_price;
      if (raw.image) cur.image = raw.image;
      if (raw.name) cur.name = raw.name;
      if (!cur.id && id) cur.id = raw.id;
      if (!cur.slug && slug) cur.slug = raw.slug;
    } else {
      map.set(key, {
        id: raw.id || id,
        slug: raw.slug || slug,
        ...(raw.variant ? {variant:raw.variant} : {}),
        ...(size ? {size} : {}),
        name: raw.name || 'Product',
        price,
        original_price: Number(raw.original_price) || price,
        image: raw.image || 'assets/images/product-front.png',
        qty: Math.min(10, qty),
      });
    }
  });
  return Array.from(map.values());
}

function normalizeCart() {
  state.cart = mergeCartLines(state.cart);
  return state.cart;
}

function addToCart(qty, count, fitting) {
  const explicit = typeof qty==='object' && qty!==null;
  const p = explicit ? qty : state.product || state.products[0];
  if (explicit) qty=count;
  const sizes=sizesFor(p?.slug);
  const variant=fitting?.variant||"";
  const size=fitting ? fitting.size : sizes.length && state.page==='product' && location.hash==='#product/'+p.slug
    ? document.querySelector('.shirt-sizes input:checked')?.value : '';
  if (sizes.length && !sizes.includes(size)) return promptSize(p);
  if (!p) {
    toast('No product available');
    return;
  }
  if(!fitting) state.product = p;
  const addQty = Math.max(1, parseInt(qty, 10) || 1);
  if (!stockAvailable(p,addQty)) {
    toast('Not enough stock available.');
    return false;
  }
  const unitPrice = Number(p.price) || 0;
  const img = (p.images && p.images[0]) || 'assets/images/product-front.png';

  /* Always merge first so we never create a second row */
  normalizeCart();

  const existing = state.cart.find(
    (c) => (c.variant || '')===variant && (c.size || '') === size && (
      (p.id != null && String(c.id) === String(p.id)) ||
      (p.slug && c.slug && String(c.slug) === String(p.slug)))
  );

  if(fitting && (existing?.qty||0)>=Math.min(10,fitting.stock))return false;
  if (existing) {
    existing.qty = Math.min(10, (parseInt(existing.qty, 10) || 0) + addQty);
    existing.price = unitPrice;
    existing.original_price = Number(p.original_price) || unitPrice;
    existing.image = img;
    existing.name = p.name;
    existing.id = p.id;
    existing.slug = p.slug;
  } else {
    state.cart.push({
      ...(variant ? {variant} : {}),
      ...(size ? {size} : {}),
      id: p.id,
      slug: p.slug,
      name: p.name,
      price: unitPrice,
      original_price: Number(p.original_price) || unitPrice,
      image: img,
      qty: Math.min(10, addQty),
    });
  }

  normalizeCart();
  persistCart();
  renderCart();
  updateSummary();
  if (typeof init3DEffects === 'function') init3DEffects();
  return true;
}

function persistCart() {
  normalizeCart();
  localStorage.setItem(KEYS.cart, JSON.stringify(state.cart));
}

function cartQty() {
  return calcOrderQty(state.cart);
}

function cartTotal() {
  return calcOrderTotal(state.cart);
}

function renderCart() {
  normalizeCart();
  const body = document.getElementById('cartBody');
  const foot = document.getElementById('cartFoot');
  const badge = document.getElementById('cartBadge');
  const q = cartQty();
  if (badge) {
    badge.textContent = String(q);
    badge.classList.toggle('show', q > 0);
  }
  if (!body) return;

  if (!state.cart.length) {
    body.innerHTML = `<div class="cart-empty"><p>Your cart is empty</p>
      <button type="button" class="btn btn-primary btn-sm" id="cartContinue" style="margin-top:16px">Continue Shopping</button></div>`;
    if (foot) foot.style.display = 'none';
    return;
  }

  body.innerHTML = state.cart
    .map((c, i) => {
      const unit = Number(c.price) || 0;
      const qty = parseInt(c.qty, 10) || 0;
      const rowTotal = unit * qty;
      return `<div class="cart-item">
      <img src="${esc(c.image || 'assets/images/product-front.png')}" alt="" width="70" height="70" />
      <div class="cart-item-info">
        <h4>${esc(c.name)}${c.size ? " · Size "+esc(c.size) : ""}</h4>
        <div class="price">${INR(unit)} × ${qty} = <strong>${INR(rowTotal)}</strong></div>
        <div class="cart-item-qty">
          <button type="button" data-act="dec" data-i="${i}" aria-label="Decrease">−</button>
          <span>${qty}</span>
          <button type="button" data-act="inc" data-i="${i}" aria-label="Increase">+</button>
          <button type="button" class="rm" data-act="rm" data-i="${i}">Remove</button>
        </div>
      </div>
    </div>`;
    })
    .join('');
  if (foot) foot.style.display = 'block';
  const sub = cartTotal();
  const orig = state.cart.reduce((s, c) => {
    const u = Number(c.original_price != null ? c.original_price : c.price) || 0;
    return s + u * (parseInt(c.qty, 10) || 0);
  }, 0);
  const disc = Math.max(0, orig - sub);
  const bd = document.getElementById('cartBreakdown');
  if (bd) {
    bd.innerHTML = `
      ${disc > 0 ? `<div class="cb-row"><span>Original MRP</span><span>${INR(orig)}</span></div>
      <div class="cb-row"><span>Product Discount</span><span style="color:#34d399">−${INR(disc)}</span></div>` : ''}
      <div class="cb-row"><span>Shipping</span><span style="color:#34d399">FREE</span></div>
    `;
  }
  const tot = document.getElementById('cartTotal');
  if (tot) tot.textContent = INR(sub);
  if (state.user && typeof syncCustomerCart === 'function') {
    syncCustomerCart(state.user.id, state.cart);
  }
}

function changeCartQty(i, d) {
  i = Number(i);
  normalizeCart();
  if (!state.cart[i]) return;
  if (d>0 && !stockAvailable(state.products.find(p=>String(p.id)===String(state.cart[i].id)),d)) {
    toast('Not enough stock available.');
    return;
  }
  const next = (parseInt(state.cart[i].qty, 10) || 0) + d;
  if (next <= 0) state.cart.splice(i, 1);
  else state.cart[i].qty = Math.min(10, next);
  persistCart();
  renderCart();
  updateSummary();
  if (typeof init3DEffects === 'function') init3DEffects();
}

function removeCartItem(i) {
  i = Number(i);
  normalizeCart();
  if (i < 0 || i >= state.cart.length) return;
  state.cart.splice(i, 1);
  persistCart();
  renderCart();
  updateSummary();
  toast('Removed from cart');
}

// Cover all opening paths, including account menu links and review sign-in.
function initOverlayFocus() {
  const byId=id=>document.getElementById(id);
  const overlays=[
    ['authModal','authClose','accountBtn'], ['quickViewModal','qvClose'],
    ['cartDrawer','cartClose','cartBtn'], ['wishDrawer','wishClose','wishBtn'],
    ['searchModal','searchClose','searchBtn'], ['lightbox','lbClose','galleryMainPdp']
  ].map(([id,close,trigger])=>({el:byId(id),close:byId(close),trigger:byId(trigger)}));
  const controls=el=>[...el.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
    .filter(node=>node.tabIndex>=0 && !node.disabled && node.getClientRects().length && getComputedStyle(node).visibility!=='hidden');
  let active;
  const refresh=()=>{
    for (const entry of overlays) {
      const {el,trigger}=entry;
      const visible=el.matches('.cart-drawer,.lightbox') ? el.classList.contains('open') : !el.hidden;
      el.inert=!visible;
      if (visible===entry.visible) continue;
      entry.visible=visible;
      if (visible) {
        const origin=document.activeElement;
        entry.origin=trigger || origin;
        active=entry;
        if (el.id==='searchModal') byId('searchInput').focus();
        else controls(el)[0]?.focus({preventScroll:true});
      } else if (active===entry) {
        active=null;
        entry.origin?.focus({preventScroll:true});
      }
    }
  };
  const observer=new MutationObserver(refresh);
  for(const {el} of overlays) {
    if (el.matches('.cart-drawer,.lightbox')) {
      el.setAttribute('role','dialog');
      el.setAttribute('aria-modal','true');
      if (el.id==='lightbox') el.setAttribute('aria-label','Product photos');
    }
    observer.observe(el,{attributes:true,attributeFilter:['class','hidden']});
  }
  refresh();
  document.addEventListener('keydown',event=>{
    const native=document.querySelector('dialog[open]');
    if (native && event.key==='Tab') {
      const items=controls(native);
      const i=items.indexOf(document.activeElement);
      if (items.length && (i<0 || (event.shiftKey ? i===0 : i===items.length-1))) {
        event.preventDefault();
        items[event.shiftKey?items.length-1:0].focus();
      }
      return;
    }
    if (!active || native) return;
    if (event.key==='Escape') {
      event.preventDefault();
      event.stopPropagation();
      active.close.click();
    } else if (event.key==='Tab') {
      const items=controls(active.el);
      const i=items.indexOf(document.activeElement);
      if (i<0 || (event.shiftKey ? i===0 : i===items.length-1)) {
        event.preventDefault();
        items[event.shiftKey?items.length-1:0]?.focus();
      }
    }
  },true);
}

function initCart() {
  document.getElementById('cartBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    openCart();
  });
  document.getElementById('cartClose')?.addEventListener('click', closeCart);
  document.getElementById('cartOverlay')?.addEventListener('click', closeCart);

  const body = document.getElementById('cartBody');
  body?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (btn) {
      e.preventDefault();
      const act = btn.getAttribute('data-act');
      const i = btn.getAttribute('data-i');
      if (act === 'dec') changeCartQty(i, -1);
      else if (act === 'inc') changeCartQty(i, 1);
      else if (act === 'rm') removeCartItem(i);
      return;
    }
    if (e.target.id === 'cartContinue' || e.target.closest('#cartContinue')) {
      closeCart();
      go('home');
    }
  });
}

function openCart() {
  document.getElementById('cartDrawer')?.classList.add('open');
  document.getElementById('cartOverlay')?.classList.add('open');
  document.body.style.overflow = 'hidden';
}
function closeCart() {
  document.getElementById('cartDrawer')?.classList.remove('open');
  document.getElementById('cartOverlay')?.classList.remove('open');
  document.body.style.overflow = '';
}

/* ---------- Checkout ---------- */
function stockAvailable(product, extra = 0) {
  if (!product || product.active === false || !(Number(product.stock)>0)) return false;
  const count=state.cart.reduce((n,item)=>String(item.id)===String(product.id)?n+Number(item.qty):n,0);
  return count+extra <= Number(product.stock);
}

function updateSummary() {
  normalizeCart();
  /* Display-only: never call addToCart here (that caused inflated totals) */
  const lines = state.cart.slice();
  const qty = calcOrderQty(lines);
  const sub = calcOrderTotal(lines);
  const orig = lines.reduce((s, c) => {
    const unit = Number(c.original_price != null ? c.original_price : c.price) || 0;
    const q = Math.max(0, parseInt(c.qty, 10) || 0);
    return s + unit * q;
  }, 0);
  const disc = Math.max(0, orig - sub);

  const set = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.textContent = v;
  };
  set('sumQty', qty || 0);
  set('sumMrp', INR(orig));
  set('sumDisc', disc > 0 ? '−' + INR(disc) : '₹0');
  set('sumSub', INR(sub));
  set('sumTotal', INR(sub));

  const first = lines[0];
  if (first) {
    set('sumName', first.name || (state.product && state.product.name) || 'Product');
    const sizes=lines.filter(c=>c.size);
    if (sizes.length) set('sumName',lines.map(c=>c.name+(c.size?' · Size '+c.size:'')+' × '+c.qty).join(' / '));
    set('sumUnit', INR(Number(first.price) || 0));
    const img = document.getElementById('sumImg');
    if (img) img.src = first.image || 'assets/images/product-front.png';
  }
}

function initForms() {
  document.getElementById('checkoutForm')?.addEventListener('submit', handleCheckout);
  document.getElementById('trackForm')?.addEventListener('submit', handleTrack);
  document.getElementById('trackForm')?.addEventListener('input',()=>{
    document.getElementById('trackResult').replaceChildren();
  });
  initPaymentOptions();
  document.addEventListener('input', (e) => {
    if (e.target.classList?.contains('error') && e.target.checkValidity()) {
      e.target.classList.remove('error');
    }
  });
}

async function handleCheckout(e) {
  e.preventDefault();
  if (state.submitting) return;
  const form = e.target;
  document.getElementById('checkoutError').textContent='';
  const required = ['email','alternate_phone','customer_name', 'phone', 'house', 'street', 'city', 'state', 'pincode'];
  let ok = true;
  required.forEach((n) => {
    const input = form[n];
    if (!input) return;
    if (!input.checkValidity()) {
      input.classList.add('error');
      ok = false;
    } else input.classList.remove('error');
  });
  if (!/^[6-9]\d{9}$/.test(form.phone.value.trim())) {
    form.phone.classList.add('error');
    ok = false;
  }
  if (!/^[1-9]\d{5}$/.test(form.pincode.value.trim())) {
    form.pincode.classList.add('error');
    ok = false;
  }
  if (!ok) {
    toast('Please fill required fields correctly');
    form.querySelector('.error')?.focus();
    return;
  }


  normalizeCart();

  if (!state.cart.length) {
    toast('Your cart is empty');
    return;
  }

  if (state.cart.some(item=>!stockAvailable(state.products.find(p=>String(p.id)===String(item.id))))) {
    toast('An item is unavailable. Please update your cart.');
    openCart();
    return;
  }
  /* Build order lines once with snapshot — total is ONLY price × qty */
  const missing = state.cart.find(c=>sizesFor(c.slug).length && !sizesFor(c.slug).includes(c.size));
  if (missing) {
    toast('Remove the unsized item from your cart and add your chosen size.');
    openCart();
    return;
  }
  const orderProducts = state.cart.map((c) => ({
    ...(c.size ? {size:c.size} : {}),
    ...(c.variant ? {variant:c.variant} : {}),
    id: c.id,
    slug: c.slug,
    name: c.name,
    image: c.image || 'assets/images/product-front.png',
    price: Number(c.price) || 0,
    original_price: Number(c.original_price != null ? c.original_price : c.price) || 0,
    qty: Math.max(1, parseInt(c.qty, 10) || 1),
  }));
  const orderTotal = calcOrderTotal(orderProducts);
  const orderOrigTotal = orderProducts.reduce((s, p) => s + p.original_price * p.qty, 0);
  const orderDiscount = Math.max(0, orderOrigTotal - orderTotal);
  const orderQty = calcOrderQty(orderProducts);

  if (orderTotal <= 0) {
    toast('Invalid order total');
    return;
  }

  const selectedMethod = form.querySelector('input[name="payment_method"]:checked')?.value || 'COD';

  state.submitting = true;
  const btn = document.getElementById('placeOrderBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = selectedMethod === 'UPI' ? 'Starting UPI payment…' : 'Placing order…';
  }

  try {
    if (typeof initSupabase === 'function') initSupabase();

    const order = {
      customer_name: form.customer_name.value,
      phone: form.phone.value,
      alternate_phone: form.alternate_phone?.value || '',
      email: form.email?.value || state.user?.email || '',
      customer_id: state.user?.id || null,
      house: form.house.value,
      street: form.street.value,
      landmark: form.landmark?.value || '',
      city: form.city.value,
      state: form.state.value,
      pincode: form.pincode.value,
      order_notes: form.order_notes?.value || '',
      payment_method: selectedMethod,
      payment_status: selectedMethod === 'UPI' ? 'pending' : 'cod_due',
      order_status: selectedMethod === 'UPI' ? 'pending_payment' : 'pending',
      original_total: orderOrigTotal,
      discount_amount: orderDiscount,
      shipping_amount: 0,
      total: orderTotal,
      quantity: orderQty,
      products: orderProducts,
    };
    const result = selectedMethod === 'UPI' ? await beginUpiCheckout(order) : await saveOrder(order);

    if (!result.success || result.offline || !result.order_id) {
      const alert=document.getElementById('checkoutError');
      alert.textContent=result.error || 'Order unconfirmed. Your cart is saved.';
      alert.focus();
      return;
    }
    if (state.user && document.getElementById('ckSaveAddrCheck')?.checked && typeof saveCustomerAddress === 'function') {
      saveCustomerAddress(state.user.id, {
        label: 'Home',
        full_name: form.customer_name.value,
        phone: form.phone.value,
        alternate_phone: form.alternate_phone?.value || '',
        house: form.house.value,
        street: form.street.value,
        landmark: form.landmark?.value || '',
        city: form.city.value,
        state: form.state.value,
        pincode: form.pincode.value,
        is_default: true,
      }).catch(() => {});
    }




    if (selectedMethod === 'UPI') {
      await openDirectUpiModal({
        orderId: result.order_id,
        session: result.session,
        form,
        offline: result.offline,
      });
      return;
    }

    finishCheckoutSuccess(result.order_id, form, {
      offline: result.offline,
      error: result.error,
      message: 'Pay with cash when it arrives. Save your Order ID to track delivery.',
    });
  } catch (err) {
    console.error(err);
    toast(err?.message || 'Could not place order');
  } finally {
    state.submitting = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = selectedMethod === 'UPI' ? 'Review UPI total' : 'Place Order';
    }
  }
}

function initPaymentOptions() {
  const wrap = document.getElementById('payOptions');
  const btn = document.getElementById('placeOrderBtn');
  if (!wrap) return;
  wrap.addEventListener('change', (e) => {
    const card = e.target.closest('.pay-card');
    if (!card) return;
    wrap.querySelectorAll('.pay-card').forEach((c) => c.classList.remove('selected'));
    card.classList.add('selected');
    const radio = card.querySelector('input[type="radio"]');
    if (radio) radio.checked = true;
    if (btn) {
      btn.textContent = card.dataset.method === 'UPI' ? 'Review UPI total' : 'Place Order';
    }
  });
}

function initPaymentRecovery(restore = false) {
  const button = document.getElementById('resumePayment');
  let saved;
  try { saved = JSON.parse(localStorage.getItem('sc_pending_payment')); } catch {}
  if (!saved) return;
  if (Date.now() - saved.savedAt > 7*86400000) { localStorage.removeItem('sc_pending_payment'); return; }
  button.hidden = false;
  button.onclick = async () => {
    const owner = (await getCustomerSession())?.user?.id || null;
    if (owner !== saved.owner) return toast('Sign in with the account used for this order.');
    try {
      const r = await fetch('/api/upi/payment-status?orderId=' + encodeURIComponent(saved.orderId), {
        signal:AbortSignal.timeout(12000), headers:{'X-Payment-Token':saved.paymentToken}});
      if (!r.ok) throw new Error('Payment status unavailable. Please try again.');
      const latest = await r.json();
      if (latest.ok && ['verified','manual_verified'].includes(latest.status)) {
        localStorage.removeItem('sc_pending_payment');
        button.hidden = true;
        localStorage.removeItem('sc_upi_checkout');
        sessionStorage.removeItem('sc_upi_checkout');
        finishCheckoutSuccess(saved.orderId,null,{paidItems:saved.paidItems || [],message:verifiedAmountMessage(latest.receivedPaise ?? saved.expectedAmountPaise)});
        return;
      }
      await openDirectUpiModal({orderId:saved.orderId,session:{...saved,status:latest.status},recovered:true});
    } catch (error) { toast(error.message); }
  };
  if (restore && (!saved.owner || !/^#(?:orders|order-detail)/.test(location.hash))) button.onclick();
}

async function beginUpiCheckout(order) {
  const customer = await getCustomerSession();
  const paymentOrder = {products: order.products.map(({id, qty, size,variant}) => ({id,qty,...(size?{size}:{}),...(variant?{variant}:{})}))};
  for (const field of ['customer_name','phone','alternate_phone','email','house','street','landmark','city','state','pincode','order_notes']) {
    paymentOrder[field] = order[field];
  }
  const delivery = JSON.stringify([customer?.user?.id,order.products.map(p=>p.variant?[p.id,p.qty,p.size,p.variant]:p.size?[p.id,p.qty,p.size]:[p.id,p.qty]),order.phone,order.house,order.street,order.pincode]);
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(delivery));
  const signature = Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  let saved;
  try { saved = JSON.parse(localStorage.getItem('sc_upi_checkout') || sessionStorage.getItem('sc_upi_checkout')); } catch {}
  if (saved?.signature === delivery) saved.signature = signature;
  if (saved?.signature !== signature) saved = { signature, key:Array.from(crypto.getRandomValues(new Uint8Array(32)), n=>n.toString(16).padStart(2,'0')).join('') };
  localStorage.setItem('sc_upi_checkout',JSON.stringify(saved));
  const response = await fetch('/api/upi/create-payment',{method:'POST',headers:{
    'Content-Type':'application/json', ...(customer ? { Authorization:'Bearer ' + customer.access_token } : {}) },
    body:JSON.stringify({order:paymentOrder,checkoutKey:saved.key})});
  const session = await response.json();
  if (!response.ok || !session.paymentToken) {
    if (session.code === 'EXPIRED' && confirm('The payment window expired. If you have already paid, contact support. Start a new checkout only if you did not pay.')) {
      localStorage.removeItem('sc_upi_checkout');
      sessionStorage.removeItem('sc_upi_checkout');
      throw new Error('Submit checkout again to request a new QR code.');
    }
    throw new Error(session.error || 'Unable to start payment');
  }
  session.paidItems = paymentOrder.products;
  if (session.expiresAt) {
    try {
      const previous = JSON.parse(localStorage.getItem('sc_pending_payment') || 'null');
      session.quoteOnly = previous?.orderId === session.orderId ? previous.quoteOnly === true : session.status === 'pending';
      localStorage.setItem('sc_pending_payment', JSON.stringify({...session,savedAt:Date.now(),owner:customer?.user?.id || null}));
      initPaymentRecovery();
    } catch {}
  }
  return {success:true,order_id:session.orderId,session};
}

function mobileUpiLinks(upiUri, userAgent) {
  // Keep the encoded query byte-for-byte identical to the QR payload.
  const query = upiUri.slice(upiUri.indexOf('?'));
  if (/Android/i.test(userAgent)) {
    const packages = [
      ['PhonePe', 'com.phonepe.app'],
      ['Google Pay', 'com.google.android.apps.nbu.paisa.user'],
      ['Paytm', 'net.one97.paytm'],
    ];
    return packages.map(([label, packageName]) => [
      label, 'intent://pay' + query + '#Intent;scheme=upi;package=' + packageName + ';end'
    ]);
  }
  if (/iPhone|iPad|iPod/i.test(userAgent)) return [['Google Pay', 'gpay://upi/pay' + query]];
  return [];
}

async function openDirectUpiModal({ orderId, session, form, offline, recovered = false }) {
  if (['verified','manual_verified'].includes(session.status)) {
    localStorage.removeItem('sc_upi_checkout');
    sessionStorage.removeItem('sc_upi_checkout');
    finishCheckoutSuccess(orderId,form,{offline:false,paidItems:session.paidItems || [],message:verifiedAmountMessage(session.receivedPaise)});
    return;
  }
  const upiId = session.upiId || '6364541826-2@ibl';
  const payeeName = session.payeeName || 'SnapCart';
  const amountStr = (Number(session.expectedAmountPaise) / 100).toFixed(2);
  const upiUri = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(payeeName)}&am=${amountStr}&cu=INR&tr=${encodeURIComponent(session.merchantReference || orderId)}&tn=${encodeURIComponent('Order ' + orderId)}`;

  const backdrop = document.getElementById('upiBackdrop');
  const qrImg = document.getElementById('upiQrImg');
  const appLink = document.getElementById('upiAppLink');
  const mobileOptions = document.getElementById('upiMobileOptions');
  const choices = document.getElementById('upiAppChoices');
  const scanCode = document.getElementById('upiScanCode');
  const links = mobileUpiLinks(upiUri, navigator.userAgent);
  appLink.textContent = 'Open UPI App';
  const hidePaymentOptions = () => {
    mobileOptions.hidden = qrImg.hidden = appLink.hidden = copyBtn.hidden = true;
    appLink.removeAttribute('href');
    choices.replaceChildren();
  };
  const copyBtn = document.getElementById('upiCopyBtn');
  const closeBtn = document.getElementById('upiCloseBtn');
  const statusBox = document.getElementById('upiStatusBox');
  const statusMsg = document.getElementById('upiStatusMsg');
  const spinner = document.getElementById('upiSpinner');
  const timerEl = document.getElementById('upiTimerText');

  document.getElementById('upiAmountText').textContent = `₹${(Number(session.expectedAmountPaise) / 100).toLocaleString('en-IN',{minimumFractionDigits:2})}`;
  const adjustmentPaise = session.expectedAmountPaise - (session.baseAmountPaise ?? session.expectedAmountPaise);
  const adjustment = document.getElementById('upiAmountAdjustment');
  adjustment.hidden = false;
  document.getElementById('upiProductAmount').textContent = '₹'+((session.baseAmountPaise ?? session.expectedAmountPaise)/100).toFixed(2);
  document.getElementById('upiAdjustmentName').textContent = adjustmentPaise < 0 ? 'UPI discount' : 'Payment verification adjustment';
  adjustment.textContent = (adjustmentPaise < 0 ? '−' : '+')+'₹'+(Math.abs(adjustmentPaise)/100).toFixed(2);
  document.querySelector?.('.payment-help')?.removeAttribute('open');
  if (!recovered) document.getElementById('sumTotal').textContent = INR(session.expectedAmountPaise/100);
  document.getElementById('upiOrderIdText').textContent = orderId;
  document.getElementById('upiIdText').textContent = upiId;
  copyBtn.textContent = 'Copy UPI ID';
  const confirmAmount = document.getElementById('upiConfirmAmount');
  const mayShowQuote = session.quoteOnly ?? !recovered;
  const resumeOptions = !mayShowQuote && links.length > 0;
  confirmAmount.textContent = resumeOptions ? 'View existing QR and payment options' : 'Pay & Place Order';
  confirmAmount.hidden = (!mayShowQuote && !resumeOptions) || !['pending','checking','awaiting_confirmation'].includes(session.status);
  hidePaymentOptions();
  qrImg.removeAttribute('src');
  confirmAmount.onclick = () => {
    if (Date.now() >= Date.parse(session.expiresAt) || confirmAmount.hidden) return;
    confirmAmount.hidden = true;
    qrImg.hidden = appLink.hidden = copyBtn.hidden = false;
    appLink.href = upiUri;
    if (links.length) {
      for (const [label, href] of [...links, ['Other UPI apps', upiUri]]) {
        const link = document.createElement('a');
        link.className = 'btn btn-secondary';
        link.textContent = label;
        link.href = href;
        choices.append(link);
      }
      scanCode.onclick = () => {
        qrImg.hidden = false;
        scanCode.hidden = true;
        qrImg.scrollIntoView({block:'center'});
      };
      scanCode.hidden = false;
      qrImg.hidden = true;
      mobileOptions.hidden = false;
    }
    qrImg.setAttribute?.('aria-busy','true');
    const requestedAt = performance.now();
    qrImg.onerror = () => {
      qrImg.removeAttribute('aria-busy');
      if (!appLink.hidden) {
        qrImg.hidden = true;
        scanCode.hidden = true;
        setStatus('QR unavailable. Open your UPI app or copy the UPI ID.', 'warn');
      }
    };
    qrImg.onload = () => {
      qrImg.removeAttribute('aria-busy');
      console.info('[UPI QR]',{loadMs:Math.round(performance.now()-requestedAt)});
    };
    qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=480x480&margin=16&data=${encodeURIComponent(upiUri)}`;
    try {
      const saved=JSON.parse(localStorage.getItem('sc_pending_payment'));
      if (saved?.orderId===orderId) localStorage.setItem('sc_pending_payment',JSON.stringify({...saved,quoteOnly:false}));
    } catch {}
    setStatus('', 'info', true);
  };
  backdrop.hidden = false;

  const pollEvents = new AbortController();
  let pollTimer = null;
  let countdownTimer = null;
  const expiresMs = Date.parse(session.expiresAt || '') || (Date.now() + 15 * 60 * 1000);

  const setStatus = (text, kind = 'info', spinning = false, label = '') => {
    statusBox.hidden = false;
    statusBox.className = `upi-status-box ${kind}`;
    spinner.hidden = !spinning;
    const title = kind === 'ok' ? 'Payment successful' : kind === 'err' ? 'Payment unavailable' :
      kind === 'warn' ? 'Payment pending' : spinning ? 'Verifying payment' : 'Payment pending';
    statusMsg.textContent = label || (kind === 'ok' || !text ? title : title + ' · ' + text);
  };
  if (recovered) setStatus('Checking your existing payment. Keep your receipt and order ID.','info',true);
  else setStatus('Review your total before continuing.', 'info');

  const stopTimers = () => {
    pollEvents.abort();
    clearInterval(pollTimer);
    clearInterval(countdownTimer);
  };

  const updateCountdown = () => {
    const rem = Math.max(0, Math.floor((expiresMs - Date.now()) / 1000));
    const m = String(Math.floor(rem / 60)).padStart(2, '0');
    const s = String(rem % 60).padStart(2, '0');
    if (timerEl) timerEl.textContent = rem > 0 ? `Expires in ${m}:${s}` : 'Expired';
    if (rem <= 0) {
      hidePaymentOptions();
      confirmAmount.hidden = true;
      clearInterval(countdownTimer);
      setStatus('Payment window expired. Contact support if you paid.', 'err', false);
    }
  };
  updateCountdown();
  if (expiresMs > Date.now()) countdownTimer = setInterval(updateCountdown, 1000);

  const closeModal = (userCancelled = false) => {
    stopTimers();
    backdrop.hidden = true;
    if (userCancelled) {
      toast('Payment window closed. Order remains pending until verified.');
    }
  };

  closeBtn.onclick = () => closeModal(true);
  backdrop.onclick = (e) => {
    if (e.target === backdrop) closeModal(true);
  };
  copyBtn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(upiId);
      toast(`Copied ${upiId}`);
    } catch {
      toast(upiId);
    }
  };

  let completingOrder = false;
  const handleVerifyResult = (res) => {
    if (completingOrder) return true;
    if (['verified','manual_verified','manual_review','needs_utr','expired','amount_mismatch'].includes(res.status)) {
      hidePaymentOptions();
      confirmAmount.hidden = true;
    }
    if (res.ok && (res.status === 'verified' || res.status === 'manual_verified')) {
      completingOrder = true;
      stopTimers();
      localStorage.removeItem('sc_upi_checkout');
      sessionStorage.removeItem('sc_upi_checkout');
      setStatus(res.message || 'Your UPI payment has been verified successfully.', 'ok', false);
      setTimeout(() => {
        closeModal(false);
        localStorage.removeItem('sc_pending_payment');
        document.getElementById('resumePayment').hidden = true;
        finishCheckoutSuccess(orderId, form, {
          offline,paidItems:session.paidItems || [],
          message:verifiedAmountMessage(res.receivedPaise ?? session.expectedAmountPaise),
        });
      }, 900);
      return true;
    }
    if (res.status === 'manual_review') {
      setStatus(res.message || 'Manual review required. Contact support with your Order ID.', 'warn', false);
      return false;
    }
    if (res.status === 'needs_utr') {
      setStatus('Please contact support with your order ID so we can review the payment.', 'warn', false);
      stopTimers();
      return true;
    }
    if (res.status === 'awaiting_confirmation') {
      setStatus('Waiting for confirmation. Please do not pay again.', 'warn', true);
      return false;
    }
    if (res.status === 'failed') {
      stopTimers();
      hidePaymentOptions();
      confirmAmount.hidden = true;
      setStatus('', 'err', false, 'Payment failed. If debited, contact support with your order ID.');
      return true;
    }
    if (res.status === 'amount_mismatch') {
      stopTimers();
      setStatus(res.message || 'The received amount does not match the required payment amount. Please contact support.', 'err', false);
      return true;
    }
    stopTimers();
    setStatus(res.message || 'We could not verify this transaction reference. Please check and try again.', 'err', false);
    return true;
  };

  const referenceForm = document.getElementById('upiReferenceForm');
  const referenceResult = document.getElementById('upiReferenceResult');
  referenceForm.reset();
  referenceResult.textContent = '';
  const submitButton = referenceForm.querySelector('button');
  submitButton.disabled = false;
  referenceForm.onsubmit = async event => {
    event.preventDefault();
    if (submitButton.disabled) return;
    submitButton.disabled = true;
    const currentHandler = referenceForm.onsubmit;
    try {
      const response = await fetch('/api/upi/submit-reference', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({orderId,paymentToken:session.paymentToken,utr:referenceForm.elements.utr.value.trim()})
      });
      const result = await response.json();
      if (referenceForm.onsubmit !== currentHandler || backdrop.hidden) return;
      referenceResult.textContent = result.message || result.error || 'Reference check unavailable. Please try again.';
      if (result.ok) handleVerifyResult(result);
    } catch {
      if (referenceForm.onsubmit === currentHandler) referenceResult.textContent = 'Reference check unavailable. Please try again.';
    } finally {
      if (referenceForm.onsubmit === currentHandler) submitButton.disabled = false;
    }
  };

  const startPolling = () => {
    clearInterval(pollTimer);
    let checking = false;
    let nextCheck = 0;
    let retryUntil = 0;
    let failures = 0;
    const retryDelay = () => Math.min(5000 * 2**Math.min(failures++,3),30000);
    let delay = 5000;
    const check = async (force = false) => {
      if (checking || pollEvents.signal.aborted || backdrop.hidden || document.hidden || Date.now() < retryUntil || (!force && Date.now() < nextCheck)) return;
      checking = true;
      const started = Date.now();
      try {
        const r = await fetch('/api/upi/payment-status?orderId=' + encodeURIComponent(orderId), {signal:AbortSignal.timeout(12000),headers:{'X-Payment-Token':session.paymentToken}});
        if (!r.ok) {
          const retry = r.headers?.get('retry-after');
          const until = Number.isFinite(Number(retry)) ? Date.now()+Number(retry)*1000 : Date.parse(retry);
          if (Number.isFinite(until)) retryUntil = until;
          throw new Error('Verification unavailable');
        }
        const result = await r.json();
        if (backdrop.hidden || document.getElementById('upiOrderIdText').textContent !== orderId) return;
        const age = Date.now() - (Date.parse(session.createdAt) || (expiresMs-900000));
        const intervals = session.pollSeconds || [5,5,30];
        if (result.status === 'temporary_issue') delay = retryDelay();
        else {
          failures = 0;
          delay = intervals[age < 60000 ? 0 : age < 180000 ? 1 : 2]*1000;
        }
        if (result.status === 'manual_review' && expiresMs <= Date.now()) stopTimers();
        if (['temporary_issue','checking','pending'].includes(result.status)) setStatus(result.message, 'info', true);
        else if (result.status === 'awaiting_confirmation' && !confirmAmount.hidden) setStatus('Review your total before continuing.');
        else handleVerifyResult(result);
      } catch {
        if (!backdrop.hidden) setStatus('Verification temporarily unavailable. Please do not pay again.', 'warn', true);
        delay = retryDelay();
      } finally { checking = false; nextCheck = failures ? Date.now()+delay : Math.max(started+delay,Date.now()+1000); }
    };
    document.addEventListener('visibilitychange',()=>check(true),{signal:pollEvents.signal});
    window.addEventListener('pageshow',()=>check(true),{signal:pollEvents.signal});
    window.addEventListener('focus',()=>check(true),{signal:pollEvents.signal});
    pollTimer = setInterval(()=>check(),1000);
    check(true);
  };
  startPolling();
}

function verifiedAmountMessage(paise) {
  return Number.isSafeInteger(paise) ? 'Payment successful. INR '+(paise/100).toFixed(2)+' verified.' : 'Your UPI payment has been verified.';
}

function finishCheckoutSuccess(orderId, form, opts = {}) {
  if (!orderId || opts.offline) return;
  sessionStorage.setItem('sc_last_order', orderId);
  sessionStorage.setItem('sc_confirmation',opts.message || 'Order confirmed.');
  if (opts.paidItems) {
    const key = item=>JSON.stringify([String(item.id),item.size || '',item.variant||'']);
    const purchased = new Map(opts.paidItems.map(item=>[key(item),item.qty]));
    state.cart = state.cart.map(item=>({...item,qty:item.qty-(purchased.get(key(item)) || 0)})).filter(item=>item.qty>0);
  } else state.cart = [];
  persistCart();
  renderCart();
  form?.reset();
  const wrap = document.getElementById('payOptions');
  if (wrap) {
    wrap.querySelectorAll('.pay-card').forEach((c) => c.classList.toggle('selected', c.dataset.method === 'UPI'));
    const upiRadio = wrap.querySelector('input[value="UPI"]');
    if (upiRadio) upiRadio.checked = true;
  }
  go('success');
  const oid = document.getElementById('successOrderId');
  if (oid) oid.textContent = orderId;
  const msgEl = document.getElementById('successPayMsg');
  if (msgEl && opts.message) msgEl.textContent = opts.message;
  confetti();
  toast('Order confirmed');
}

async function handleTrack(e) {
  e.preventDefault();
  const id = document.getElementById('trackInput').value.trim().toUpperCase();
  const phoneLast4 = (document.getElementById('trackPhone')?.value || '').trim();
  const box = document.getElementById('trackResult');
  box.classList.add('show');
  box.innerHTML = '<div class="track-card-20"><p style="color:var(--text-sec)">Looking up order…</p></div>';
  if (!/^[0-9]{4}$/.test(phoneLast4)) {
    box.textContent='Enter the last four digits of your registered mobile number.';
    return;
  }
  let order;
  try { order = await trackOrder(id,phoneLast4); }
  catch { box.textContent='Tracking is temporarily unavailable. Please try again.'; return; }
  if (!order) {
    box.innerHTML = `<div class="track-card-20"><p style="color:#f87171;font-weight:700">Order not found.</p><p style="font-size:13px;color:var(--text-sec);margin-top:8px">Check the order ID and mobile digits, then try again.</p></div>`;
    return;
  }

  if (upiUnpaid(order)) {
    box.textContent='Payment Pending. Order tracking will be available after payment confirmation.';
    return;
  }
  const st = (order.order_status || 'pending').toLowerCase();
  const stages = [
    { key: 'placed', label: 'Order Placed' },
    { key: 'confirmed', label: 'Confirmed' },
    { key: 'packed', label: 'Packed' },
    { key: 'shipped', label: 'Shipped' },
    { key: 'delivered', label: 'Delivered' },
  ];
  const stageMap = {
    pending: 0,
    pending_payment: 0,
    pending_verification: 0,
    confirmed: 1,
    packed: 2,
    shipped: 3,
    out_for_delivery: 3,
    delivered: 4,
  };
  const isCancelled = st === 'cancelled' || st === 'payment_failed';
  const activeIdx = isCancelled ? -1 : (stageMap[st] ?? 0);
  const pct = activeIdx <= 0 ? 6 : Math.round((activeIdx / (stages.length - 1)) * 84) + 8;

  let displayTotal = Number(order.total) || 0;
  let displayQty = Number(order.quantity) || 0;
  if (Array.isArray(order.products) && order.products.length) {
    if (order.total == null) displayTotal = calcOrderTotal(order.products);
    displayQty = calcOrderQty(order.products);
  }
  const linesHtml = Array.isArray(order.products) && order.products.length
    ? order.products
        .map((p) => {
          const unit = Number(p.price) || 0;
          const q = parseInt(p.qty, 10) || 0;
          return `<div style="font-size:13px;color:var(--text-sec);margin-top:4px">• ${esc(p.name || 'Product')} — ${INR(unit)} × ${q} = <strong style="color:var(--text-main)">${INR(unit * q)}</strong></div>`;
        })
        .join('')
    : '';

  const truckSvg = `<svg width="24" height="18" viewBox="0 0 24 18" fill="currentColor"><path d="M1 2h13v10H1V2zm13 3h4.5L22 9v3h-8V5zM5.5 16a2 2 0 100-4 2 2 0 000 4zm12 0a2 2 0 100-4 2 2 0 000 4z"/></svg>`;

  const timelineHtml = isCancelled
    ? `<div style="margin:18px 0;padding:12px 16px;border-radius:12px;background:rgba(239,68,68,.15);color:#fca5a5;font-weight:600">Order Status: ${esc(st.replace(/_/g, ' '))}</div>`
    : `<div class="track-timeline">
        <div class="track-progress-bar"><div class="track-progress-fill" style="width:${pct}%"></div></div>
        <div class="track-truck-marker" style="left:${pct}%">${truckSvg}</div>
        ${stages
          .map((s, idx) => {
            const cls = idx < activeIdx ? 'done' : idx === activeIdx ? 'done current' : '';
            return `<div class="track-step ${cls}"><div class="dot">${idx <= activeIdx ? '✓' : idx + 1}</div><span>${s.label}</span></div>`;
          })
          .join('')}
      </div>`;

  box.innerHTML = `<div class="track-card-20">
    <div class="track-head-20">
      <div>
        <div style="font-size:12px;color:var(--text-sec)">Order ID</div>
        <h2 style="font-size:20px;margin:2px 0">${esc(order.order_id)}</h2>
        <div style="font-size:12px;color:var(--text-sec)">Placed ${order.created_at ? new Date(order.created_at).toLocaleString('en-IN') : '—'}</div>
      </div>
      <span class="badge ${st}">${esc(st.replace(/_/g, ' '))}</span>
    </div>
    ${timelineHtml}
    <div style="margin-top:12px">${linesHtml}</div>
    <div class="track-meta-grid">
      <div class="track-meta-box"><small>Payment Method</small><strong>${esc(order.payment_method || 'COD')}</strong></div>
      <div class="track-meta-box"><small>Total (${displayQty || 1} item)</small><strong>${INR(displayTotal)}</strong></div>
    </div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:18px">
      <a href="#contact" class="btn btn-secondary btn-sm" data-nav="contact">Need Help? Contact Support</a>
      <a href="#shop" class="btn btn-primary btn-sm" data-nav="home" data-scroll="shop">Continue Shopping</a>
    </div>
  </div>`;

  box.querySelectorAll('[data-nav]').forEach((a) => {
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      if (a.dataset.nav === 'home' && a.dataset.scroll) {
        location.hash = 'home';
        setTimeout(() => document.getElementById(a.dataset.scroll)?.scrollIntoView({ behavior: 'smooth' }), 80);
      } else {
        go(a.dataset.nav);
      }
    });
  });
}

/* ---------- Reviews / FAQ ---------- */
function productDetails(p) {
  document.getElementById('productCloseups')?.remove();
  const details=(p.images||[]).filter(src=>src.startsWith('assets/black-button-front/detail-'));
  if(details.length){
    const area=document.createElement('section');
    area.id='productCloseups';
    area.innerHTML='<strong>Fabric and button details</strong><small>Product photos supplied by the store</small>';
    area.append(photoStrip(details,'Product close-up'));
    document.getElementById('pdpReviewsSection').before(area);
  }
  showStaffReview(p.id);
  document.getElementById('pdpDesc').textContent = (p.description || '') +
    (p.images?.some(src=>src.endsWith('-mockup.png')) ? ' The illustration shows example colours and prints. Actual designs may differ.' : '');
  document.getElementById('pdpFeatures').innerHTML = (p.features || []).map(f=>'<li>'+esc(f)+'</li>').join('');
  const specs = Object.entries(p.specs || {}).filter(([,v]) => v != null && String(v).trim());
  const facts = rows => rows.map(([k,v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
  const general = specs.length ? specs : [['Category',p.category || 'Product'],['Product',p.name]];
  document.getElementById('quickFacts').innerHTML = facts(general.slice(0,4));
  document.getElementById('pdpSpecsGrid').innerHTML = facts(general);
  const maker = specs.filter(([k]) => /manufacturer|marketed by|origin|importer|brand/i.test(k));
  document.getElementById('makerFacts').innerHTML = facts(maker);
  const tabs = [['Specifications','pdpSpecsGrid'],['Description','pdpDesc'],['Manufacturer info','makerFacts']];
  const bar = document.querySelector('.detail-switch');
  bar.innerHTML = '';
  for (const [label,id] of tabs) {
    const el = document.getElementById(id);
    el.hidden = id !== 'pdpSpecsGrid';
    if (!el.textContent.trim()) continue;
    const btn = document.createElement('button');
    btn.type='button';
    btn.textContent=label;
    btn.setAttribute('aria-controls',id);
    btn.setAttribute('aria-pressed',String(!el.hidden));
    btn.onclick = () => {
      for (const b of bar.children) b.setAttribute('aria-pressed',String(btn===b));
      for (const [,key] of tabs) document.getElementById(key).hidden = key!==id;
    };
    bar.append(btn);
  }
  bar.hidden = bar.childElementCount < 2;
}

function reviewTopics(body){
  const topics={
    Fabric:/\b(fabric|material|cloth|cotton|thin|thick)\b/i,
    Colour:/\b(colou?rs?|shade|faded)\b/i,
    Fit:/\b(size|fit|fits|fitting|loose|tight|length)\b/i,
    Comfort:/\b(soft|comfortable|comfort|itchy|comfortably)\b/i,
    Stitching:/\b(stitching|threads?|seams?)\b/i,
    Value:/\b(price|value|money|expensive)\b/i,
    Quality:/\b(quality|durable|broke|broken)\b/i,
    Fragrance:/\b(smell|scent|fragrance)\b/i,
    Delivery:/\b(delivery|delivered|packaging|received)\b/i
  };
  return Object.keys(topics).filter(k=>topics[k].test(body));
}

function buyerFilters(rows){
  return {
    Latest:()=>true,
    Positive:r=>r.rating>=4,
    Negative:r=>r.rating<=2,
    ...Object.fromEntries([...new Set(rows.flatMap(r=>reviewTopics(r.body)))].map(t=>[t,r=>reviewTopics(r.body).includes(t)]))
  };
}

function bindBuyerFilters(box,rows){
  const group=box.querySelector('.buyer-filters');
  if(!group)return;
  const filters=buyerFilters(rows);
  const cards=box.querySelectorAll('.buyer-cards article');
  const select=box.querySelector('#buyerFilter');
  let current='Latest';
  function draw(){
    let visible=0;
    cards.forEach((card,i)=>{
      const match=select.value==='photos'?!!card.querySelector('img'):!select.value || rows[i].rating===Number(select.value);
      card.hidden=!match || !filters[current](rows[i]);
      if(!card.hidden)visible++;
    });
    for(const btn of group.children)btn.setAttribute('aria-pressed',String(btn.textContent===current));
    box.querySelector('#filterStatus').textContent=visible+' of '+rows.length+' reviews on this page';
  }
  for(const key of Object.keys(filters)){
    const btn=document.createElement('button');
    btn.type='button';
    btn.textContent=key;
    btn.onclick=()=>{current=key;draw();};
    group.append(btn);
  }
  select.onchange=draw;
  draw();
}

async function reviewPhoto(file) {
  if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size>5000000) throw Error();
  const image=await createImageBitmap(file);
  try {
    const canvas=document.createElement('canvas');
    const scale=Math.min(1,640/Math.max(image.width,image.height));
    canvas.width=Math.max(1,Math.round(image.width*scale));
    canvas.height=Math.max(1,Math.round(image.height*scale));
    canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
    for(const quality of [.8,.6,.4,.25]){
      const jpeg=canvas.toDataURL('image/jpeg',quality).split(',')[1];
      if(jpeg && jpeg.length<=136532)return jpeg;
    }
    throw Error();
  } finally {image.close();}
}

let feedbackRequest = 0;
async function renderReviews(page=0, notice='') {
  if (state.page !== 'product' || !state.product) return;
  const pid = String(state.product.id);
  const seq = ++feedbackRequest;
  const panel = document.getElementById('pdpReviewsSection');
  const link = document.getElementById('pdpRatingRow');
  const box = document.getElementById('buyerFeedback');
  link.hidden = true;
  box.textContent = 'Loading buyer reviews…';
  const jump = () => {panel.open=true; panel.scrollIntoView({block:'start'});};
  link.onclick = jump;
  let data,photos=true;
  try {
    try {
      data=await reviewRpc('product_feedback_photos',{pid,page_no:page});
    } catch(err) {
      if(!['PGRST202','42883'].includes(err.code))throw err;
      photos=false;
      data=await reviewRpc('product_feedback',{pid,page_no:page});
    }
    if (!Number.isInteger(data?.count) || !Array.isArray(data.entries) ||
        (data.count>0 && (!Array.isArray(data.distribution) || !Number.isFinite(data.average)))) {
      throw Object.assign(new Error('Invalid review response'),{code:'INVALID_RESPONSE'});
    }
  } catch (error) {
    if (seq!==feedbackRequest) return;
    if (['localhost','127.0.0.1','[::1]'].includes(location.hostname)) {
      const reasons = {PGRST202:'product_feedback RPC missing or schema cache stale',
        '42501':'Review RPC permission denied',INVALID_RESPONSE:'Unexpected review response'};
      const reason = reasons[error?.code] || (typeof supabase==='undefined' ? 'Supabase SDK unavailable'
        : !isSupabaseConfigured() ? 'Supabase configuration unavailable' : 'Review request failed');
      console.warn('[SnapCart reviews]',reason);
    }
    box.textContent = window.localCatalogue ? '' : 'Buyer reviews are currently unavailable.';
    return;
  }
  if (seq!==feedbackRequest) return;
  const {count,average,distribution,entries,submitted,eligible} = data;
  const total = count.toLocaleString('en-IN') + (count===1?' review':' reviews');
  link.hidden=false;
  link.textContent=count ? average.toFixed(1)+' ★  ·  '+total : 'No reviews yet';
  const summary = count ? `<div class="score-block"><div><strong>${average.toFixed(1)} ★</strong>
    <small>${total}<br>Verified buyers</small></div><div>${distribution.map((n,i)=>
    `<div class="score-line">${5-i} <progress aria-label="${5-i} stars" value="${n}" max="${count}"></progress> ${n}</div>`).join('')}</div></div>`
    : '<p>No buyer reviews yet.</p>';
  const form = submitted ? '<p>You’ve reviewed this product.</p>' : eligible ?
    `<details class="write-feedback"><summary>Write a review</summary>
    <form><label>Your rating<select required name="stars"><option value="">Select stars</option>
    ${[5,4,3,2,1].map(n=>`<option value="${n}">${'★'.repeat(n)} · ${n}/5</option>`).join('')}</select></label>
    <label>Your review<textarea required name="message" minlength="3" maxlength="1200" placeholder="What worked well? What could be better?"></textarea></label>
    <small>Public review. Leave out personal and order details.</small>
    ${photos?'<label>Public product photo (optional) <input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label><small>Share only your own photo without personal details. Maximum 5 MB.</small>':''}
    <button class="btn btn-primary">Post review</button><p role="alert"></p></form></details>`
    : '<p>Reviews are open to buyers after delivery.</p>' + (!state.user?'<button class="review-link" id="reviewLogin">Sign in to review</button>':'');
  box.innerHTML = summary + (notice?'<p role="status">'+esc(notice)+'</p>':'') + form +
   (entries.length>1?'<div class="buyer-filters" role="group" aria-label="Reviews on this page"></div><label>Filter this page <select id="buyerFilter"><option value="">All ratings</option>'+[5,4,3,2,1].map(n=>'<option value="'+n+'">'+n+' ★</option>').join('')+'<option value="photos">With photos</option></select></label><p role="status" id="filterStatus"></p>':'')+
   '<div class="buyer-cards">'+entries.map(r=>`<article><header><b aria-label="${r.rating} out of 5 stars">${"★".repeat(r.rating)}<span>${"☆".repeat(5-r.rating)}</span> · ${r.rating}.0</b> Verified buyer</header>
    <p>${esc(r.body)}</p>${r.jpeg && /^\/9j\/[A-Za-z0-9+/]+=*$/.test(r.jpeg)?'<img class="buyer-photo" loading="lazy" alt="Buyer’s product photo" src="data:image/jpeg;base64,'+r.jpeg+'">':''}<small>${new Date(r.posted).toLocaleDateString('en-IN',{dateStyle:'medium'})}</small>
    ${r.reply?`<blockquote><strong>SnapCart reply</strong><p>${esc(r.reply)}</p></blockquote>`:''}</article>`).join('')+'</div>'+
    (page?'<button class="review-link" data-step="-1">Previous</button>':'')+
    ((page+1)*10<count?'<button class="review-link" data-step="1">Next reviews</button>':'');
  bindBuyerFilters(box,entries);
  box.querySelectorAll('[data-step]').forEach(b=>b.onclick=()=>{renderReviews(page+Number(b.dataset.step));jump();});
  box.querySelector('#reviewLogin')?.addEventListener('click',()=>document.getElementById('authModal').hidden=false);
  box.querySelector('form')?.addEventListener('submit',async e=>{
    e.preventDefault();
    const f=e.currentTarget, msg=f.elements.message.value.trim(), error=f.querySelector('[role=alert]');
    if(msg.length<3){error.textContent='Enter at least three characters.';return;}
    f.querySelector('button').disabled=true;
    try {
      const args={pid,stars:Number(f.elements.stars.value),message:msg};
      const file=f.elements.photo?.files[0];
      if(file){
        try { args.jpeg=await reviewPhoto(file); }
        catch {error.textContent='Choose a smaller JPEG, PNG or WebP photo up to 5 MB.';return;}
        if(seq!==feedbackRequest)return;
      }
      await reviewRpc(file?'submit_buyer_photo':'submit_buyer_review',args);
      if(seq===feedbackRequest) renderReviews(0,'Thank you. Your review was published.');
    } catch(err) {
      if(err.code==='23505' && seq===feedbackRequest) return renderReviews();
      error.textContent='Could not post. Check your sign-in and delivered order, then retry.';
      f.querySelector('button').disabled=false;
    }
  });
}

function initFAQ() {
  const items = [
    ['How long does delivery take?', 'Orders ship within 24 hours and arrive in 3–6 business days across India.'],
    ['Is COD available?', 'Yes. Cash on Delivery is available on all orders.'],
    ['What is your return policy?', '7-day easy returns on unused products in original packaging. Damaged items replaced free.'],
    ['How do I track my order?', 'Use Track Order in the menu and enter your Order ID from checkout.'],
    ['Are batteries included?', 'AAA batteries are not included due to shipping rules.'],
    ['How do I contact support?', 'Open Contact & Support from the menu to choose a topic or write a message.'],
  ];
  const box = document.getElementById('faqList');
  if (!box) return;
  box.innerHTML = items
    .map(
      ([q, a]) => `<div class="faq-item">
      <button type="button" class="faq-q">${esc(q)}<span class="faq-ico">+</span></button>
      <div class="faq-a"><p>${esc(a)}</p></div>
    </div>`
    )
    .join('');
  box.querySelectorAll('.faq-q').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = btn.closest('.faq-item');
      const open = item.classList.contains('open');
      box.querySelectorAll('.faq-item').forEach((i) => i.classList.remove('open'));
      if (!open) item.classList.add('open');
    });
  });
}

/* ---------- UX extras ---------- */
function initReveal() {
  const els = document.querySelectorAll('[data-reveal]:not(.in)');
  if (!('IntersectionObserver' in window)) {
    els.forEach((el) => el.classList.add('in'));
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) {
          en.target.classList.add('in');
          io.unobserve(en.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: '0px 0px -24px 0px' }
  );
  els.forEach((el) => io.observe(el));
}

function initSticky() {
  const sticky = document.getElementById('stickyBuy');
  const buy = document.querySelector('.buy-row');
  if (!sticky || !buy || !('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver(
    ([en]) => {
      if (innerWidth > 768) {
        sticky.style.opacity = '0';
        sticky.style.pointerEvents = 'none';
        return;
      }
      sticky.style.opacity = en.isIntersecting ? '0' : '1';
      sticky.style.pointerEvents = en.isIntersecting ? 'none' : 'auto';
    },
    { threshold: 0.15 }
  );
  io.observe(buy);
}

function initSupport() {
  document.getElementById('supportFab')?.addEventListener('click', () => go('contact'));
}

function initFlashTimer() {
  const el = document.getElementById('flashTimer');
  if (!el || el.dataset.on) return;
  el.dataset.on = '1';
  const end = Date.now() + 14 * 3600 * 1000;
  const tick = () => {
    const d = Math.max(0, end - Date.now());
    const h = String((d / 3600000) | 0).padStart(2, '0');
    const m = String(((d % 3600000) / 60000) | 0).padStart(2, '0');
    const s = String(((d % 60000) / 1000) | 0).padStart(2, '0');
    el.textContent = `${h}:${m}:${s}`;
  };
  tick();
  setInterval(tick, 1000);
}

function toast(msg) {
  const wrap = document.getElementById('toastWrap');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .3s';
    setTimeout(() => el.remove(), 300);
  }, 2600);
}

function confetti() {
  const canvas = document.getElementById('confetti');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const colors = ['#0071e3', '#2997ff', '#34c759', '#ff9500', '#ff3b30'];
  const pcs = Array.from({ length: 100 }, () => ({
    x: Math.random() * canvas.width,
    y: Math.random() * -canvas.height,
    w: 6 + Math.random() * 6,
    h: 8 + Math.random() * 8,
    c: colors[(Math.random() * colors.length) | 0],
    vy: 2 + Math.random() * 3,
    vx: -1 + Math.random() * 2,
    r: Math.random() * Math.PI,
    vr: -0.1 + Math.random() * 0.2,
  }));
  let f = 0;
  (function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    pcs.forEach((p) => {
      p.x += p.vx;
      p.y += p.vy;
      p.r += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.globalAlpha = 1 - f / 140;
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    });
    f++;
    if (f < 140) requestAnimationFrame(draw);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  })();
}

window.go = go;
window.openCart = openCart;
window.closeCart = closeCart;


/* ---------- Lightweight 3D Tilt & Depth Effects ---------- */
function init3DEffects() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (window.matchMedia('(pointer: coarse)').matches) return;

  const targets = document.querySelectorAll('.hero-img-wrap, .p-card, .f-card, .trust-card, .gallery-main');
  targets.forEach((el) => {
    if (el.dataset.tiltBound) return;
    el.dataset.tiltBound = '1';

    const maxTilt = el.classList.contains('hero-img-wrap') ? 10 : el.classList.contains('gallery-main') ? 8 : 11;
    let rafId = 0;

    el.addEventListener('pointermove', (e) => {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = (e.clientX - rect.left) / rect.width;
      const py = (e.clientY - rect.top) / rect.height;
      const rx = (0.5 - py) * maxTilt * 2;
      const ry = (px - 0.5) * maxTilt * 2;

      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        el.classList.add('tilting');
        el.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`);
        el.style.setProperty('--my', `${(py * 100).toFixed(1)}%`);
        el.style.transform = `perspective(950px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateY(-4px) scale3d(1.02,1.02,1.02)`;
      });
    });

    el.addEventListener('pointerleave', () => {
      cancelAnimationFrame(rafId);
      el.classList.remove('tilting');
      el.style.transform = '';
    });
  });
}


/* ---------- SnapCart 2.0 Interactive Helpers ---------- */
function renderPdpModel(p) {
  const wrap = document.getElementById('pdpModelWrap');
  if (!wrap) return;
  const url = String(p?.model_3d_url || '').trim();
  if (!url) {
    wrap.hidden = true;
    wrap.innerHTML = '';
    return;
  }
  wrap.hidden = false;
  if (!window.customElements?.get('model-viewer')) {
    const s = document.createElement('script');
    s.type = 'module';
    s.src = 'https://cdn.jsdelivr.net/npm/@google/model-viewer@3.5.0/dist/model-viewer.min.js';
    document.head.appendChild(s);
  }
  wrap.innerHTML = `<model-viewer src="${esc(url)}" alt="${esc(p.name)} 3D view" camera-controls auto-rotate shadow-intensity="1" style="width:100%;height:100%;background:transparent"></model-viewer>`;
}

function renderRelatedProducts(p) {
  const sec = document.getElementById('pdpRelatedSection');
  const grid = document.getElementById('grid-related');
  if (!sec || !grid) return;
  const others = (state.products || []).filter((x) => x.slug !== p.slug);
  const sameCat = others.filter((x) => x.category === p.category);
  const list = (sameCat.length ? sameCat : others).slice(0, 4);
  sec.hidden = !list.length;
  if (list.length) {
    grid.innerHTML = list.map(cardHTML).join('');
    grid.querySelectorAll('[data-qv]').forEach((b) => (b.onclick = () => openQuickView(b.dataset.qv)));
    grid.querySelectorAll('[data-wish]').forEach((b) => (b.onclick = () => toggleWishlist(b.dataset.wish)));
  }
}

function initShopControls() {
  document.getElementById('shopSort')?.addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    renderGrids();
  });
}

function initSearch() {
  const modal = document.getElementById('searchModal');
  const input = document.getElementById('searchInput');
  const results = document.getElementById('searchResults');
  const btn = document.getElementById('searchBtn');
  const close = document.getElementById('searchClose');
  if (!modal || !input || !results) return;

  const renderResults = (q) => {
    const term = String(q || '').toLowerCase().trim();
    const list = (state.products || []).filter(
      (p) =>
        !term ||
        p.name.toLowerCase().includes(term) ||
        (p.category || '').toLowerCase().includes(term) ||
        (p.description || '').toLowerCase().includes(term)
    );
    results.innerHTML = list.length
      ? list
          .slice(0, 12)
          .map(
            (p) => `<button type="button" class="search-item" data-s-slug="${esc(p.slug)}">
              <img src="${esc(p.images?.[0] || 'assets/images/product-front.png')}" alt="" />
              <div>
                <div style="font-weight:700;font-size:14px">${esc(p.name)}</div>
                <div style="font-size:12px;color:var(--g500)">${esc(p.category || 'General')} · ${INR(p.price)}</div>
              </div>
            </button>`
          )
          .join('')
      : '<p style="color:var(--g500);padding:12px">No matching products found.</p>';

    results.querySelectorAll('[data-s-slug]').forEach((el) => {
      el.onclick = () => {
        modal.hidden = true;
        go('product/' + el.dataset.sSlug);
      };
    });
  };

  const open = () => {
    modal.hidden = false;
    renderResults('');
    setTimeout(() => input.focus(), 40);
  };
  btn?.addEventListener('click', open);
  close?.addEventListener('click', () => (modal.hidden = true));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.hidden = true;
  });
  input.addEventListener('input', () => renderResults(input.value));
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      open();
    } else if (e.key === 'Escape' && !modal.hidden) {
      modal.hidden = true;
    }
  });
}

function toggleWishlist(slug) {
  const idx = state.wishlist.indexOf(slug);
  if (idx >= 0) {
    state.wishlist.splice(idx, 1);
    toast('Removed from wishlist');
  } else {
    state.wishlist.push(slug);
    toast('Saved to wishlist');
  }
  try {
    localStorage.setItem('sc_wishlist_v1', JSON.stringify(state.wishlist));
  } catch (_) {}
  if (state.product?.slug === slug) {
    document.getElementById('wishBtnPdp')?.setAttribute('aria-pressed', String(state.wishlist.includes(slug)));
  }
  renderWishlistBadge();
  renderGrids();
  renderWishlistDrawer();
}

function renderWishlistBadge() {
  const b = document.getElementById('wishBadge');
  if (b) b.textContent = String(state.wishlist.length);
}

function renderWishlistDrawer() {
  const body = document.getElementById('wishBody');
  if (!body) return;
  const items = (state.products || []).filter((p) => state.wishlist.includes(p.slug));
  body.innerHTML = items.length
    ? items
        .map(
          (p) => `<div class="cart-item">
            <img src="${esc(p.images?.[0] || 'assets/images/product-front.png')}" alt="" />
            <div style="flex:1">
              <div style="font-weight:700;font-size:14px">${esc(p.name)}</div>
              <div style="font-size:13px;color:var(--g500)">${INR(p.price)}</div>
              <div style="display:flex;gap:8px;margin-top:8px">
                <button type="button" class="btn btn-primary btn-sm" onclick="addToCartBySlug('${esc(p.slug)}')">Add to Cart</button>
                <button type="button" class="btn btn-secondary btn-sm" onclick="toggleWishlist('${esc(p.slug)}')">Remove</button>
              </div>
            </div>
          </div>`
        )
        .join('')
    : '<div class="empty" style="padding:40px 16px;text-align:center;color:var(--g400)">Your wishlist is empty.</div>';
}

function initWishlist() {
  const drawer = document.getElementById('wishDrawer');
  const overlay = document.getElementById('wishOverlay');
  const open = () => {
    renderWishlistDrawer();
    drawer?.classList.add('open');
    overlay?.classList.add('open');
  };
  const close = () => {
    drawer?.classList.remove('open');
    overlay?.classList.remove('open');
  };
  document.getElementById('wishBtn')?.addEventListener('click', open);
  document.getElementById('wishClose')?.addEventListener('click', close);
  overlay?.addEventListener('click', close);
  renderWishlistBadge();
}

function openQuickView(slug) {
  const p = (state.products || []).find((x) => x.slug === slug);
  const modal = document.getElementById('quickViewModal');
  if (!p || !modal) return;
  const off = discountOf(p);
  document.getElementById('qvImg').src = p.images?.[0] || 'assets/images/product-front.png';
  document.getElementById('qvCat').textContent = p.category || 'General';
  document.getElementById('qvTitle').textContent = p.name;
  document.getElementById('qvPrice').textContent = INR(p.price);
  const was = document.getElementById('qvWas');
  if (was) {
    was.hidden = !(p.original_price > p.price);
    was.textContent = INR(p.original_price);
  }
  const offEl = document.getElementById('qvOff');
  if (offEl) {
    offEl.hidden = !off;
    offEl.textContent = `${off}% OFF`;
  }
  document.getElementById('qvDesc').textContent = p.description || p.tagline || '';
  const addBtn = document.getElementById('qvAddCart');
  addBtn.disabled = p.stock <= 0;
  addBtn.textContent = p.stock <= 0 ? 'Sold Out' : 'Add to Cart';
  addBtn.onclick = () => {
    addToCart(p, 1);
    modal.hidden = true;
  };
  const viewLink = document.getElementById('qvViewFull');
  viewLink.href = `#product/${p.slug}`;
  viewLink.onclick = () => {
    modal.hidden = true;
  };
  modal.hidden = false;
}

function initQuickView() {
  const modal = document.getElementById('quickViewModal');
  document.getElementById('qvClose')?.addEventListener('click', () => (modal.hidden = true));
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) modal.hidden = true;
  });
}

function initNewsletter() {
  document.getElementById('newsletterForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    toast('Subscribed! You will receive new drop & deal alerts.');
    e.target.reset();
  });
}

window.addToCartBySlug = (slug) => {
  const p = (state.products || []).find((x) => x.slug === slug);
  if (p) addToCart(p, 1);
};
window.toggleWishlist = toggleWishlist;


/* ---------- Customer Account, Saved Addresses, My Orders, Invoice & PIN Lookup ---------- */
async function initCustomerSystem() {
  document.getElementById('cartContinueBtn')?.addEventListener('click', closeCart);

  const session = typeof getCustomerSession === 'function' ? await getCustomerSession() : null;
  state.user = session?.user || null;
  if (state.user && state.page==='orders') renderMyOrdersPage();
  if (state.user && state.page==='order-detail') renderOrderDetailPage(location.hash.split('/')[1]);

  if (state.user && typeof fetchCustomerCart === 'function') {
    const cloudCart = await fetchCustomerCart(state.user.id);
    if (cloudCart && cloudCart.length && !state.cart.length) {
      state.cart = cloudCart;
      persistCart();
      renderCart();
    }
  }

  renderAccountMenu();

  const accBtn = document.getElementById('accountBtn');
  const accMenu = document.getElementById('accountMenu');
  accBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (accMenu) accMenu.hidden = !accMenu.hidden;
  });
  document.addEventListener('click', (e) => {
    if (accMenu && !accMenu.hidden && !e.target.closest('#accountWrap')) {
      accMenu.hidden = true;
    }
  });

  // Auth Modal
  const modal = document.getElementById('authModal');
  // The isolated catalogue has no Auth client. Never collect credentials here.
  if (window.localCatalogue && modal) {
    const dialog = modal.querySelector('[role="dialog"]');
    const close = document.getElementById('authClose');
    const notice = document.createElement('div');
    notice.innerHTML = `
      <h2 id="previewAccountTitle" style="padding-right:40px">Customer accounts</h2>
      <p style="margin:14px 0 20px">This local preview only shows the catalogue. To sign in or create an account, open the live SnapCart store.</p>
      <a class="btn btn-primary btn-block" href="https://snap-cart-eight.vercel.app/#account" target="_blank" rel="noopener noreferrer">Open live store in a new tab</a>`;
    dialog.setAttribute('aria-labelledby', 'previewAccountTitle');
    dialog.replaceChildren(close, notice);
  }
  const tabIn = document.getElementById('authTabIn');
  const tabUp = document.getElementById('authTabUp');
  const inForm = document.getElementById('authInForm');
  const upForm = document.getElementById('authUpForm');

  document.getElementById('authClose')?.addEventListener('click', () => (modal.hidden = true));
  document.getElementById('openAuthFromAccount')?.addEventListener('click', () => (modal.hidden = false));
  tabIn?.addEventListener('click', () => {
    tabIn.classList.add('on');
    tabUp.classList.remove('on');
    inForm.style.display = '';
    upForm.style.display = 'none';
  });
  tabUp?.addEventListener('click', () => {
    tabUp.classList.add('on');
    tabIn.classList.remove('on');
    upForm.style.display = '';
    inForm.style.display = 'none';
  });

  inForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await customerSignIn({
      email: document.getElementById('authInEmail').value.trim(),
      password: document.getElementById('authInPass').value,
    });
    if (!res.success) return toast(res.error || 'Sign in failed');
    state.user = res.user;
    modal.hidden = true;
    toast('Signed in!');
    renderAccountMenu();
    if (state.page === 'account') renderAccountPage();
    if (state.page === 'orders') renderMyOrdersPage();
    if (state.page === 'checkout') loadCheckoutSavedAddresses();
  });

  upForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await customerSignUp({
      fullName: document.getElementById('authUpName').value.trim(),
      phone: document.getElementById('authUpPhone').value.trim(),
      email: document.getElementById('authUpEmail').value.trim(),
      password: document.getElementById('authUpPass').value,
    });
    if (!res.success) return toast(res.error || 'Registration failed');
    modal.hidden = true;
    if (res.needsConfirm) {
      toast('Account created! Check your email to verify.');
    } else {
      state.user = res.user;
      toast('Welcome to SnapCart!');
      renderAccountMenu();
      if (state.page === 'account') renderAccountPage();
    }
  });

  document.getElementById('authForgotBtn')?.addEventListener('click', async () => {
    const email = document.getElementById('authInEmail').value.trim() || prompt('Enter your account email:');
    if (!email) return;
    const res = await customerResetPassword(email);
    toast(res.success ? 'Password reset email sent!' : res.error || 'Could not send reset email');
  });

  document.getElementById('authGoogleBtn')?.addEventListener('click', async () => {
    const res = await customerGoogleSignIn();
    if (!res.success) toast(res.error || 'Google sign-in unavailable');
  });

  document.getElementById('accLogoutBtn')?.addEventListener('click', async () => {
    await customerSignOut();
    state.user = null;
    toast('Signed out');
    renderAccountMenu();
    renderAccountPage();
  });

  // My Orders filter & search
  document.getElementById('myOrdersFilters')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-of]');
    if (!btn) return;
    document.querySelectorAll('#myOrdersFilters [data-of]').forEach((b) => b.classList.remove('on'));
    btn.classList.add('on');
    state.orderFilter = btn.dataset.of;
    renderMyOrdersList();
  });
  document.getElementById('myOrdersSearch')?.addEventListener('input', (e) => {
    state.orderQuery = e.target.value;
    renderMyOrdersList();
  });

  // Success Receipt button
  document.getElementById('successReceiptBtn')?.addEventListener('click', () => {
    const id = sessionStorage.getItem('sc_last_order');
    if (id) downloadOrderReceipt(id);
  });
}

function renderAccountMenu() {
  renderReviews();
  const menu = document.getElementById('accountMenu');
  if (!menu) return;
  if (!state.user) {
    menu.innerHTML = `
      <div class="am-head">Guest Customer</div>
      <button type="button" id="amSignIn">Sign In</button>
      <button type="button" id="amCreate">Create Account</button>
      <a href="#track" data-nav="track">Track Order</a>
      <button type="button" id="amWish">Wishlist</button>
      <button type="button" id="amCart">Shopping Cart</button>
    `;
    menu.querySelector('#amSignIn').onclick = () => {
      menu.hidden = true;
      document.getElementById('authModal').hidden = false;
      document.getElementById('authTabIn')?.click();
    };
    menu.querySelector('#amCreate').onclick = () => {
      menu.hidden = true;
      document.getElementById('authModal').hidden = false;
      document.getElementById('authTabUp')?.click();
    };
  } else {
    menu.innerHTML = `
      <div class="am-head">${esc(state.user.email || 'Account')}</div>
      <a href="#account" data-nav="account">My Profile &amp; Addresses</a>
      <a href="#orders" data-nav="orders">My Orders</a>
      <a href="#track" data-nav="track">Track Order</a>
      <button type="button" id="amWish">Wishlist</button>
      <button type="button" id="amCart">Shopping Cart</button>
      <a href="#contact" data-nav="contact">Help &amp; Support</a>
      <button type="button" id="amLogout" style="color:#f87171">Logout</button>
    `;
    menu.querySelector('#amLogout').onclick = async () => {
      menu.hidden = true;
      await customerSignOut();
      state.user = null;
      toast('Signed out');
      renderAccountMenu();
      go('home');
    };
  }
  menu.querySelector('#amWish')?.addEventListener('click', () => {
    menu.hidden = true;
    document.getElementById('wishBtn')?.click();
  });
  menu.querySelector('#amCart')?.addEventListener('click', () => {
    menu.hidden = true;
    openCart();
  });
  menu.querySelectorAll('[data-nav]').forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      menu.hidden = true;
      go(a.dataset.nav);
    };
  });
}

async function renderAccountPage() {
  const out = document.getElementById('accountLoggedOut');
  const inn = document.getElementById('accountLoggedIn');
  if (!out || !inn) return;
  if (!state.user) {
    out.style.display = '';
    inn.style.display = 'none';
    return;
  }
  out.style.display = 'none';
  inn.style.display = '';

  const prof = (await fetchCustomerProfile(state.user.id)) || {};
  document.getElementById('profName').value = prof.full_name || state.user.user_metadata?.full_name || '';
  document.getElementById('profPhone').value = prof.phone || state.user.user_metadata?.phone || '';
  document.getElementById('profEmail').value = state.user.email || '';

  document.getElementById('profileForm').onsubmit = async (e) => {
    e.preventDefault();
    const res = await saveCustomerProfile(state.user.id, {
      full_name: document.getElementById('profName').value,
      phone: document.getElementById('profPhone').value,
      email: state.user.email,
    });
    toast(res.success ? 'Profile updated' : res.error || 'Failed to save');
  };

  const renderAddresses = async () => {
    const addrs = await fetchCustomerAddresses(state.user.id);
    const list = document.getElementById('addrList');
    list.innerHTML = addrs.length
      ? addrs
          .map(
            (a) => `<div class="saved-addr-card ${a.is_default ? 'on' : ''}">
              <div>
                <strong>${esc(a.label || 'Home')} ${a.is_default ? '(Default)' : ''}</strong>
                <div style="font-size:13px;color:var(--text-sec)">${esc(a.full_name)} · ${esc(a.phone)}</div>
                <div style="font-size:13px;color:var(--text-sec)">${esc(a.house)}, ${esc(a.street)}, ${esc(a.city)}, ${esc(a.state)} — ${esc(a.pincode)}</div>
              </div>
              <div style="display:flex;gap:6px">
                <button type="button" class="btn btn-secondary btn-sm" data-del-addr="${esc(a.id)}">Delete</button>
              </div>
            </div>`
          )
          .join('')
      : '<p style="color:var(--text-sec);font-size:13px">No saved addresses yet.</p>';

    list.querySelectorAll('[data-del-addr]').forEach((b) => {
      b.onclick = async () => {
        await deleteCustomerAddress(state.user.id, b.dataset.delAddr);
        toast('Address deleted');
        renderAddresses();
      };
    });
  };
  renderAddresses();

  const form = document.getElementById('addrForm');
  document.getElementById('addAddrBtn').onclick = () => {
    form.reset();
    document.getElementById('addrId').value = '';
    form.style.display = '';
  };
  document.getElementById('cancelAddrBtn').onclick = () => (form.style.display = 'none');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const res = await saveCustomerAddress(state.user.id, {
      id: document.getElementById('addrId').value || undefined,
      label: document.getElementById('addrLabel').value,
      full_name: document.getElementById('addrName').value,
      phone: document.getElementById('addrPhone').value,
      pincode: document.getElementById('addrPin').value,
      house: document.getElementById('addrHouse').value,
      street: document.getElementById('addrStreet').value,
      city: document.getElementById('addrCity').value,
      state: document.getElementById('addrState').value,
      is_default: document.getElementById('addrDef').checked,
    });
    if (res.success) {
      form.style.display = 'none';
      toast('Address saved');
      renderAddresses();
    } else toast(res.error || 'Could not save address');
  };
}

function upiUnpaid(o) { return o.payment_method==='UPI' && o.payment_status!=='paid'; }
const orderChecks = new Map();
async function checkOrderPayment(id) {
  if (Date.now()-(orderChecks.get(id) || 0)<15000) return;
  orderChecks.set(id,Date.now());
  const session=await getCustomerSession();
  if (!session?.access_token) return;
  try {
    const result=await fetch('/api/upi/payment-status?orderId='+encodeURIComponent(id),{
      headers:{Authorization:'Bearer '+session.access_token},signal:AbortSignal.timeout(12000)});
    if (!result.ok) return;
    const status=await result.json();
    if (status.ok && ['verified','manual_verified'].includes(status.status) && state.page==='orders' && state.user?.id===session.user.id) {
      const updated=await fetchCustomerOrders(session.user.id);
      if (state.user?.id!==session.user.id) return;
      state.customerOrders=updated;
      renderMyOrdersList();
    }
  } catch { /* A later status check can retry. */ }
}
async function renderMyOrdersPage() {
  const wrap = document.getElementById('myOrdersList');
  if (!wrap) return;
  wrap.innerHTML = '<div class="order-card-20"><p style="color:var(--text-sec)">Loading your orders…</p></div>';

  if (state.user) {
    const owner=state.user.id;
    const orders=await fetchCustomerOrders(owner);
    if (state.user?.id!==owner) return;
    state.customerOrders=orders;
  } else {
    state.customerOrders = [];
  }
  renderMyOrdersList();
  for (const order of state.customerOrders.filter(upiUnpaid).slice(0,3)) checkOrderPayment(order.order_id);
}

function renderMyOrdersList() {
  const wrap = document.getElementById('myOrdersList');
  if (!wrap) return;
  if (!state.user) {
    wrap.innerHTML = `<div class="order-card-20" style="text-align:center;padding:32px">
      <h3>Sign in to view your permanent order history</h3>
      <p style="color:var(--text-sec);margin:8px 0 16px">Guest orders can also be checked anytime on Track Order.</p>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button type="button" class="btn btn-primary" onclick="document.getElementById('authModal').hidden=false">Sign In</button>
        <a href="#track" class="btn btn-secondary" onclick="event.preventDefault();go('track')">Track Guest Order</a>
      </div>
    </div>`;
    return;
  }

  let list = [...(state.customerOrders || [])];
  const f = state.orderFilter || 'all';
  if (f === 'active') list = list.filter((o) => !['delivered', 'cancelled', 'returned'].includes((o.order_status || '').toLowerCase()));
  else if (f !== 'all') list = list.filter((o) => (o.order_status || '').toLowerCase() === f);

  const q = (state.orderQuery || '').toLowerCase().trim();
  if (q) {
    list = list.filter((o) =>
      o.order_id.toLowerCase().includes(q) ||
      (o.products || []).some((p) => (p.name || '').toLowerCase().includes(q))
    );
  }

  wrap.innerHTML = list.length
    ? list
        .map((o) => {
          const st = (o.order_status || 'pending').toLowerCase();
          const items = (o.products || [])
            .map(
              (p) => `<div class="order-line-item">
                <img src="${esc(p.image || 'assets/images/product-front.png')}" alt="" />
                <div>
                  <div style="font-weight:700;font-size:14px">${esc(p.name)}</div>
                  <div style="font-size:12px;color:var(--text-sec)">Qty: ${p.qty} · ${INR(p.price)}</div>
                </div>
              </div>`
            )
            .join('');
          const canCancel = ['pending', 'pending_payment', 'confirmed'].includes(st);
          const canReturn = st === 'delivered';
          return `<div class="order-card-20">
            <div class="order-card-head">
              <div>
                <strong>${esc(o.order_id)}</strong>
                <div style="font-size:12px;color:var(--text-sec)">${o.created_at ? new Date(o.created_at).toLocaleString('en-IN') : ''} · ${esc(o.payment_method || 'COD')}${o.payment_method==='UPI' ? (upiUnpaid(o) ? ' · Payment Pending' : ' · Payment Successful') : ''}</div>
              </div>
              <div style="text-align:right">
                <span class="badge ${st}">${esc(st.replace(/_/g, ' '))}</span>
                <div style="font-weight:800;margin-top:4px">${INR(o.total)}</div>
              </div>
            </div>
            <div class="order-card-items">${items}</div>
            <div class="order-card-actions">
              <button type="button" class="btn btn-primary btn-sm" onclick="go('order-detail/${esc(o.order_id)}')">View Details</button>
${upiUnpaid(o) ? `<span>Payment Pending. Invoice will be available after payment confirmation. Order tracking will be available after payment confirmation.</span><button type="button" onclick="checkOrderPayment('${esc(o.order_id)}')">Check Payment Status</button>` : `              <button type="button" class="btn btn-secondary btn-sm" onclick="document.getElementById('trackInput').value='${esc(o.order_id)}';go('track')">Track</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="downloadOrderReceipt('${esc(o.order_id)}')">Invoice</button>`}
              ${canCancel ? `<button type="button" class="btn btn-secondary btn-sm" onclick="requestOrderAction('${esc(o.order_id)}','cancel')">Cancel</button>` : ''}
              ${canReturn ? `<button type="button" class="btn btn-secondary btn-sm" onclick="requestOrderAction('${esc(o.order_id)}','return')">Return</button>` : ''}
            </div>
          </div>`;
        })
        .join('')
    : '<div class="order-card-20" style="text-align:center;padding:36px;color:var(--text-sec)">No orders found for this filter.</div>';
}

async function renderOrderDetailPage(orderId) {
  const wrap = document.getElementById('orderDetailWrap');
  if (!wrap) return;
  let order;
  if (state.user) {
    state.customerOrders = await fetchCustomerOrders(state.user.id);
    order = state.customerOrders.find((o) => o.order_id === orderId);
  }
  if (!order) {
    wrap.innerHTML = '<div class="order-card-20"><p style="color:#f87171">Order not found or you do not have permission to view it.</p></div>';
    return;
  }
  const st = (order.order_status || 'pending').toLowerCase();
  wrap.innerHTML = `<div class="order-card-20">
    <div class="order-card-head">
      <div>
        <h2>Order ${esc(order.order_id)}</h2>
        <div style="font-size:13px;color:var(--text-sec)">Placed ${order.created_at ? new Date(order.created_at).toLocaleString('en-IN') : ''}</div>
      </div>
      <span class="badge ${st}">${esc(st.replace(/_/g, ' '))}</span>
    </div>
    <div class="order-card-items">
      ${(order.products || [])
        .map(
          (p) => `<div class="order-line-item">
            <img src="${esc(p.image || 'assets/images/product-front.png')}" alt="" />
            <div style="flex:1">
              <div style="font-weight:700">${esc(p.name)}</div>
              <div style="font-size:12px;color:var(--text-sec)">Qty: ${p.qty} × ${INR(p.price)}</div>
            </div>
            <strong>${INR((Number(p.price) || 0) * (parseInt(p.qty, 10) || 1))}</strong>
          </div>`
        )
        .join('')}
    </div>
    <div class="track-meta-grid">
      <div class="track-meta-box"><small>Delivery Address</small><strong>${esc(order.customer_name)}</strong><div>${esc(order.house)}, ${esc(order.street)}, ${esc(order.city)}, ${esc(order.state)} — ${esc(order.pincode)}</div></div>
      <div class="track-meta-box"><small>Payment</small><strong>${esc(order.payment_method || 'COD')} (${esc(order.payment_status || 'pending')})</strong><div>${upiReceiptAmounts(order)}Total: ${INR(order.total)}</div></div>
      <div class="track-meta-box"><small>Courier &amp; Tracking</small><strong>${esc(order.courier_name || 'Standard Delivery')}</strong><div>${esc(order.tracking_number || 'Tracking updated upon dispatch')}</div></div>
    </div>
    <div class="order-card-actions">
${upiUnpaid(order) ? '<span>Payment Pending. Invoice will be available after payment confirmation. Order tracking will be available after payment confirmation.</span>' : `      <button type="button" class="btn btn-primary btn-sm" onclick="downloadOrderReceipt('${esc(order.order_id)}')">Download Receipt</button>`}
      <a href="#contact" class="btn btn-secondary btn-sm" data-nav="contact">Contact Support</a>
    </div>
  </div>`;
}

window.requestOrderAction = async (orderId, type) => {
  const reason = prompt(`Enter reason for ${type === 'cancel' ? 'cancellation' : 'return'}:`);
  if (!reason || reason.trim().length < 3) return;
  const res = await submitOrderRequest({
    orderId,
    customerId: state.user?.id,
    type,
    reason,
  });
  toast(res.success ? 'Request submitted! Our team will review it shortly.' : res.error || 'Could not submit request');
};

function paymentAdjustmentLabel(paise) {
  return (paise < 0 ? 'UPI discount −' : 'Payment Verification Adjustment +') + 'INR '+(Math.abs(paise)/100).toFixed(2);
}

function upiReceiptAmounts(order) {
  if (order.payment_method !== 'UPI' || !Number.isInteger(order.upi_discount_paise)) return '';
  const adjustment = (order.upi_adjustment_paise || 0) - order.upi_discount_paise;
  const base = Math.round(Number(order.total)*100)-adjustment;
  return '<div>Order subtotal INR '+(base/100).toFixed(2)+'</div><div>'+paymentAdjustmentLabel(adjustment)+'</div>';
}

window.downloadOrderReceipt = async (orderId) => {
  const win = window.open('', '_blank', 'width=760,height=840');
  if (!win) return toast('Allow popups to view/print receipt');
  let order;
  try { order=(await sb.rpc('customer_order_document',{target_order:orderId,purpose:'invoice'})).data; } catch {}
  if (!order) {win.close();return toast('Invoice unavailable for this account or payment status.');}
  const rows = (order.products || [])
    .map((p) => `<tr><td>${esc(p.name)}</td><td>${p.qty}</td><td>${INR(p.price)}</td><td>${INR((p.price || 0) * (p.qty || 1))}</td></tr>`)
    .join('');
  win.document.write(`<!DOCTYPE html><html><head><title>Receipt ${esc(order.order_id)}</title>
    <style>body{font-family:system-ui,sans-serif;padding:32px;color:#111}table{width:100%;border-collapse:collapse;margin:20px 0}th,td{border-bottom:1px solid #ddd;padding:10px;text-align:left}.tot{font-size:18px;font-weight:700}</style>
    </head><body>
    <h1>SnapCart — Order Receipt</h1>
    <p><strong>Order ID:</strong> ${esc(order.order_id)}<br><strong>Date:</strong> ${order.created_at ? new Date(order.created_at).toLocaleString('en-IN') : ''}<br><strong>Payment:</strong> ${esc(order.payment_method || 'COD')} (${esc(order.payment_status || 'pending')})</p>
    <p><strong>Ship To:</strong> ${esc(order.customer_name)}, ${esc(order.house)}, ${esc(order.street)}, ${esc(order.city)}, ${esc(order.state)} - ${esc(order.pincode)}</p>
    <table><thead><tr><th>Item</th><th>Qty</th><th>Unit Price</th><th>Total</th></tr></thead><tbody>${rows}</tbody></table>
    ${upiReceiptAmounts(order)}
    <p class="tot">Final Amount: ${INR(order.total)}</p>
    <script>window.print();</script></body></html>`);
  win.document.close();
};

function initCheckoutEnhancements() {
  document.getElementById('ckBackCartBtn')?.addEventListener('click', () => {
    go('home');
    setTimeout(openCart, 80);
  });

  // PIN code lookup -> auto-suggest City & State
  const pinInput = document.getElementById('ckPincode');
  pinInput?.addEventListener('input', async () => {
    const v = pinInput.value.trim();
    if (!/^[1-9]\d{5}$/.test(v)) return;
    try {
      const r = await fetch(`https://api.postalpincode.in/pincode/${v}`);
      const json = await r.json();
      const po = json?.[0]?.PostOffice?.[0];
      if (po) {
        const cityEl = document.getElementById('ckCity');
        const stateEl = document.getElementById('ckState');
        if (cityEl && !cityEl.value) cityEl.value = po.District || po.Block || '';
        if (stateEl && po.State) {
          const opt = [...stateEl.options].find((o) => o.text.toLowerCase() === po.State.toLowerCase());
          if (opt) stateEl.value = opt.value;
        }
      }
    } catch (_) {}
  });
}

async function loadCheckoutSavedAddresses() {
  const wrap = document.getElementById('ckSavedAddrWrap');
  const listEl = document.getElementById('ckSavedAddrList');
  const saveLabel = document.getElementById('ckSaveAddrLabel');
  if (!wrap || !listEl) return;

  if (!state.user) {
    wrap.style.display = 'none';
    if (saveLabel) saveLabel.style.display = 'none';
    return;
  }
  if (saveLabel) saveLabel.style.display = 'flex';
  const addrs = await fetchCustomerAddresses(state.user.id);
  if (!addrs.length) {
    wrap.style.display = 'none';
    return;
  }
  wrap.style.display = '';
  listEl.innerHTML = addrs
    .map(
      (a, idx) => `<div class="saved-addr-card ${a.is_default || idx === 0 ? 'on' : ''}" data-pick-addr="${idx}">
        <div>
          <strong>${esc(a.label || 'Home')}</strong> — ${esc(a.full_name)} (${esc(a.phone)})
          <div style="font-size:12px;color:var(--text-sec)">${esc(a.house)}, ${esc(a.street)}, ${esc(a.city)}, ${esc(a.state)} — ${esc(a.pincode)}</div>
        </div>
      </div>`
    )
    .join('');

  const fillForm = (a) => {
    const f = document.getElementById('checkoutForm');
    if (!f || !a) return;
    f.customer_name.value = a.full_name || '';
    f.phone.value = a.phone || '';
    f.email.value = state.user?.email || '';
    f.house.value = a.house || '';
    f.street.value = a.street || '';
    f.city.value = a.city || '';
    f.state.value = a.state || 'Karnataka';
    f.pincode.value = a.pincode || '';
  };
  fillForm(addrs.find((a) => a.is_default) || addrs[0]);

  listEl.querySelectorAll('[data-pick-addr]').forEach((card) => {
    card.onclick = () => {
      listEl.querySelectorAll('.saved-addr-card').forEach((c) => c.classList.remove('on'));
      card.classList.add('on');
      fillForm(addrs[+card.dataset.pickAddr]);
    };
  });
}
