// Local-only external reviews. These never enter SnapCart's buyer or staff tables.
const meeshoSlug = 'damn-gud-branded-mens-stripes-half-sleeve-tshirt';
const meeshoEndpoint = '/api/meesho-reviews?slug='+encodeURIComponent(meeshoSlug);

async function meeshoRequest(admin=false, action=null) {
  const response=await fetch(meeshoEndpoint+(admin?'&admin=1':''),{
    cache:'no-store',headers:admin?await upiAdminHeaders():{},
    ...(action?{method:'POST',body:JSON.stringify(action)}:{})
  });
  if(!response.ok)throw Error(({
    403:'Sign in with the store administrator account.',
    409:'This review has already been imported.',
    400:'Check the date, review details and photo URLs.'
  })[response.status] || 'Imported reviews are unavailable. Please retry.');
  return response.json();
}

function photoStrip(photos,label) {
  const strip=document.createElement('div');
  strip.className='meesho-photos';
  function open(index){
    const modal=document.createElement('dialog');
    modal.className='detail-viewer';
    modal.setAttribute('aria-label',label);
    modal.innerHTML='<button type="button" aria-label="Close photo" autofocus>×</button><img referrerpolicy="no-referrer" alt=""><div><button type="button" aria-label="Previous photo">‹</button><span aria-live="polite"></span><button type="button" aria-label="Next photo">›</button></div>';
    const [close,prev,next]=modal.querySelectorAll('button');
    const image=modal.querySelector('img');
    function show(delta){
      index=(index+delta+photos.length)%photos.length;
      image.alt=label+' '+(index+1);
      image.src=photos[index];
      modal.querySelector('span').textContent=label+' · '+(index+1)+' / '+photos.length;
    }
    close.onclick=()=>modal.close();
    modal.onclose=()=>modal.remove();
    prev.hidden=next.hidden=photos.length<2;
    prev.onclick=()=>show(-1);
    next.onclick=()=>show(1);
    modal.onkeydown=e=>{
      if(e.key==='ArrowLeft')show(-1);
      if(e.key==='ArrowRight')show(1);
    };
    document.body.append(modal);
    show(0);
    modal.showModal();
  }
  photos.forEach((src,i)=>{
    const button=document.createElement('button'),image=new Image();
    button.type='button';
    button.onclick=()=>open(i);
    image.loading='lazy';
    image.alt=label+' '+(i+1);
    image.referrerPolicy='no-referrer';
    image.src=src;
    button.append(image);
    strip.append(button);
  });
  return strip;
}

