import { createHash } from 'node:crypto';

export async function prepareCheckout(store, body, authorization) {
  if (!/^[a-f0-9]{64}$/.test(body.checkoutKey || '')) throw new Error('Invalid checkout session');
  const orderId = 'SC-' + createHash('sha256').update(body.checkoutKey).digest('hex').slice(0,20).toUpperCase();
  const details = body.order;
  if (!store.usesSupabase || !Array.isArray(details?.products) || !details.products.length || details.products.length > 100) {
    throw new Error('Online checkout requires a valid cart and database');
  }
  let customer = null;
  if (authorization) {
    const auth = await fetch(store.supabaseUrl + '/auth/v1/user', { signal: AbortSignal.timeout(5000),
      headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: authorization } });
    if (!auth.ok) throw new Error('Sign in again to continue checkout');
    customer = await auth.json();
    if (!customer.id) throw new Error('Invalid customer session');
  }
  const existing = (await store._sbFetch('orders?order_id=eq.' + orderId))[0];
  if (existing) {
    if ((existing.customer_id || null) !== (customer?.id || null) || existing.payment_method !== 'UPI' || (existing.order_status !== 'pending_payment' && existing.payment_status !== 'paid')) {
      throw new Error('Checkout session is unavailable');
    }
    return existing;
  }
  const cart = new Map();
  const unique = new Set(), variantCounts=new Map();
  for (const item of details.products) {
    const key=JSON.stringify([item.id,item.size ?? null,item.variant??null]);
    if (!/^[\w-]{1,100}$/.test(item.id) || !Number.isSafeInteger(item.qty) || item.qty < 1 || item.qty > 999 || unique.has(key)) throw new Error('Invalid cart item');
    unique.add(key);
    const colourKey=JSON.stringify([item.id,item.variant]);
    variantCounts.set(colourKey,(variantCounts.get(colourKey)||0)+item.qty);
    cart.set(item.id,(cart.get(item.id)||0)+item.qty);
  }
  const rows = await store._sbFetch('products?active=eq.true&id=in.(' + Array.from(cart.keys()).join(',') + ')&select=id,slug,name,price,original_price,stock,images,flags,variants');
  if (rows.length !== cart.size) throw new Error('A product is unavailable');
  const catalog = new Map(rows.map(p=>[p.id,p]));
  let total = 0, original = 0, quantity = 0;
  const products = details.products.map(({id,qty,size,variant}) => {
    const p = catalog.get(id);
    const option=variant&&p.variants?.find(v=>(typeof v==='string'?v:v.id)===variant);
    if(variant!==undefined&&(!option||typeof variant!=='string'||option.available===false||option.stock<variantCounts.get(JSON.stringify([id,variant]))||(option.sizes&&!option.sizes.includes(size))))throw Error('Invalid product colour');
    const shirt=p.slug==='damn-gud-branded-mens-stripes-half-sleeve-tshirt';
    const sizes=p.flags?.sizes ?? (shirt ? ['S','SM','M','L','XL']
      : p.slug==='womens-square-neck-short-kurtis-pack-of-3' ? ['XS','S','M','L','XL']
      : ['womens-stylish-short-kurtis-pack-of-4','womens-mixed-print-short-kurtis-pack-of-4','womens-brown-long-sleeve-shirt'].includes(p.slug) ? ['S','M','L','XL','XXL']
      : p.slug==='womens-floral-short-kurti-combo-pack-of-4' ? ['S','M','L','XL'] : []);
    if (!Array.isArray(sizes)) throw Error('Invalid product sizes');
    if (sizes.length ? !sizes.includes(size) : size!==undefined) throw new Error('Invalid product size');
    const price = Math.round(Number(p.price)*100);
    if (!Number.isSafeInteger(price) || price <= 0 || cart.get(id) > p.stock) throw new Error('Product price or stock has changed');
    const list = Math.max(price, Math.round(Number(p.original_price || 0)*100));
    total += price*qty;
    original += list*qty;
    quantity += qty;
    return { id:p.id, slug:p.slug, name:p.name+(variant?' - '+variant:''), ...(variant?{variant}:{}), ...(size ? {size,name:p.name+(variant?' - '+variant:'')+' · Size '+size} : {}), price:price/100, original_price:list/100, qty, image:p.images?.[0] || '' };
  });
  if (!Number.isSafeInteger(total) || total > 2147483647) throw new Error('Order total out of range');
  const address = {};
  for (const key of ['customer_name','phone','alternate_phone','email','house','street','landmark','city','state','pincode','order_notes']) {
    address[key] = String(details[key] || '').trim().slice(0,500);
  }
  if (!address.phone || !address.customer_name || !address.pincode) throw new Error('Incomplete delivery details');
  const order = { ...address, order_id:orderId, customer_id:customer?.id || null, customer_email:customer?.email || address.email,
    products, quantity, total:total/100, original_total:original/100, discount_amount:(original-total)/100, shipping_amount:0,
    payment_method:'UPI', order_status:'pending_payment', payment_status:'pending' };
  const inserted = await store._sbFetch('orders?on_conflict=order_id', { method:'POST',
    prefer:'resolution=ignore-duplicates,return=representation', body:JSON.stringify(order) });
  if (!inserted.length) return prepareCheckout(store, body, authorization);
  return inserted[0];
}
