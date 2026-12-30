// Local preview only. Never combine listing snapshots with SnapCart ratings.
(() => {
  if (!window.localCatalogue || !['localhost','127.0.0.1'].includes(location.hostname)) return;
  // SnapCart-Import/rating-summary.json and the supplied 7v83p7 listing snapshot.
  const totals = {
    gxzvha:[4.1,4663,1619,[2441,972,616,225,409]],
    '2gam5s':[3.9,2210,730,[1121,452,262,105,270]],
    hjqqmz:[4.2,1938,641,[1071,510,205,56,96]],
    '703ins':[3.8,479,207,[196,131,71,19,62]],
    '9nb385':[3.8,546,193,[247,115,74,28,82]],
    '7v83p7':[4,37418,14339,[20506,6803,4251,1702,4156]]
  };
  const fmt=n=>n.toLocaleString('en-IN');
  const original=productDetails;
  let version=0;
  productDetails=function(p){
    const result=original(p);
    document.getElementById('listingSnapshot')?.remove();
    ++version;
    show(p,version).catch(()=>{});
    return result;
  };
  function showArchive(section,archive){
    if(!archive?.length)return;
    const brief=archive.filter(r=>r.summary==='Brief positive feedback.');
    const detailed=archive.filter(r=>r.summary && r.summary!=='Brief positive feedback.');
    const entries=[...detailed,...brief];
    const root=document.createElement('div');
    root.innerHTML='<div class="buyer-cards"></div><button class="review-link" type="button"></button>';
    const more=root.querySelector('button'),list=root.querySelector('.buyer-cards');
    let index=0;
    function next(){
      for(const row of entries.slice(index,index+10)){
        const card=document.createElement('article');
        card.innerHTML='<header><b></b><time></time></header>';
        card.querySelector('b').textContent=row.rating+' ★';
        const time=card.querySelector('time');
        time.dateTime=row.date;
        time.textContent=new Date(row.date).toLocaleDateString('en-IN',{dateStyle:'medium',timeZone:'UTC'});
        if(row.summary){
          const summary=document.createElement('p');
          summary.textContent=row.summary;
          card.append(summary);
        }
        if(row.photos.length)card.append(photoStrip(row.photos,'External review photo'));
        list.append(card);
        index++;
      }
      more.textContent='Show more reviews · '+index+' of '+entries.length;
      more.hidden=index>=entries.length;
    }
    more.onclick=next;
    next();
    section.append(root);
  }
  function showGroups(p,groups,chart){
    const section=document.getElementById('kurtiHighlights') || document.createElement('section');
    section.id='kurtiHighlights';
    section.className='market-entry';
    section.innerHTML=(chart?'<small>Archived ratings for this item</small>'+chart:'')+
      '<small>Review summaries from another marketplace</small>';
    if(groups[0]?.evidence)section.innerHTML=(chart?'<small>Marketplace ratings for this set</small>'+chart:'')+'<h4>Customer photos</h4>';
    let related=false;
    for(const group of groups){
      if(group.id!==p.id && !related){
        related=true;
        const title=document.createElement('h3');
        title.textContent='Reviews of related items';
        title.style.marginTop='20px';
        section.append(title);
      }
      const block=document.createElement('div');
      block.dataset.reviewProduct=group.id;
      block.innerHTML='<h4 style="margin:16px 0 10px"></h4><div class="buyer-cards"></div><button type="button" class="review-link">Show more reviews</button>';
      block.querySelector('h4').textContent=group.name+' ('+group.cards.length+')';
      if(group.evidence)block.querySelector('h4').remove();
      const list=block.querySelector('div'),more=block.querySelector('button');
      let n=0;
      function next(){
        for(const row of group.cards.slice(n,n+4)){
          const card=document.createElement('article');
          card.innerHTML='<header><b></b><time></time></header>';
          card.querySelector('b').textContent=(group.evidence?'Reported rating · ':row.local?'Customer photo · ':'')+row.rating+' ★';
          if(row.posted){
            const date=card.querySelector('time');
            date.dateTime=row.posted;
            date.textContent=new Date(row.posted).toLocaleDateString('en-IN',{dateStyle:'medium',timeZone:'UTC'});
          }
          if(row.summary){
            const text=document.createElement('p');
            text.textContent=row.summary;
            card.append(text);
          }
          if(row.photos.length)card.append(photoStrip(row.photos,group.name));
          if(row.helpful>0){
            const votes=document.createElement('small');
            votes.textContent=row.helpful+' found this helpful';
            card.append(votes);
          }
          list.append(card);
          n++;
        }
        more.hidden=n>=group.cards.length;
      }
      more.onclick=next;
      next();
      section.append(block);
    }
    document.getElementById('pdpReviewsSection').append(section);
  }
  async function show(p,request){
    const row=await catalogueRequest('feedback?id='+encodeURIComponent(p.id));
    if(request!==version || row?.source!=='Meesho' || row.slug!==p.slug)return;
    if(!row.groups && (
       !Array.isArray(row.counts) || row.counts.length!==5 ||
       !row.counts.every(n=>Number.isSafeInteger(n)&&n>=0))) return;
    const sample=row.groups?.length || row.counts.reduce((a,b)=>a+b,0);
    if(!sample)return;
    const panel=document.createElement('section');
    panel.id='listingSnapshot';
    const snapshot=row.groups?.find(g=>g.id===p.id)?.snapshot;
    const stats=snapshot ? [snapshot.average,snapshot.ratings,snapshot.reviews,
      [5,4,3,2,1].map(star=>snapshot['stars'+star])] : Object.hasOwn(totals,row.code) && totals[row.code];
    let chart='';
    if(stats){
      const [average,ratings,reviews,bins]=stats;
      if(bins.reduce((a,b)=>a+b,0)!==ratings)return;
      chart=`<div class="dr-score"><div><strong>${average.toFixed(1)} / 5</strong><div aria-hidden="true" class="snapshot-stars">${"★".repeat(Math.round(average))}${"☆".repeat(5-Math.round(average))}</div>
        <small>${fmt(ratings)} ratings<br>${fmt(reviews)} reviews</small></div>
        <div>${bins.map((n,i)=>`<div class="dr-bar">${5-i}★ <progress aria-label="${5-i} stars" value="${n}" max="${ratings}"></progress> ${fmt(n)}</div>`).join('')}</div></div>`;
    }
    if(row.groups)return showGroups(p,row.groups,chart);
    if(row.code==='7v83p7' && row.archive?.length){
      const section=document.getElementById('kurtiHighlights') || panel;
      section.innerHTML='<small>Archived ratings</small>'+chart+
        '<small>Review summaries from another marketplace</small>';
      showArchive(section,row.archive);
      if(section===panel)document.getElementById('pdpReviewsSection').append(panel);
      return;
    }
    panel.innerHTML=`<small>Review summaries from another marketplace</small>${chart}
      <details open><summary>Highlights from ${fmt(sample)} reviews</summary>
      <p></p><small>These highlights cover a subset and may favour higher ratings.</small></details>`;
    if(document.getElementById('kurtiHighlights')?.isConnected){
      if(chart)document.getElementById('kurtiHighlights').insertAdjacentHTML('afterbegin','<small>Archived ratings</small>'+chart);
      return;
    }
    panel.querySelector('p').textContent=row.summary;
    document.getElementById('pdpReviewsSection').append(panel);
  }
})();
