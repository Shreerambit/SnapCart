// Isolated browser storage for local previews, Supabase for hosted ads.
(() => {
  const local=!!window.localCatalogue || ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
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
  const bucket='snapcart-video-ads';
  const storage=()=>initSupabase().storage.from(bucket);
  const table=()=>initSupabase().from('video_ads');
  const asLocal=value=>{
    if(!value)return '';
    const d=new Date(value);
    return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
  };
  function media(path,type){
    return path && {path,type,name:path,url:storage().getPublicUrl(path).data.publicUrl};
  }
  async function list(){
    if(local)return transact(s=>s.getAll()).then(rows=>rows.sort((a,b)=>b.priority-a.priority || a.id-b.id));
    const {data,error}=await table().select('*').order('priority',{ascending:false}).order('id');
    if(error)throw error;
    return data.map(r=>({
      ...r,from:asLocal(r.starts_at),until:asLocal(r.ends_at),
      video:media(r.video_path,r.video_path.endsWith('.mp4')?'video/mp4':'video/webm'),
      music:media(r.music_path,'audio/mpeg')
    }));
  }
  async function removeMedia(paths){
    if(!paths.length)return;
    const {error}=await storage().remove(paths);
    if(error)throw new Error('Ad changed. Check Supabase Storage for unused media.');
  }
  async function save(ad,previous){
    if(local)return transact(s=>s.put(ad),true);
    const uploaded=[];
    async function upload(file){
      if(!file)return null;
      if(file.path && file.url)return file.path;
      const path=crypto.randomUUID()+'.'+({'video/mp4':'mp4','video/webm':'webm','audio/mpeg':'mp3'})[file.type];
      const {error}=await storage().upload(path,file,{contentType:file.type,upsert:false});
      if(error)throw error;
      uploaded.push(path);
      return path;
    }
    const {id,product,title,place,seconds,priority,enabled}=ad;
    const row={id,product,title,place,seconds,priority,enabled,
      starts_at:ad.from?new Date(ad.from).toISOString():null,
      ends_at:ad.until?new Date(ad.until).toISOString():null};
    try{
      row.video_path=await upload(ad.video);
      row.music_path=await upload(ad.music);
    }catch(error){
      await removeMedia(uploaded);
      throw error;
    }
    const result=await (previous?table().update(row).eq('id',id):table().insert(row)).select('id').single();
    if(result.error){
      // A lost response may follow a successful write. Keep files in that case.
      if(result.status>=400 && result.status<500)await removeMedia(uploaded);
      throw result.error;
    }
    const old=[previous?.video?.path,previous?.music?.path].filter(path=>path && path!==row.video_path && path!==row.music_path);
    await removeMedia(old);
    channel?.postMessage('refresh');
  }
  async function toggle(ad){
    if(local)return transact(s=>s.put({...ad,enabled:!ad.enabled}),true);
    const {error}=await table().update({enabled:!ad.enabled}).eq('id',ad.id).select('id').single();
    if(error)throw error;
    channel?.postMessage('refresh');
  }
  async function discard(ad){
    if(local)return transact(s=>s.delete(ad.id),true);
    const {data,error}=await table().delete().eq('id',ad.id).select('video_path,music_path').single();
    if(error)throw error;
    channel?.postMessage('refresh');
    await removeMedia([data.video_path,data.music_path].filter(Boolean));
  }

  function player(container) {
    const video=container.querySelector('video'), music=new Audio();
    const sound=container.querySelector('[data-sound]');
    let urls=[], track, revision=0;
    function source(file) {
      if(file.url)return file.url;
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
      <p>${local?'Local preview only. Ads stay in this browser.':'Upload only media you can publish. Files have public URLs even when ads are disabled. Times use your device time zone.'}</p>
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
    const fail=error=>status(local?'Check available browser storage.':
      ['PGRST205','42P01'].includes(error?.code)?'Set up Ads Manager by running sql/28_video_ads.sql in Supabase.':
      error?.message?.startsWith('Ad changed.')?error.message:
      'Could not access ads. Check your admin access, connection and Supabase storage setup.');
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
      if(!video || !['video/mp4','video/webm'].includes(video.type)||(!video.url && (video.size>30000000||!video.size)))return status('Choose an MP4 or WebM video up to 30 MB.');
      if(music && (music.type!=='audio/mpeg'||(!music.url && (music.size>8000000||!music.size))))return status('Choose an MP3 up to 8 MB.');
      if(start && end && end<=start)return status('Choose an end after the start.');
      return {id:current?.id||(local?Date.now():crypto.randomUUID()),product:f.product.value,title:f.product.selectedOptions[0].textContent,place:f.place.value,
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
      try{await save(ad,current);form.reset();status(local?'Ad saved locally.':'Ad saved.');await refresh()}
      catch(error){fail(error)}finally{find('adSave').disabled=false}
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
          btn.onclick=async()=>{btn.disabled=true;try{await handler()}catch(error){fail(error)}finally{btn.disabled=false}};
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
          await toggle(ad);
          if(current?.id===ad.id)fields.enabled.checked=!ad.enabled;
          await refresh();
        });
        action('Delete',async()=>{
          if(!confirm('Delete this video ad and its media?'))return;
          await discard(ad);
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
    if(!local && JSON.stringify(ads)===JSON.stringify(rows))return;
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
  if(!local)setInterval(()=>{if(!closed && !document.hidden)reload()},60000);
  if(channel)channel.onmessage=reload;
})();
