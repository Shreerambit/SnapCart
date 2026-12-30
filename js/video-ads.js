// Local preview only. Media never leaves this browser.
(() => {
  if (!['localhost','127.0.0.1'].includes(location.hostname)) return;
  const find = id => document.getElementById(id);
  const channel = typeof BroadcastChannel === 'function' && new BroadcastChannel('snapcart-ads');
  let database;
  function transact(action, write=false) {
    database ||= new Promise((resolve,reject)=>{
      const req = indexedDB.open('snapcart-video-ads',1);
      req.onupgradeneeded = () => req.result.createObjectStore('ads',{keyPath:'id'});
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return database.then(db => new Promise((resolve,reject)=>{
      const tx = db.transaction('ads',write?'readwrite':'readonly');
      const request = action(tx.objectStore('ads'));
      tx.oncomplete = () => {
        if (write) channel?.postMessage('refresh');
        resolve(request.result);
      };
      tx.onabort = () => reject(tx.error);
    }));
  }
  const list = () => transact(s=>s.getAll()).then(rows=>rows.sort((a,b)=>b.priority-a.priority || a.id-b.id));

  function player(container) {
    const video=container.querySelector('video'), music=new Audio();
    const sound=container.querySelector('[data-sound]');
    let urls=[], track, revision=0;
    function source(file) {
      const url=URL.createObjectURL(file);
      urls.push(url);
      return url;
    }
    function mute(value) {
      music.muted=value;
      video.muted=!!track || value;
      sound.setAttribute('aria-label',value?'Unmute':'Mute');
      sound.textContent=value?'🔇':'🔊';
    }
    sound.onclick=()=>{
      if(track && music.muted) music.play().catch(()=>mute(true));
      mute(track? !music.muted : !video.muted);
    };
    video.onwaiting=video.onpause=()=>music.pause();
    video.onplaying=()=>{if(track && !music.muted) music.play().catch(()=>mute(true))};
    function stop() {
      revision++;
      container.hidden=true;
      for(const media of [video,music]){
        media.onerror=null;
        media.pause();
        media.removeAttribute('src');
        media.load();
      }
      urls.forEach(url=>URL.revokeObjectURL(url));
      urls=[];
    }
    function start(ad,fail) {
      stop();
      const token=revision;
      container.hidden=false;
      track=ad.music;
      mute(true);
      video.onerror=music.onerror=()=>{if(token===revision) fail()};
      if(track){ music.loop=true; music.src=source(track) }
      video.src=source(ad.video);
      video.play().catch(()=>{if(token===revision) fail()});
    }
    return {start,stop};
  }
  const markup='<video loop muted playsinline disablepictureinpicture disableremoteplayback></video><button type="button" data-sound aria-label="Unmute">🔇</button><button type="button" data-close aria-label="Close ad">×</button>';
  const tabs=find('tabs');
  if(tabs){
    const tab=document.createElement('button');
    tab.type='button'; tab.className='sb-btn'; tab.dataset.p='ads';
    tab.innerHTML='<span class="sb-ico">▶</span><span class="sb-label">Ads Manager</span>';
    tabs.querySelector('[data-p="reviews"]').after(tab);
    const panel=document.createElement('div');
    panel.id='p-ads'; panel.className='panel';
    find('p-reviews').after(panel);
    panel.innerHTML=`
      <div class="panel-h"><h2>Video ads</h2></div>
      <div class="ad-body">
      <p>Local preview only. Ads appear in this browser on this localhost address. Clearing site data removes uploads.</p>
      <form id="adForm">
        <label>Product<select name="product" required></select></label>
        <label>Show on<select name="place"><option value="product">Selected product page</option><option value="home">Homepage</option><option value="shop">Shop</option></select></label>
        <label>Video · MP4 or WebM, up to 30 MB<input name="clip" type="file" accept="video/mp4,video/webm"></label>
        <label>Replace video sound with MP3 · up to 8 MB<input name="song" type="file" accept="audio/mpeg"></label>
        <label>Start · local time<input type="datetime-local" name="from"></label>
        <label>End · local time<input type="datetime-local" name="until"></label>
        <label>Seconds per rotation<input name="seconds" type="number" required min="3" max="300" value="15"></label>
        <label>Priority · highest first<input name="priority" type="number" min="0" max="999" required value="0"></label>
        <label><input type="checkbox" name="enabled" checked> Enabled</label>
        <label><input type="checkbox" name="silent"> Remove added MP3</label>
        <div class="ad-actions"><button type="button" id="adPreview">Preview</button><button type="submit" id="adSave">Save ad</button><button type="reset">Clear</button></div>
      </form>
      <p role="status" id="adStatus"></p>
      <div class="sc-video" hidden>${markup}</div>
      <h3>Saved ads</h3><div id="adList"></div></div>`;
    const form=find('adForm'), fields=form.elements, preview=player(panel.querySelector('.sc-video'));
    const status=msg=>find('adStatus').textContent=msg;
    let current;
    const fail=()=>status('Could not save or read ads. Check browser storage and available space.');
    function clear(){
      preview.stop(); current=null; status(''); find('adSave').textContent='Save ad';
    }
    form.onreset=clear;
    panel.querySelector('[data-close]').onclick=preview.stop;
    new MutationObserver(()=>{if(!panel.classList.contains('on'))preview.stop()}).observe(panel,{attributes:true,attributeFilter:['class']});
    function draft(){
      if(!form.reportValidity())return;
      const f=fields, video=f.clip.files[0]||current?.video;
      const music=f.song.files[0]||(f.silent.checked?null:current?.music);
      const start=f.from.value,end=f.until.value;
      if(!video || !['video/mp4','video/webm'].includes(video.type)||video.size>30000000||!video.size)return status('Choose an MP4 or WebM video up to 30 MB.');
      if(music && (music.type!=='audio/mpeg'||music.size>8000000||!music.size))return status('Choose an MP3 up to 8 MB.');
      if(start && end && end<=start)return status('Choose an end after the start.');
      return {id:current?.id||Date.now(),product:f.product.value,title:f.product.selectedOptions[0].textContent,place:f.place.value,
        from:start,until:end,seconds:+f.seconds.value,priority:+f.priority.value,enabled:f.enabled.checked,video,music};
    }
    function show(ad){
      status('Preview · '+ad.video.name+(ad.music?' + '+ad.music.name:''));
      preview.start(ad,()=>{preview.stop();status('Playback failed. Check the media format and browser permissions.')});
    }
    find('adPreview').onclick=()=>{const ad=draft();if(ad)show(ad)};
    form.onsubmit=async e=>{
      e.preventDefault();
      const ad=draft();if(!ad)return;
      find('adSave').disabled=true;
      try{await transact(s=>s.put(ad),true);form.reset();status('Ad saved locally.');await refresh()}
      catch{fail()}finally{find('adSave').disabled=false}
    };
    async function refresh(){
      const rows=await list(), box=find('adList');
      box.textContent=rows.length?'':'No ads yet. Choose a product and upload a vertical video.';
      for(const ad of rows){
        const row=document.createElement('div'),label=document.createElement('strong');
        row.className='ad-actions';
        label.textContent=ad.title+' · '+ad.place+' · '+ad.seconds+'s · Priority '+ad.priority+' · '+(ad.enabled?'Enabled':'Disabled');
        row.append(label);
        function action(name,handler){
          const btn=document.createElement('button');btn.textContent=name;
          btn.onclick=async()=>{try{await handler()}catch{fail()}};
          row.append(btn);
        }
        action('Preview',()=>show(ad));
        action('Edit',()=>{
          form.reset();current=ad;
          for(const key of ['product','place','seconds','priority','from','until'])fields[key].value=ad[key];
          fields.enabled.checked=ad.enabled;
          find('adSave').textContent='Update ad';
          status('Editing '+ad.video.name+'. Leave file fields empty to retain media.');
          fields.product.focus();
        });
        action(ad.enabled?'Disable':'Enable',async()=>{
          await transact(s=>s.put({...ad,enabled:!ad.enabled}),true);
          if(current?.id===ad.id)fields.enabled.checked=!ad.enabled;
          await refresh();
        });
        action('Delete',async()=>{
          if(!confirm('Delete this local video ad?'))return;
          await transact(s=>s.delete(ad.id),true);
          if(current?.id===ad.id)form.reset();
          preview.stop();await refresh();
        });
        box.append(row);
      }
    }
    tab.addEventListener('click',()=>{
      const selected=fields.product.value;
      fields.product.replaceChildren(...products.filter(p=>p.active!==false).map(p=>new Option(p.name,p.slug)));
      if(selected)fields.product.value=selected;
      refresh().catch(fail);
    });
    window.addEventListener('pagehide',preview.stop);
    return;
  }

  if (sessionStorage.getItem('sc_ads_closed')) return;
  const box=document.createElement('aside');
  box.className='sc-video';box.hidden=true;box.setAttribute('aria-label','Product advertisement');
  box.innerHTML=markup;document.body.append(box);
  const view=player(box);
  let rows=[], active, timer, deadline=0, closed=false, version=0;
  const failed=new Set();
  function update(){
    clearTimeout(timer);
    const [place,slug]=(location.hash.slice(1)||'home').split('/');
    const blocked=closed || document.hidden || document.querySelector('.cart-drawer.open,.sc-modal-backdrop:not([hidden]),#upiBackdrop:not([hidden]),dialog[open]');
    const now=Date.now();
    let next=Infinity;
    const eligible=blocked?[]:rows.filter(ad=>{
      if(!ad.enabled || failed.has(ad.id) || ad.place!==place || (place==='product' && slug!==ad.product))return false;
      const start=ad.from?Date.parse(ad.from):0,end=ad.until?Date.parse(ad.until):Infinity;
      if(start>now)next=Math.min(next,start);
      if(end>now)next=Math.min(next,end);
      return now>=start && now<end;
    });
    const index=eligible.indexOf(active);
    if(!eligible.length){
      if(active)view.stop();
      active=null;
    }else{
      if(index<0 || now>=deadline){
        active=eligible[(index+1)%eligible.length];
        deadline=now+active.seconds*1000;
        view.start(active,()=>{failed.add(active.id);update()});
      }
      next=Math.min(next,deadline);
    }
    if(Number.isFinite(next))timer=setTimeout(update,Math.min(2147483647,Math.max(1,next-now)));
  }
  async function reload(){
    const seq=++version;
    const ads=await list().catch(()=>[]);
    if(seq!==version || closed)return;
    rows=ads;failed.clear();update();
  }
  box.querySelector('[data-close]').onclick=()=>{
    closed=true;rows=[];update();sessionStorage.setItem('sc_ads_closed','1');
  };
  const observer=new MutationObserver(update);
  document.querySelectorAll('.cart-drawer,.sc-modal-backdrop,#upiBackdrop,dialog').forEach(el=>
    observer.observe(el,{attributes:true,attributeFilter:['class','hidden','open']}));
  document.addEventListener('visibilitychange',update);
  window.addEventListener('hashchange',update);
  window.addEventListener('pageshow',reload);
  if(channel)channel.onmessage=reload;
})();