function renderMeeshoList(root,entries,admin=false) {
  let shown=0;
  root.innerHTML='<p class="market-count" aria-live="polite"></p><div class="market-list"></div><button type="button" class="review-link">Show more reviews</button>';
  const list=root.querySelector('.market-list'),more=root.querySelector('button');
  const dateFormat=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
  const all=entries;
  const withPhotos=all.filter(row=>row.photos.some(src=>src.startsWith('https://images.meesho.com/')));
  if(!admin && withPhotos.length){
    const filter=document.createElement('button');
    filter.type='button';
    filter.className='review-link';
    filter.textContent='With photos ('+withPhotos.length+')';
    filter.setAttribute('aria-pressed','false');
    filter.onclick=()=>{
      const on=entries===all;
      entries=on?withPhotos:all;
      filter.setAttribute('aria-pressed',String(on));
      filter.textContent=on?'All imported reviews ('+all.length+')':'With photos ('+withPhotos.length+')';
      shown=0;list.replaceChildren();next();
    };
    root.prepend(filter);
  }
  function next() {
    const batch=entries.slice(shown,shown+6);
    for(const row of batch){
      // Redact only the public presentation. Keep the original record for administration.
      const name=row.name.replace(/meesho/gi,'Marketplace');
      const text=row.text
        .replace(/https?:\/\/(?:www\.)?meesho\.com\/\S+/gi,'[Marketplace link omitted]')
        .replace(/\b(?:meesho|mesho|missho|misho)\b/gi,'[marketplace]');
      const card=document.createElement('article');
      card.className='market-entry';
      card.innerHTML=`<header><strong>${esc(name)}</strong><b>${Number(row.rating)} ★</b></header>
        <small>Marketplace review · <time datetime="${esc(row.date)}">${dateFormat.format(new Date(row.date))}</time></small>
        ${row.text?`<p>${esc(text)}</p>`:""}`;
      const strip=photoStrip(row.photos.filter(src=>src.startsWith('https://images.meesho.com/')),name+' · Marketplace photo');
      if(strip.childElementCount)card.append(strip);
      if(admin){
        const toggle=document.createElement('button');
        toggle.className='review-link';
        toggle.type='button';
        const label=()=>toggle.textContent=row.visible?'Hide from storefront':'Show on storefront';
        label();
        toggle.onclick=async()=>{
          toggle.disabled=true;
          try{
            const result=await meeshoRequest(true,{action:'visibility',id:row.id,visible:!row.visible});
            row.visible=result.entry.visible;
            label();
          }catch(err){toast(err.message);}
          finally{toggle.disabled=false;}
        };
        card.append(toggle);
      }
      list.append(card);
    }
    shown+=batch.length;
    more.hidden=shown>=entries.length;
    root.querySelector('.market-count').textContent=entries.length?
      'Showing '+shown+' of '+entries.length+(admin?' marketplace reviews':' reviews'):'No imported reviews to display.';
  }
  more.onclick=next;
  next();
}

async function loadMeeshoAdmin(product) {
  const root=document.getElementById('meeshoAdmin');
  root.replaceChildren();
  root.hidden=!staffLocal || product?.slug!==meeshoSlug;
  if(root.hidden)return;
  root.innerHTML=`<h3>Marketplace reviews</h3>
    <p>Imported for this product only. These reviews are separate from SnapCart buyer ratings.</p>
    <details><summary class="review-link">Import a marketplace review</summary>
    <form>
      <label>Original reviewer name<input name="author" required maxlength="120"></label>
      <div class="staff-pair"><label>Rating<select name="rating" required><option value="">Select rating</option>${[5,4,3,2,1].map(n=>'<option>'+n+'</option>').join('')}</select></label>
      <label>Posted on<input type="date" name="posted" required></label></div>
      <label>Original text (leave empty for a rating without text)<textarea name="message" rows="4" maxlength="10000"></textarea></label>
      <label>Original marketplace photo URLs, one per line (optional)<textarea rows="2" name="photos"></textarea></label>
      <button class="btn btn-primary btn-sm">Import locally</button>
    </form></details>
    <p role="status"></p><div class="admin-market-list"></div>`;
  const list=root.querySelector('.admin-market-list'),status=root.querySelector('[role=status]'),form=root.querySelector('form');
  let entries=[];
  const submit=form.querySelector('button');
  submit.disabled=true;
  try{
    entries=(await meeshoRequest(true)).entries;
    renderMeeshoList(list,entries,true);
    submit.disabled=false;
  }catch(err){
    // The isolated preview can serve published entries without editing access.
    status.textContent=err.message;
    try {
      const published=await meeshoRequest();
      renderMeeshoList(list,published.entries);
      status.textContent='Read-only preview. Showing published reviews only.';
    } catch { /* Keep the original service error. */ }
    return;
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    const f=form.elements;
    const entry={name:f.author.value,rating:Number(f.rating.value),date:f.posted.value,text:f.message.value,
      photos:f.photos.value.split('\n').map(s=>s.trim()).filter(Boolean)};
    submit.disabled=true;
    try{
      const saved=await meeshoRequest(true,{action:'import',entry});
      entries.unshift(saved.entry);
      renderMeeshoList(list,entries,true);
      form.reset();
      status.textContent='Marketplace review imported locally.';
    }catch(err){status.textContent=err.message;}
    finally{submit.disabled=false;}
  };
}
