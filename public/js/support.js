(() => {
  const byId = id => document.getElementById(id);
  const form = byId('contactForm');
  const status = byId('supportResult');
  const guide = byId('supportGuide');
  const log = byId('guideLog');
  const local = ['localhost','127.0.0.1'].includes(location.hostname);
  byId('supportMode').textContent = local
    ? 'Local preview · Messages stay on this computer.'
    : 'Message delivery is unavailable. Use a listed contact option.';
  const button = form.querySelector('[type=submit]');
  button.disabled = !local;

  // The original seed values are examples, not verified contact channels.
  window.supportChannels = settings => {
    const email = String(settings.support_email || '').trim();
    const tel = String(settings.support_phone || '').replace(/[^0-9]/g,'');
    const wa = String(settings.support_whatsapp || settings.whatsapp_number || '').replace(/[^0-9]/g,'');
    const mail = byId('supportEmail'), phone = byId('supportPhone'), whatsapp = byId('supportWhatsApp');
    mail.hidden = !/^[^\s@?&]+@[^\s@?&]+\.[^\s@?&]+$/.test(email) || email.toLowerCase()==='hello@snapcart.in';
    if (!mail.hidden) {
      mail.querySelector('span').textContent = email;
      mail.href = 'mailto:'+email;
    }
    const valid = n => /^[1-9]\d{9,14}$/.test(n) && !n.endsWith('9876543210');
    phone.hidden = !valid(tel);
    if (!phone.hidden) {
      phone.href = 'tel:+'+(tel.length===10?'91':'')+tel;
      phone.textContent = 'Call '+settings.support_phone;
    }
    whatsapp.hidden = !valid(wa);
    if (!whatsapp.hidden) whatsapp.href = 'https://wa.me/'+(wa.length===10?'91':'')+wa;
  };

  const questions = [
    ['Delivery','Where is my order?', 'Open Track Order with the order ID from your confirmation. Have the last four digits of your registered phone number ready.', 'track','Track an order'],
    ['Payments','I paid by UPI. Why is my order pending?', 'Check the payment status on the tracking page. If your account was debited, avoid paying again. Include your order ID when you ask for a review.', 'track','Check status'],
    ['Returns','Can I return an item?', 'Unopened or defective items can be returned within seven days of delivery. For damage, contact support within 48 hours and keep photos of the item.', 'refund','Read the return policy'],
    ['Returns','How can I check a refund?', 'Choose Returns in the message form and include the order ID and the date you requested the refund. Do not include bank account details.'],
    ['Delivery','When will my order arrive?', 'Standard delivery within India is free. The shipping policy lists delivery in 3–6 business days.', 'shipping','Shipping policy'],
    ['Account','Where can I see past purchases?', 'Sign in with your customer account and open My Orders. For a guest purchase, use Track Order instead.', 'orders','My orders']
  ];
  const faqs = byId('supportQuestions');
  function showTopic(topic) {
    form.elements.topic.value = topic;
    const match = faqs.querySelector('[data-topic="'+topic+'"]');
    if (match?.getAttribute('aria-expanded')==='false') match.click();
    form.scrollIntoView({block:'start'});
    form.elements.message.focus({preventScroll:true});
  }
  questions.forEach(([topic,title,answer,route,label],i) => {
    const row = document.createElement('div');
    row.className = 'help-row';
    row.innerHTML = '<button type="button" aria-expanded="false" aria-controls="answer'+i+'"></button><div id="answer'+i+'" inert><p></p></div>';
    const q = row.firstElementChild, panel = q.nextElementSibling, p = panel.firstElementChild;
    q.dataset.topic = topic;
    q.textContent = title;
    p.textContent = answer;
    if (route) {
      const link=document.createElement('a');
      link.href='#'+route;
      link.textContent=label+' →';
      p.append(link);
    }
    q.onclick = () => {
      panel.inert = !panel.inert;
      q.setAttribute('aria-expanded',String(!panel.inert));
    };
    faqs.append(row);
  });
  document.querySelectorAll('[data-help]').forEach(el=>el.onclick=()=>showTopic(el.dataset.help));
  const say = (text,customer=false) => {
    const p=document.createElement('p');
    p.textContent=text;
    if(customer) p.className='customer';
    log.append(p);
    log.scrollTop=log.scrollHeight;
  };
  let chosen='Other';
  say('Choose a topic for an instant answer. This chat is automated.');
  for (const [topic,title,answer] of questions) {
    const option=document.createElement('button');
    option.type='button';
    option.textContent=title;
    option.onclick=()=>{chosen=topic;say(title,true);say(answer);};
    byId('guideChoices').append(option);
  }
  byId('guideOpen').onclick=()=>guide.showModal();
  byId('guideClose').onclick=()=>guide.close();
  byId('guideMessage').onclick=()=>{guide.close();showTopic(chosen);};
  const activeLabel=button.innerHTML;
  form.oninput=event=>{
    event.target.setCustomValidity('');
    status.textContent='';
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if(button.disabled) return;
    const fields = new FormData(form);
    const message = form.elements.message;
    if (message.value.trim().length<10) {
      message.setCustomValidity('Please describe the issue in at least 10 characters.');
      message.reportValidity();
      return;
    }
    button.disabled=true;
    button.textContent='Saving…';
    form.setAttribute('aria-busy','true');
    status.textContent='';
    try {
      const response=await fetch('/api/support',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(fields)),signal:AbortSignal.timeout(12000)});
      const receipt=await response.json();
      if (response.status!==201 || receipt.ok!==true || receipt.local!==true || !/^[a-f0-9-]{36}$/.test(receipt.id)) throw Error();
      if ([...fields].every(([k,v])=>form.elements[k].value===v)) form.reset();
      status.dataset.state='success';
      status.textContent='Saved in the local support inbox. Reference '+receipt.id.slice(0,8).toUpperCase()+'. No email was sent.';
    } catch {
      status.dataset.state='error';
      status.textContent='We couldn’t confirm receipt. Your message is still here. Please try again.';
    } finally {
      button.disabled=false;
      button.innerHTML=activeLabel;
      form.removeAttribute('aria-busy');
    }
  };
})();
