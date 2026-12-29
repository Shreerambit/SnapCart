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
  async function show(p,request){
    const row=await catalogueRequest('feedback?id='+encodeURIComponent(p.id));
    if(request!==version || row?.source!=='Meesho' || row.slug!==p.slug ||
       !Array.isArray(row.counts) || row.counts.length!==5 ||
       !row.counts.every(n=>Number.isSafeInteger(n)&&n>=0)) return;
    const sample=row.counts.reduce((a,b)=>a+b,0);
    if(!sample)return;
    const panel=document.createElement('section');
    panel.id='listingSnapshot';
    const stats=Object.hasOwn(totals,row.code) && totals[row.code];
    let chart='';
    if(stats){
      const [average,ratings,reviews,bins]=stats;
      if(bins.reduce((a,b)=>a+b,0)!==ratings)return;
      chart=`<div class="dr-score"><div><strong>${average.toFixed(1)} / 5</strong><div aria-hidden="true" class="snapshot-stars">${"★".repeat(Math.round(average))}${"☆".repeat(5-Math.round(average))}</div>
        <small>${fmt(ratings)} ratings<br>${fmt(reviews)} reviews</small></div>
        <div>${bins.map((n,i)=>`<div class="dr-bar">${5-i}★ <progress aria-label="${5-i} stars" value="${n}" max="${ratings}"></progress> ${fmt(n)}</div>`).join('')}</div></div>`;
    }
    panel.innerHTML=`<h3>External customer feedback · ${stats?'Listing snapshot':'Review sample'}</h3>
      <small>External reviews · Excluded from SnapCart buyer ratings</small>${chart}
      <details open><summary>Highlights from ${fmt(sample)} reviews</summary>
      <p></p><small>These highlights cover a subset and may favour higher ratings.</small></details>`;
    if(document.getElementById('kurtiHighlights')?.isConnected){
      if(chart)document.getElementById('kurtiHighlights').insertAdjacentHTML('afterbegin','<small>External listing totals · archived snapshot</small>'+chart);
      return;
    }
    panel.querySelector('p').textContent=row.summary;
    document.getElementById('pdpReviewsSection').append(panel);
  }
})();
