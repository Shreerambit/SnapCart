// Local previews never write to the connected Supabase project.
const staffLocal = ['localhost','127.0.0.1'].includes(location.hostname);
// The isolated admin demo has no review database. Keep its samples on this origin.
const staffDemo = location.origin === 'http://localhost:4199';
async function demoStaffRecord(pid, change) {
  const key='snapcart:demo:staff:'+pid;
  if (change!==undefined || document.getElementById('staffEditor')) {
    const session=await fetch('/demo/session',{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if (!session.ok || (await session.json()).success!==true) {
      throw Error('Demo session expired. Sign in again to manage staff reviews.');
    }
  }
  try {
    if (change===undefined) return JSON.parse(localStorage.getItem(key));
    if (change===null) {
      localStorage.removeItem(key);
      return null;
    }
    const entry={...change,product_id:pid,updated_at:new Date().toISOString()};
    localStorage.setItem(key,JSON.stringify(entry));
    return entry;
  } catch {
    throw Error('Browser storage unavailable or full. Check storage or try a smaller photo.');
  }
}

async function staffRecord(pid, change) {
  if(staffDemo) return demoStaffRecord(pid,change);
  const write = change !== undefined;
  if(staffLocal) {
    const res=await fetch('/api/staff-review?pid='+encodeURIComponent(pid),write?
      {method:'POST',headers:await upiAdminHeaders(),body:JSON.stringify(change || {remove:true})}:{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!res.ok) throw Error(res.status===403?'Sign in with your store administrator account.':'Local review server unavailable.');
    return (await res.json()).entry;
  }
  const table=initSupabase()?.from('staff_reviews');
  if(!table)throw Error('Review service unavailable.');
  const query=!write?table.select().eq('product_id',pid).maybeSingle():
    change ? table.upsert({...change,product_id:pid,updated_at:new Date().toISOString()}).select().single():
    table.delete().eq('product_id',pid).select().single();
  const {error,data}=await query;
  if(error)throw Error('Check the staff review migration and admin permissions.');
  return change===null?null:data;
}

function staffCard(entry) {
  if(!entry)return '';
  const text=(key,label)=>entry[key]?`<p><b>${label}</b>${esc(entry[key])}</p>`:'';
  return `<article class="staff-review"><header>SnapCart staff review <strong>${Number(entry.rating)} ★ / 5</strong></header>
    <h3>${esc(entry.title)}</h3>
    ${/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(entry.photo)?`<img loading="lazy" src="${esc(entry.photo)}" alt="Product photo from SnapCart staff">`:''}
    ${text('body','')}${text('pros','Pros')}${text('cons','Cons')}${text('verdict','Verdict')}
    <small>Store opinion · Excluded from buyer ratings</small></article>`;
}

let staffView=0;
async function showStaffReview(pid) {
  const seq=++staffView;
  const box=document.getElementById('staffProductReview');
  box.replaceChildren();
  try {
    const data=await staffRecord(pid);
    if(seq===staffView)box.innerHTML=staffCard(data);
  }catch { /* Buyer reviews remain independent. */ }
}

async function staffImage(file) {
  if(!file || !['image/jpeg','image/png','image/webp'].includes(file.type) || file.size>8000000)throw Error('Choose a JPG, PNG or WebP under 8 MB.');
  const img=await createImageBitmap(file);
  const canvas=document.createElement('canvas'),scale=Math.min(1,850/Math.max(img.width,img.height));
  canvas.width=Math.max(1,Math.round(img.width*scale));
  canvas.height=Math.max(1,Math.round(img.height*scale));
  canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
  img.close();
  const url=canvas.toDataURL('image/jpeg',.74);
  if(url.length>350000)throw Error('Please choose a smaller photo.');
  return url;
}

let staffEdit=0;
async function loadStaffEditor(pid) {
  const seq=++staffEdit;
  const form=$('staffEditor'),fields=form.elements,open=$('staffOpen'),remove=$('staffRemove'),status=$('staffStatus');
  const publish=$('staffPublish'),card=$('staffCard'),sample=$('staffSample'),clear=$('staffClear');
  $('staffScope').textContent=staffDemo?'Local demo only. Staff reviews are saved in this browser and shown on this demo storefront.':staffLocal?'Local preview only. Published reviews appear on this local store.':'One public staff review per product.';
  publish.textContent=staffLocal?'Publish locally':'Publish review';
  form.hidden=remove.hidden=true;
  open.textContent=pid?'Loading…':'+ Add review';
  open.disabled=true;
  open.onclick=null;
  open.hidden=false;
  card.replaceChildren();
  status.textContent=pid?'':'Select a product.';
  if(!pid)return;
  let entry,photo='',upload=0;
  try{entry=await staffRecord(pid);}catch(e){
    if(seq!==staffEdit)return;
    status.textContent=e.name==='TimeoutError'?'Loading timed out. Please retry.':e.message;
    open.textContent='Retry';
    open.disabled=false;
    open.onclick=()=>loadStaffEditor(pid);
    return;
  }
  if(seq!==staffEdit)return;
  $('staffStars').innerHTML=[1,2,3,4,5].map(n=>`<label><input type="radio" name="score" required value="${n}"><span>${n} ★</span></label>`).join('');
  function show(message=''){
    upload++;
    status.textContent=message;
    card.innerHTML=staffCard(entry);
    open.textContent=entry?'Edit review':'+ Add review';
    open.hidden=false;
    form.hidden=true;
    open.disabled=remove.disabled=publish.disabled=false;
    remove.hidden=!entry;
  }
  show();
  open.onclick=()=>{
    form.reset();
    photo=entry?.photo || '';
    clear.hidden=!photo;
    fields.headline.value=entry?.title || '';
    for(const k of ['body','pros','cons','verdict'])fields[k].value=entry?.[k] || '';
    fields.score.value=entry?.rating || '';
    sample.replaceChildren();
    card.replaceChildren();
    status.textContent='';
    open.hidden=remove.hidden=true;
    form.hidden=false;
    fields.headline.focus();
  };
  $('staffCancel').onclick=()=>show();
  clear.onclick=()=>{upload++;photo='';fields.photo.value='';clear.hidden=true;publish.disabled=false;sample.replaceChildren();};
  fields.photo.onchange=async()=>{
    const id=++upload;
    publish.disabled=true;
    status.textContent='Preparing photo…';
    try{
      const result=await staffImage(fields.photo.files[0]);
      if(seq!==staffEdit||id!==upload)return;
      photo=result;
      clear.hidden=false;
      status.textContent='Photo ready. Select Preview to check it.';
    }catch{
      if(seq!==staffEdit||id!==upload)return;
      fields.photo.value='';
      status.textContent='Choose a smaller JPG, PNG or WebP under 8 MB.';
    }finally{if(seq===staffEdit&&id===upload)publish.disabled=false;}
  };
  function read(){
    if(!form.reportValidity())return;
    const data={title:fields.headline.value.trim(),rating:Number(fields.score.value),photo};
    for(const k of ['body','pros','cons','verdict'])data[k]=fields[k].value.trim();
    if(!data.title||data.body.length<10){status.textContent='Enter a title and at least 10 characters of review text.';return;}
    return data;
  }
  form.oninput=()=>sample.replaceChildren();
  $('staffPreview').onclick=()=>{
    const data=read();
    if(data){sample.innerHTML=staffCard(data);sample.scrollIntoView({block:'nearest'});}
  };
  async function save(data){
    const controls=[...form.elements,open,remove,$('reviewProduct')];
    controls.forEach(x=>x.disabled=true);
    status.textContent='Saving…';
    try{
      const saved=await staffRecord(pid,data);
      if(seq!==staffEdit)return;
      entry=saved;
      show(!entry?'Review unpublished.':staffDemo?'Saved in this browser.':staffLocal?'Published on localhost.':'Review published.');
    }catch(e){if(seq===staffEdit)status.textContent=e.message;}
    finally{controls.forEach(x=>x.disabled=false);}
  }
  form.onsubmit=e=>{e.preventDefault();if(!publish.disabled){const data=read();if(data)save(data);}};
  remove.onclick=()=>{if(confirm('Unpublish this staff review?'))save(null);};
}
