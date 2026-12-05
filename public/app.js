import {workbook} from './excel.js';
const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const toast = document.querySelector('#toast');
const html = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const n = value => `<bdi>${html(Number(value || 0).toLocaleString('en-US'))}</bdi>`;
const money = (value, currency) => `<bdi>${html((Number(value || 0)/100).toLocaleString('en-US',{maximumFractionDigits:2}))} ${html(currency)}</bdi>`;
const today = () => new Date().toLocaleDateString('sv-SE');
const roles = { admin:'مدير النظام (أدمن)', warehouse:'أمين المستودع', technician:'فني تركيب', maintenance:'فني صيانة' };
const kind = { issue:'صرف عهدة', install:'تركيب', return:'مرتجع عهدة', count:'تسوية جرد', receive:'استلام صيانة', replacement:'بديل ضمان', repair_customer:'إعادة للعميل', repair_stock:'تسليم بديل للمستودع', repair_factory:'إرسال إلى الصين', reversal:'حركة عكسية' };
const states = { pending:'بانتظار التأكيد', approved:'معتمد', rejected:'مرفوض', received:'قيد الصيانة', customer:'تم الإصلاح والإعادة', stock:'تم الإصلاح والتسليم للمستودع', factory:'أُرسل إلى الصين', cancelled:'ملغى' };
const errors = {
  wrong_password:'كلمة السر الحالية غير صحيحة.',
  record_in_use:'السجل مرتبط بحركات أو موظفين. يمكنك تعديل اسمه.', required_warehouse:'هذا المستودع مرتبط بدورة العمل في الفرع.',odoo_product_unmapped:'طابق رمز المنتج مع منتج واحد في أودو.',
  unauthorized:'انتهت الجلسة. سجّل الدخول من جديد.', forbidden:'ليست لديك صلاحية لهذا الإجراء.', not_found:'السجل غير موجود.',
  invalid_input:'تأكد من الحقول المطلوبة والأرقام.', invalid_account:'تحقق من بيانات الحساب وطول كلمة السر.',
  invalid_login:'استخدم اسم دخول من 3 أحرف إنكليزية على الأقل.', bad_login:'اسم الدخول أو كلمة المرور غير صحيحة.',
  rate_limited:'محاولات كثيرة. أعد المحاولة لاحقاً.', already_setup:'الحساب الإداري الأول موجود.',
  insufficient_stock:'الرصيد المتاح غير كافٍ. راجع العهدة أو المستودع.', stale_count:'الرصيد تغيّر بعد تسجيل الجرد. ارفض الطلب وسجّل جرداً جديداً.',
  already_processed:'تم تنفيذ الإجراء سابقاً.', duplicate:'السجل موجود أو الحركة معكوسة مسبقاً.',
  invalid_transition:'هذا الإجراء غير متاح للحالة الحالية.', invalid_stores:'اختر متجراً واحداً على الأقل ضمن فرع الفني.',
  inactive_account:'حساب الفني موقوف.', invalid_date:'التاريخ غير صالح.', invalid_phone:'رقم الجوال غير صالح.',
  order_or_phone:'أدخل رقم طلب سلة أو جوال العميل.', invalid_photo:'اختر صورة JPG أو PNG أو WebP أصغر حجماً.',
  out_of_warranty:'تاريخ الطلب خارج فترة الضمان المحددة بسنتين.', mapping_in_use:'معرّف الموقع مرتبط بسجل مستخدم.',
  odoo_not_configured:'ربط أودو غير مفعّل.', odoo_location_unmapped:'اربط مستودعات الحركة بمواقعها في أودو.',
  odoo_import_rejected:'أودو رفض السجل.', odoo_connection_failed:'تعذّر الاتصال بأودو.', odoo_duplicate_sku:'يوجد SKU مكرر في أودو.',
  odoo_invalid_configuration:'إعدادات أودو تحتاج مراجعة.', odoo_invalid_response:'تعذّرت قراءة بيانات أودو.',
  server_error:'تعذّر حفظ العملية. راجع السجل قبل إعادة المحاولة.', network:'تعذّر الوصول إلى التطبيق. تحقّق من اتصالك بالخادم.'
};
const tabs = {
  account:['حسابي'],
  home:['الرئيسية','home'], stock:['العُهد والمخزون','stock'], installs:['التركيبات','installs'], returns:['المرتجعات','returns'],
  counts:['الجرد','counts'], repairs:['الصيانة','repairs'], reports:['التقارير','reports'], admin:['الإعدادات','admin']
};
const tabRoles = {
  admin:['home','stock','installs','repairs','returns','counts','reports','admin'],
  warehouse:['home','stock','returns','counts','reports'],
  technician:['home','stock','installs','returns','reports'],
  maintenance:['home','repairs','reports']
};
let state, report = {}, preview = null, odoo = null, page = 'home', more = false, toastTimer, generation = 0;
let filters = { from:'', to:'', technician:'', store:'', kind:'', offset:0 };

function notify(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 5500);
}

function errorText(error) {
  return errors[error.message] || (/^odoo_http_\d+$/.test(error.message) ? `رمز خطأ أودو ${error.message.split('_').at(-1)}.` : errors.server_error);
}

async function api(path, data) {
  let response;
  try {
    response = await fetch(`/api/${path}`, data === undefined ? {} : {
      method:'POST', headers:data instanceof FormData ? {} : { 'Content-Type':'application/json' },
      body:data instanceof FormData ? data : JSON.stringify(data)
    });
  } catch { throw Error('network'); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(result.error || 'server_error');
  return result;
}

const iconPaths = {
  "home": "M3 10 12 3l9 7v10h-6v-6H9v6H3z",
  "stock": "m3 7 9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5",
  "installs": "M4 4h16v12H4z M8 20h8 M12 16v4 M8 10l3 3 5-6",
  "returns": "m8 4-5 5 5 5 M3 9h11a6 6 0 0 1 0 12h-4",
  "counts": "M9 4H5v17h14V4h-4 M9 2h6v5H9z M8 13l3 3 5-6",
  "repairs": "M14 5a6 6 0 0 0-7 7L3 17a2.8 2.8 0 0 0 4 4l6-7a6 6 0 0 0 7-8l-4 4-3-3 4-4z",
  "reports": "M4 3v17h17 M8 16v-4 M13 16V7 M18 16v-6",
  "admin": "M3 7h7m5 0h6 M3 17h12m4 0h2 M15 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0 M19 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
  "more": "M5 12h.1 M12 12h.1 M19 12h.1",
  "close": "m6 6 12 12 M18 6 6 18",
  "brand": "M12 2 22 12 12 22 2 12z M12 7l5 5-5 5-5-5z",
  "factory": "M3 21V10l6 3v-3l6 3V4h4l2 17z",
  "done": "m4 12 5 5L20 6",
  "store": "M4 10v11h16V10 M2 10l3-7h14l3 7 M2 10q2 4 5 0 2 4 5 0 2 4 5 0 3 4 5 0 M9 21v-6h5v6",
  "receive": "M3 13v8h18v-8 M12 2v13m-5-5 5 5 5-5",
  "issue": "M3 13v8h18v-8 M12 15V2m-5 5 5-5 5 5"
};
const icon = value => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${value === 'more' ? 3.5 : 1.7}" stroke-linecap="round" stroke-linejoin="round"><path d="${iconPaths[value]}"/></svg>`;
const brand = extra => `<div class="brand ${extra || ''}"><span class="brand-mark" aria-hidden="true">${icon('brand')}</span> مِحور</div>`;
const button = (label, action, appearance = '', id = '') => `<button type="button" class="button ${appearance}" data-action="${action}" data-id="${html(id)}">${label}</button>`;
const nav = key => `<button type="button" class="nav-button" data-action="nav" data-id="${key}"${page === key ? ' aria-current="page"' : ''}>${icon(tabs[key][1])}<span>${tabs[key][0]}</span></button>`;
const status = (value, tone = '') => `<span class="pill ${tone}">${html(value)}</span>`;
const empty = text => `<div class="empty">${text}</div>`;
const panel = (title, body, action = '') => `<section class="panel"><div class="panel-title"><h2>${title}</h2>${action}</div>${body}</section>`;
const header = (title, description, action = '') => `<header class="page-head"><div><h1>${title}</h1>${description ? `<p>${description}</p>` : ''}</div>${action}</header>`;
const getRole = () => state.user.role;
const canIssue = () => state.user.manages_stock || ['admin','warehouse'].includes(getRole());
const visibleTabs = () => state.user.manages_stock ?
  [...tabRoles.technician.slice(0,-1), 'counts', 'reports'] : tabRoles[getRole()];
const branch = id => state.branches.find(row => row.id === id)?.name || id;
const eventDate = value => {
  const parsed = new Date(value.replace(' ','T')+'Z');
  const timezone = { sa:'Asia/Riyadh', sy:'Asia/Damascus', iq:'Asia/Baghdad' }[state.user.branch];
  return `<bdi>${html(new Intl.DateTimeFormat('en-GB',{dateStyle:'short',timeStyle:'short',timeZone:timezone}).format(parsed))}</bdi>`;
};
const dateOnly = value => `<bdi>${html(value)}</bdi>`;
const entry = (label, key, type = 'text', opts = '') => `<label>${label}<input name="${key}" type="${type}" ${opts}></label>`;
const area = (label, key, opts = '') => `<label class="wide">${label}<textarea name="${key}" rows="3" ${opts}></textarea></label>`;
const option = (value, title, selected) => `<option value="${html(value)}"${String(value) === String(selected) ? ' selected' : ''}>${html(title)}</option>`;
const select = (label, key, list, selected = '', required = true, first = 'اختر…') => `<label>${label}<select name="${key}" ${required ? 'required' : ''}>${option('',first,selected)}${list.map(([id,name]) => option(id,name,selected)).join('')}</select></label>`;
const lookup = (rows, title = row => row.name) => rows.map(row => [row.id,title(row)]);
const products = (active = true) => lookup(state.products.filter(row => !active || row.active), row => `${row.name} · ${row.sku}`);
const ownedProducts = (active = true) => products(active).filter(([id]) => state.stock.some(row => row.product === id));
const stores = () => lookup(state.stores);
const has = key => key === 'account' || visibleTabs().includes(key);

function table(labels, rows, message = 'لا يوجد حالياً.') {
  if (!rows.length) return empty(message);
  return `<div class="table-wrap"><table><thead><tr>${labels.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(row => `<tr>${row.map((cell,index) => `<td data-label="${labels[index]}">${cell ?? '—'}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>`;
}

const credit = '<footer class="credit"><a dir="ltr" lang="en" href="https://github.com/Ahmed-Almohamed" target="_blank" rel="noopener noreferrer">MADE BY SY0S</a></footer>';
function thumbnail(product) {
  return product?.has_photo ? `<img class="product-thumb" loading="lazy" src="/api/product-photo/${Number(product.id)}" alt="">` : '';
}
async function encodeImage(file, maxEdge = 620) {
  if (!file.type.startsWith('image/') || file.size>16000000) throw Error('invalid_photo');
  const url=URL.createObjectURL(file);
  try {
    const img=new Image(); img.src=url; await img.decode();
    const scale=Math.min(1,maxEdge/Math.max(img.width,img.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.width*scale)); canvas.height=Math.max(1,Math.round(img.height*scale));
    const ctx=canvas.getContext('2d'); ctx.fillStyle='white'; ctx.fillRect(0,0,canvas.width,canvas.height); ctx.drawImage(img,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',0.76).split(',')[1];
  } catch { throw Error('invalid_photo'); } finally { URL.revokeObjectURL(url); }
}
function auth(setup, message = '') {
  const form = setup
    ? entry('اسم المسؤول','name','text','required autocomplete="name"') + entry('رمز التهيئة','token','password','required autocomplete="off"')
    : '';
  app.innerHTML = `<main class="auth"><div class="auth-brand">${brand()}</div><section class="panel">
    <h2>${setup ? 'إعداد الحساب الإداري' : 'تسجيل الدخول'}</h2>
    <form data-form="${setup ? 'setup' : 'login'}"><div class="fields">${form}
    ${entry('اسم الدخول','login','text','required autocomplete="username" autocapitalize="off" dir="ltr"')}
    ${entry('كلمة المرور','password','password',`required ${setup ? 'autocomplete="new-password"' : 'autocomplete="current-password"'} dir="ltr"`)}
    <p class="form-message wide" aria-live="polite">${html(message)}</p></div>
    <div class="action-row"><button class="button">${setup ? 'إنشاء الحساب' : 'دخول'}</button></div></form>
    </section>${credit}</main>`;
}

function dashboard() {
  const role = getRole();
  const total = state.stock.reduce((sum,row) => sum+row.quantity,0);
  const pendingReturns = state.returns.filter(row => row.status === 'pending').length;
  const openRepairs = state.repairs.filter(row => row.state === 'received').length;
  const pendingCounts = state.counts.filter(row => row.status === 'pending').length;
  const actions = role === 'technician' ? [['تسجيل تركيب','install','installs'],['طلب مرتجع','return','returns']] :
    role === 'maintenance' ? [['استلام جهاز','receive','receive'],['متابعة الصيانة','repairs','repairs']] :
    [['صرف عهدة','issue','issue'],['تسجيل جرد','count','counts']];
  if (state.user.manages_stock) actions.push(['صرف من مستودعي','issue','issue'],['تسجيل جرد','count','counts']);
  const metrics = role === 'maintenance' ? [['قيد الصيانة',openRepairs,'repairs'],['أُرسلت للصين',state.repairs.filter(r=>r.state==='factory').length,'factory'],['مكتملة',state.repairs.filter(r=>['customer','stock'].includes(r.state)).length,'done']] :
    [[role === 'technician' ? 'قطع بعهدتي' : 'قطع بالمخزون',total,'stock'],['مرتجعات معلّقة',pendingReturns,'returns'],role === 'technician' ? ['متاجري',state.stores.length,'store'] : role === 'admin' ? ['قيد الصيانة',openRepairs,'repairs'] : ['جرد بانتظار الاعتماد',pendingCounts,'counts']];
  return `<section class="hero"><div class="hero-copy">
    <h1>${role === 'technician' ? 'عُهدتي وتركيباتي' : role === 'maintenance' ? 'الصيانة والضمان' : 'إدارة الفنيين'}</h1>
    ${button('سجل الحركات','nav','', 'reports')}</div>
    <div class="hero-actions">${actions.map(([label,action,symbol]) => `<button class="feature" data-action="${action === 'repairs' ? 'nav' : action}" data-id="${action}">${icon(symbol)}<span>${label}</span></button>`).join('')}</div>
    </section><section class="metrics" aria-label="ملخص">${metrics.map(([label,value,symbol]) => `<article class="metric"><div class="metric-label">${icon(symbol)}${label}</div><strong>${n(value)}</strong></article>`).join('')}</section>
    <div class="grid">${panel('آخر الحركات',movementTable((report.movements || []).slice(0,5),true),button('عرض السجل','nav','quiet','reports'))}
    ${panel('الوصول السريع',`<div class="quick-list">${visibleTabs().filter(key => key !=='home' && key!=='admin').slice(0,4).map(key => `<button class="quick" data-action="nav" data-id="${key}">${icon(tabs[key][1])}${tabs[key][0]}</button>`).join('')}</div>`)}</div>`;
}

function movementTable(rows, compact = false) {
  return table(compact ? ['الحركة','المنتج','الكمية',''] : ['الحركة','المنتج','الكمية','الفني أو المستودع','التاريخ','إجراء'],
    rows.map(row => {
      const basic = [`${html(kind[row.kind])} ${row.reversed ? status('معكوسة','neutral') : ''}`,html(row.product_name),n(row.quantity)];
      if (!compact) basic.push(html(row.technician_name || row.source_name || row.destination_name || '—'),eventDate(row.created_at));
      return [...basic,button('التفاصيل','movement','secondary',row.id)];
    }), 'لا يوجد حالياً.');
}

function stockPage() {
  return header(state.user.manages_stock ? 'مستودعي' : getRole() === 'technician' ? 'عُهدتي' : 'العُهد والمخزون','',
    canIssue() ? button(state.user.manages_stock ? 'صرف من مستودعي' : 'صرف عهدة','issue') : '') +
    filterForm(page)+panel('حركات المخزون خلال الفترة',movementTable(report.movements || [])+paging())+panel('الأرصدة الحالية',table(['المستودع','المنتج','SKU','الكمية'],state.stock.map(row => [
      html(row.warehouse_name), thumbnail(state.products.find(p=>p.id===row.product))+html(row.product_name), dateOnly(row.sku), n(row.quantity)
    ]),'لا يوجد حالياً.')) +
    (getRole() !== 'technician' && state.technicians.length ? panel('الفنيون',table(['الاسم','المدينة','الجوال','المتاجر','الفرع'],state.technicians.map(row => [
      html(row.name),html(row.city),dateOnly(row.phone),html(row.store_names),html(branch(row.branch))
    ]))) : '');
}

function filterForm(type) {
  const moves=['installs','reports','stock'].includes(type);
  return `<form class="filters" data-form="filters">${entry('من','from','date',`value="${html(filters.from)}"`)}
    ${entry('إلى','to','date',`value="${html(filters.to)}"`)}
    ${moves && state.technicians.length ? select('الفني','technician',lookup(state.technicians),filters.technician,false,'كل الفنيين') : ''}
    ${moves && state.stores.length ? select('المتجر','store',stores(),filters.store,false,'كل المتاجر') : ''}
    ${type === 'reports' ? select('الحركة','kind',Object.entries(kind),filters.kind,false,'كل الحركات') : ''}
    <button class="button">بحث</button>${button('كل الفترة','clear-filters','secondary')}${button('تصدير Excel','excel','quiet')}</form>`;
}

function paging(){
  return '<div class="action-row">'+(filters.offset?button('السابق','paginate','secondary','prev'):'')+(report.more?button('التالي','paginate','secondary','next'):'')+'</div>';
}
async function exportReport(){
  const currentPage=page, selected={...filters}, data=state, sheets=[];
  const add=(name,columns,records)=>sheets.push({name,headers:columns.map(c=>c[0]),rows:records.map(row=>columns.map(([,key])=>typeof key==='function'?key(row):row[key]))});
  const created=['التاريخ والوقت',r=>localStamp(r.created_at)];
  const condition=['الحالة',r=>states[r.status]||r.status];
  const period=currentPage==='admin'?'البيانات الحالية':(!selected.from&&!selected.to?'كل الفترة':`من ${selected.from||'البداية'} إلى ${selected.to||'اليوم'}`);
  if(['reports','installs','stock'].includes(currentPage)){
    const query=new URLSearchParams({...selected,limit:200,offset:0});
    if(currentPage==='installs')query.set('kind','install');
    const records=[];
    let first;
    for(let offset=0;;offset+=200){
      query.set('offset',offset);
      const result=await api('report?'+query);
      first??=result;
      records.push(...result.movements);
      if(!result.more)break;
    }
    add(currentPage==='installs'?'التركيبات':'الحركات',[
      created,['المرجع','reference'],['الحركة',r=>kind[r.kind]],['المنتج','product_name'],['رمز المنتج','sku'],['الكمية','quantity'],
      ['الفني','technician_name'],['المتجر','store_name'],['المصدر','source_name'],['الوجهة','destination_name'],
      ['رقم الطلب',r=>r.details.order],['الجوال',r=>r.details.phone],['أجر التركيب',r=>r.details.fee==null?'':r.details.fee/100],
      ['العملة','currency'],['رقم الشحنة',r=>r.details.shipment||r.details.tracking],['المنفّذ','actor_name'],['الحالة',r=>r.reversed?'معكوسة':r.kind==='reversal'?'عكس':'مسجّلة']
    ],records);
    if(currentPage==='stock')add('الأرصدة الحالية',[['المستودع','warehouse_name'],['المنتج','product_name'],['رمز المنتج','sku'],['الكمية','quantity']],data.stock);
    else add('أجور التركيبات',[['العملة','currency'],['عدد التركيبات','jobs'],['القطع','pieces'],['إجمالي الأجور',r=>r.amount/100]],first.totals);
    if(currentPage==='installs'&&data.user.role==='admin'){
      add('تركيبات غير مطابقة',[created,['المتجر','store_name'],['رقم الطلب','order_no'],['الجوال','phone'],['الفني','technician_name']],first.unlinked);
      add('طلبات بانتظار التركيب',[['تاريخ الطلب','order_date'],['المتجر','store_name'],['رقم الطلب','order_no']],first.missing);
    }
  }else if(currentPage==='returns'){
    add('المرتجعات',[created,['الفني','technician_name'],['المنتج','product_name'],['رمز المنتج','sku'],['الكمية','quantity'],['السبب','reason'],condition],data.returns.filter(withinPeriod));
  }else if(currentPage==='counts'){
    add('الجرد',[created,['المستودع','warehouse_name'],['المنتج','product_name'],['رمز المنتج','sku'],['الرصيد المسجّل','expected'],['الكمية الفعلية','actual'],['الفرق',r=>r.actual-r.expected],condition],data.counts.filter(withinPeriod));
  }else if(currentPage==='repairs'){
    add('الصيانة',[created,['المنتج','product_name'],['المتجر','store_name'],['رقم الطلب','order_no'],['تاريخ الشراء','order_date'],['البوليصة','tracking'],['العطل','problem'],['الحالة',r=>states[r.state]],['بديل ضمان',r=>r.replacement?'نعم':'لا'],['تكلفة الإصلاح',r=>r.cost==null?'':r.cost/100],['العملة','currency']],data.repairs.filter(withinPeriod).filter(r=>!selected.repair||r.state===selected.repair));
  }else if(currentPage==='admin'){
    add('الموظفون',[['الاسم','name'],['اسم الدخول','login'],['الصلاحية',r=>roles[r.role]],['الفرع',r=>branch(r.branch)],['المدينة','city'],['الجوال','phone']],data.accounts);
    add('المنتجات',[['المنتج','name'],['رمز المنتج','sku'],['الحالة',r=>r.active?'نشط':'مؤرشف']],data.products);
    for(const [name,rows] of [['المتاجر',data.stores],['المستودعات',data.warehouses]])add(name,[['الاسم','name'],['الفرع',r=>branch(r.branch)]],rows);
  }else return;
  const href=URL.createObjectURL(workbook(sheets,period));
  const a=document.createElement('a');a.href=href;a.download=`محور - ${tabs[currentPage][0]} - ${today()}.xlsx`;
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),60000);
}
function reportsPage() {
  const installs = page === 'installs';
  const totals = report.totals || [];
  const summary = totals.length ? panel('إجمالي أجور التركيبات',table(['العملة','التركيبات','القطع','المستحقات'],
    totals.map(row => [html(row.currency),n(row.jobs),n(row.pieces),money(row.amount,row.currency)]))) : '';
  const checks = getRole() === 'admin' && installs ? `<div class="grid">${panel('تركيبات غير مطابقة لطلب',table(['المتجر','رقم الطلب','الجوال','الفني'],
    (report.unlinked || []).map(row => [html(row.store_name),dateOnly(row.order_no || '—'),dateOnly(row.phone || '—'),html(row.technician_name)])))}
    ${panel('طلبات بانتظار تركيب',table(['المتجر','رقم الطلب','تاريخ الطلب'],(report.missing || []).map(row => [html(row.store_name),dateOnly(row.order_no),dateOnly(row.order_date)])))}</div>` : '';
  return header(installs ? 'التركيبات' : 'سجل الحركات','',
    installs && ['admin','technician'].includes(getRole()) ? button('تسجيل تركيب','install') : '') +
    panel(installs ? 'سجل التركيبات' : 'البحث بالحركات',filterForm(page) + movementTable(report.movements || []) +
      `<div class="action-row">${filters.offset > 0 ? button('السابق','paginate','secondary','prev') : ''}${report.more ? button('التالي','paginate','secondary','next') : ''}</div>`) + summary + checks;
}

function withinPeriod(row){
  const day=localStamp(row.created_at).slice(0,10);
  return (!filters.from||day>=filters.from)&&(!filters.to||day<=filters.to);
}
function localStamp(value){
  return new Date(Date.parse(value.replace(' ','T')+'Z')+10800000).toISOString().slice(0,19).replace('T',' ');
}
function returnsPage() {
  return header('المرتجعات','',['admin','technician'].includes(getRole()) ? button('طلب مرتجع','return') : '') +
    filterForm(page)+panel('طلبات المرتجع',table(['التاريخ','الفني','المنتج','الكمية','السبب','الحالة','إجراء'],state.returns.filter(withinPeriod).map(row => [eventDate(row.created_at),
      html(row.technician_name),html(row.product_name),n(row.quantity),html(row.reason),
      status(states[row.status],row.status === 'approved' ? 'success' : ''),row.status === 'pending' && getRole() !== 'technician' ? button('تأكيد الاستلام','approve-return','',row.id) + (getRole()==='admin' ? button('حذف الطلب','cancel-return','quiet',row.id) : '') : '—'
    ])));
}

function countsPage() {
  return header('الجرد','',button('تسجيل جرد','count')) +
    filterForm(page)+panel('طلبات الجرد',table(['التاريخ','المستودع','المنتج','المسجّل','الفعلي','الفرق','الحالة','إجراء'],state.counts.filter(withinPeriod).map(row => [eventDate(row.created_at),
      html(row.warehouse_name),html(row.product_name),n(row.expected),n(row.actual),n(row.actual-row.expected),status(states[row.status],row.status === 'approved' ? 'success' : ''),
      row.status === 'pending' && getRole() === 'admin' ? `<div class="action-row">${button('اعتماد','approve-count','',row.id)}${button('رفض','reject-count','secondary',row.id)}</div>` : '—'
    ])));
}

function repairsPage() {
  return header('الصيانة والضمان','',button('استلام جهاز','receive')) +
    filterForm(page)+`<form class="filters" data-form="repair-filter">${select('حالة الجهاز','state',Object.entries(states).filter(([key])=>['received','customer','stock','factory','cancelled'].includes(key)),filters.repair,false,'كل الحالات')}<button class="button">بحث</button></form>` +
    panel('أجهزة الصيانة',table(['تاريخ الاستلام','المنتج','الطلب والمتجر','البوليصة','الحالة','إجراء'],state.repairs.filter(withinPeriod).filter(row => !filters.repair || row.state===filters.repair).map(row => [eventDate(row.created_at),
      html(row.product_name),`${dateOnly(row.order_no)} · ${html(row.store_name)}`,dateOnly(row.tracking),
      `${status(states[row.state],['customer','stock'].includes(row.state) ? 'success' : '')}${row.replacement ? ' '+status('أُرسل بديل','neutral') : ''}`,
      button('التفاصيل','repair-view','secondary',row.id)
    ])));
}

function directoryActions(type,id,removable=true) {
  return button('تعديل',type+'-edit','secondary',id)+(removable?button('حذف',type+'-delete','quiet',id):'');
}

function adminPage() {
  const info = odoo || {};
  return header('الإعدادات','',button('تصدير Excel','excel','quiet')) +
    panel('حسابات الموظفين',table(['الموظف','الدخول','الصلاحية','الفرع','الحالة','إجراء'],state.accounts.map(row => [
      html(row.name),dateOnly(row.login),html(row.manages_stock ? 'فني تركيب + مستودع' : roles[row.role]),html(branch(row.branch)),status(row.active ? 'نشط' : 'موقوف',row.active ? 'success' : 'neutral'),
      button('إدارة','account-edit','secondary',row.id)
    ])),button('حساب جديد','account')) +
    panel('ربط أودو',`<div class="action-row">${status(info.configured ? 'الإعدادات موجودة' : 'الربط غير مفعّل',info.configured ? 'success' : 'neutral')}
      <span>مرسلة ${n(info.sent)} · معلّقة ${n(info.pending)}</span></div>
      <div class="action-row">${button('مزامنة الكتالوج','catalog','secondary')}${button('ربط موقع مستودع','mapping','secondary')}${button('إعادة الإرسال','odoo-retry','quiet')}</div>
      ${table(['المرجع','الحركة','المحاولات','الخطأ'],(info.errors || []).map(row => [
        dateOnly(row.reference),html(kind[row.kind]),n(row.attempts),html(errorText(Error(row.error)))
      ]),'لا يوجد حالياً.')}`) +
    panel('المتاجر',table(['المتجر','الفرع','إجراء'],state.stores.map(row=>[html(row.name),html(branch(row.branch)),directoryActions('store',row.id)])),button('إضافة متجر','store-new')) +
    panel('المستودعات',table(['المستودع','الفرع','موقع أودو','إجراء'],state.warehouses.map(row => [
      html(row.name),html(branch(row.branch)),row.odoo_id ? n(row.odoo_id) : '—',directoryActions('warehouse',row.id,row.kind==='odoo')
    ])),button('إضافة مستودع','warehouse-new')) +
    panel('إدارة المنتجات',table(['المنتج','SKU','الحالة','إجراء'],state.products.map(row => [
      thumbnail(row)+html(row.name),dateOnly(row.sku),status(row.active?'نشط':'مؤرشف',row.active?'success':'neutral'),button('تعديل','product-edit','secondary',row.id)+(row.active ? button('حذف','product-delete','quiet',row.id) : '')
    ])),button('إضافة منتج','product-new')) +
    panel('طلبات سلة وعملة الفرع',`<div class="action-row">${button('استيراد طلبات سلة','orders','secondary')}${button('عملة سوريا','currency','secondary')}</div>`);
}

function accountPage() {
  return header('حسابي', html(state.user.name)) + panel('تغيير كلمة السر', `<form data-form="account/password" class="account-form">
    ${entry('كلمة السر الحالية','current','password','required maxlength="128" autocomplete="current-password"')}
    ${entry('كلمة السر الجديدة','password','password','required maxlength="128" autocomplete="new-password"')}
    ${entry('تأكيد كلمة السر الجديدة','confirm','password','required autocomplete="new-password"')}
    <p class="form-message" role="alert"></p><button class="button">حفظ كلمة السر</button>
  </form>`) + button('تسجيل الخروج','logout','secondary');
}

function render() {
  const keys = visibleTabs();
  if (!has(page)) page = 'home';
  const body = { account:accountPage,home:dashboard,stock:stockPage,installs:reportsPage,reports:reportsPage,returns:returnsPage,counts:countsPage,repairs:repairsPage,admin:adminPage }[page]();
  const primary = keys.length > 5 ? keys.slice(0,4) : keys;
  const secondary = keys.slice(primary.length);
  app.innerHTML = `<div class="layout"><aside class="rail">${brand()}<nav aria-label="التنقل الرئيسي">${keys.map(nav).join('')}</nav>
    <div class="rail-foot">${preview ? '<small>نسخة محلية تجريبية</small>' : ''}</div></aside>
    <main class="workspace"><div class="topbar">${brand('mobile-brand')}<span class="trail">مِحور / ${tabs[page][0]}${preview ? ' · نسخة تجريبية' : ''}</span>
    <button type="button" class="top-user" data-action="nav" data-id="account" aria-label="حسابي — ${html(state.user.name)}"><span class="avatar" aria-hidden="true">${html(state.user.name.slice(0,1))}</span><span>${html(state.user.name)}</span>
    </button></div>${body}${credit}</main>
    <nav class="mobile-nav" aria-label="التنقل على الجوال" style="--tabs:${primary.length+Number(secondary.length>0)}">
    ${primary.map(nav).join('')}${secondary.length ? `<button class="nav-button" data-action="more" aria-expanded="${more}"${secondary.includes(page) ? ' aria-current="page"' : ''}>${icon('more')}المزيد</button>` : ''}</nav>
    <nav class="mobile-more ${more ? 'open' : ''}" aria-label="المزيد">${secondary.map(nav).join('')}</nav></div>`;
}

async function refresh() {
  const ticket = ++generation;
  const query = new URLSearchParams({ ...filters, limit:100 });
  if (page === 'home') {
    query.set('limit',5);
    for (const key of ['from','to','technician','store','kind','offset']) query.delete(key);
  }
  if (page === 'installs') query.set('kind','install');
  try {
    const [next, nextReport, nextOdoo] = await Promise.all([
      api('state'),
      ['home','stock','installs','reports'].includes(page) ? api(`report?${query}`) : {},
      page === 'admin' ? api('odoo') : null
    ]);
    if (ticket !== generation) return;
    state = next; report = nextReport; odoo = nextOdoo;
    render();
  } catch (error) {
    if (ticket !== generation) return;
    if (error.message !== 'unauthorized') throw error;
    state = null;
    const setup = await api('setup');
    auth(setup.needed);
  }
}

function modal(title, form, fields, label = 'حفظ', footer = '') {
  if (dialog.open) dialog.close();
  dialog.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${title}</h2><button type="button" class="close" data-action="close" aria-label="إغلاق">${icon('close')}</button></div>
    ${form ? `<form data-form="${form}"><div class="fields">${fields}<p class="form-message wide" aria-live="polite"></p></div>
      <div class="action-row"><button class="button">${label}</button>${button('إلغاء','close','secondary')}</div></form>` : fields}${footer}`;
  dialog.showModal();
}

const hidden = value => `<input type="hidden" name="id" value="${html(value)}">`;
const qty = (key = 'quantity', label = 'الكمية', min = 1) => entry(label,key,'number',`required min="${min}" max="100000000" inputmode="numeric"`);
const price = (key,label) => entry(label,key,'number','required min="0" max="10000000000" step="0.01" inputmode="decimal" value="0"');
const productSelect = (list = products()) => select('المنتج','product',list)+'<div data-product-preview hidden></div>';
const technicianWarehouseField = (checked = false, hidden = false) => `<fieldset class="wide" data-technician-warehouse ${hidden ? 'hidden disabled' : ''}>
  <legend>مستودع الفني</legend><div class="checks"><label><input name="managesStock" type="checkbox" ${checked ? 'checked' : ''}>الفني يدير مخزونه كمستودع</label></div>
  <small>يمكنه صرف الأجهزة من رصيده لفنيي الفرع ورفع جرد مستودعه للاعتماد.</small></fieldset>`;
const summaryRows = rows => `<div class="detail-list">${rows.map(([key,val]) => `<div class="detail-item"><span>${key}</span><span>${val}</span></div>`).join('')}</div>`;

function formFor(action,id) {
  if (/^(store|warehouse)-(new|edit|delete)$/.test(action)) {
    const [type,operation]=action.split('-');
    const rows=type==='store'?state.stores:state.warehouses;
    const row=rows.find(item=>item.id===id);
    const subject=type==='store'?'المتجر':'المستودع';
    const fields=`<input type="hidden" name="type" value="${type}">`+(row?hidden(row.id):'');
    if(operation==='delete') modal('حذف '+subject,'directory/delete',fields+`<p>تأكيد حذف ${html(row.name)}؟</p>`,'حذف');
    else modal((row?'تعديل ':'إضافة ')+subject,'directory/save',fields+entry('الاسم','name','text',`required value="${html(row?.name)}"`)+(row?'':select('الفرع','branch',lookup(state.branches))));
  }
  const chooseTech = getRole()==='admin' ? select('الفني','technician',lookup(state.technicians.filter(row=>row.active))) : '';
  if (['product-edit','product-new'].includes(action)) {
    const row = state.products.find(p=>String(p.id)===id);
    modal(row?'تعديل منتج':'إضافة منتج','products/save',(row?hidden(row.id):'')+entry('اسم المنتج','name','text',`required value="${html(row?.name)}"`)+entry('رمز المنتج','sku','text',`required value="${html(row?.sku)}"`)+select('الحالة','active',[['1','نشط'],['0','مؤرشف']],String(row?.active??1))+'<label class="wide">صورة المنتج (اختيارية)<input type="file" name="imageFile" accept="image/*"></label><div data-image-preview class="wide">'+thumbnail(row)+'</div>');
  }
  if (action==='product-delete') modal('حذف المنتج','products/delete',hidden(id)+'<p class="wide">سيُؤرشف المنتج مع حفظ حركاته السابقة. يمكن استعادته من تعديل المنتج.</p>','حذف');
  if (action==='cancel-return') modal('حذف طلب المرتجع','returns/cancel',hidden(id)+'<p>إلغاء الطلب المعلّق؟</p>','حذف');
  if (action==='record-edit') {
    const row=report.movements.find(r=>r.id===id), d=row.details;
    const input=(label,key,value,type='text')=>entry(label,key,type,`value="${html(value)}"`);
    modal('تعديل السجل','records/edit',hidden(id)+input('الكمية','quantity',row.quantity,'number')+
      (row.kind==='install'?input('رقم الطلب','order',d.order)+input('الجوال','phone',d.phone)+entry('أجر التركيب','fee','number',`step="0.01" min="0" required value="${d.fee/100}"`):'')+
      (row.kind==='issue'?input('رقم الشحنة','shipment',d.shipment):'')+(row.kind==='return'?input('سبب المرتجع','returnReason',d.reason):'')+area('سبب التعديل','reason','required'));
  }
  if (action === 'issue') {
    const own = state.user.manages_stock;
    const recipients = own ? state.technicians : state.technicians.filter(row=>row.active);
    modal(own ? 'صرف من مستودعي' : 'صرف عهدة','issue',select('الفني المستلم','technician',lookup(recipients))+
      productSelect(own ? ownedProducts() : products())+qty()+entry('رقم الشحنة','shipment','text','required dir="ltr"'));
  }
  if (action === 'install') modal('تسجيل تركيب','install',chooseTech+select('المتجر','store',stores())+productSelect(ownedProducts())+qty()+
    price('fee',`أجر التركيب (${html(state.branches.find(row=>row.id===state.user.branch)?.currency)})`)+
    entry('رقم طلب سلة','order','text','dir="ltr"')+entry('جوال العميل','phone','tel','dir="ltr"')+
    `<small class="wide">رقم الطلب أو جوال العميل مطلوب.</small><label class="wide">صورة التركيب<input name="photo" type="file" accept="image/jpeg,image/png,image/webp" required></label>`,'تسجيل');
  if (action === 'return') modal('طلب مرتجع','returns',chooseTech+productSelect(ownedProducts(false))+qty()+area('سبب الإرجاع','reason','required maxlength="500"'),'إرسال الطلب');
  if (action === 'approve-return') modal('تأكيد استلام المرتجع','returns/approve',`${hidden(id)}<p class="wide">بتأكيد الاستلام تنتقل القطع من عهدة الفني إلى مستودع الفرع.</p>`,'تأكيد الاستلام');
  if (action === 'count') modal('تسجيل جرد','counts',select('المستودع','warehouse',lookup(state.warehouses),state.user.manages_stock ? state.warehouses[0]?.id : '')+productSelect(products(false))+qty('actual','الكمية الفعلية',0),'إرسال للاعتماد');
  if (['approve-count','reject-count'].includes(action)) {
    const approve = action === 'approve-count';
    modal(approve ? 'اعتماد الجرد' : 'رفض الجرد','counts/approve',`${hidden(id)}<input type="hidden" name="decision" value="${approve ? 'approve' : 'reject'}">
      <p class="wide">${approve ? 'يُعتمد الفرق ويُحدّث رصيد المستودع.' : 'سيُغلق طلب الجرد دون تعديل الرصيد.'}</p>`,approve ? 'اعتماد' : 'رفض');
  }
  if (action === 'receive') modal('استلام جهاز للصيانة','repairs',select('المتجر','store',stores())+productSelect(products(false))+
    entry('رقم الطلب الأصلي','order','text','required dir="ltr"')+entry('تاريخ الشراء','orderDate','date',`max="${today()}"`)+
    entry('رقم بوليصة الشحن','tracking','text','required dir="ltr"')+area('وصف العطل','problem','required maxlength="700"')+
    '<small class="wide">يُستخدم تاريخ الشراء المسجّل في طلب سلة إن وُجد.</small>','استلام');
  if (action === 'replace') modal('إرسال بديل ضمان','repairs/replace',hidden(id)+productSelect()+
    '<p class="wide">تُخصم القطعة من المستودع كمصروف ضمان، وتنتقل ملكية الجهاز القديم إلى الشركة.</p>','تسجيل البديل');
  if (action === 'finish') {
    const repair = state.repairs.find(row=>row.id===id);
    const list = [['customer','إعادة للعميل بعد الإصلاح'],['stock','تسليم للمستودع كبديل'],['factory','إرسال للمصنّع في الصين']];
    modal('نتيجة الصيانة','repairs/finish',hidden(id)+select('النتيجة','outcome',list.filter(([key])=>key!=='customer'||!repair.replacement))+
      price('cost',`تكلفة الإصلاح عند الإرسال للصين (${html(repair.currency)})`),'تسجيل النتيجة');
  }
  if (action === 'reverse') modal('حذف الحركة بحركة عكسية','reverse',hidden(id)+area('سبب العكس','reason','required maxlength="500"'),'عكس الحركة');
  if (action === 'account') modal('حساب موظف جديد','accounts',entry('اسم الموظف','name','text','required')+
    entry('اسم الدخول','login','text','required dir="ltr" autocomplete="off"')+select('الصلاحية','role',Object.entries(roles))+
    select('الفرع','branch',lookup(state.branches),'sa')+entry('المدينة (اختياري)','city')+entry('الجوال (اختياري)','phone','tel','dir="ltr"')+
    entry('كلمة المرور','password','password','required dir="ltr" autocomplete="new-password"')+
    `<fieldset class="wide" data-technician-stores hidden><legend>متاجر الفني</legend><div class="checks">${state.stores.map(row=>`<label data-branch="${row.branch}"><input name="stores" type="checkbox" value="${row.id}" disabled>${html(row.name)}</label>`).join('')}</div></fieldset>`+
    technicianWarehouseField(false,true));
  if (action === 'account-edit') {
    const account = state.accounts.find(row=>row.id===id);
    modal(`حساب ${html(account.name)}`,'accounts/edit',hidden(id)+entry('الاسم','name','text',`required value="${html(account.name)}"`)+entry('المدينة (اختياري)','city','text',`value="${html(account.city)}"`)+entry('الجوال (اختياري)','phone','tel',`dir="ltr" value="${html(account.phone)}"`)+select('الحالة','active',[['true','نشط'],['false','موقوف']],String(Boolean(account.active)))+
      entry('كلمة مرور جديدة (اختياري)','password','password','autocomplete="new-password" dir="ltr"')+
      (account.role==='technician' ? technicianWarehouseField(account.manages_stock) : ''));
  }
  if (action === 'mapping') modal('ربط موقع مستودع مع أودو','odoo/map',
    select('المستودع في مِحور','warehouse',lookup(state.warehouses))+qty('location','رقم موقع المخزون في أودو'));
  if (action === 'orders') modal('استيراد طلبات سلة','orders',select('المتجر','store',stores())+
    area('الطلبات','lines','required placeholder="12054,2026-11-25,1" dir="ltr"')+
    '<small class="wide">أدخل كل طلب في سطر بالترتيب التالي: رقم الطلب، التاريخ YYYY-MM-DD، ثم 1 للتركيب أو 0 بدونه. الحد الأقصى 100 طلب.</small>','استيراد');
  if (action === 'currency') modal('عملة فرع سوريا','currency',select('عملة الحركات الجديدة','currency',[['USD','دولار أمريكي'],['SYP','ليرة سورية']],state.branches.find(row=>row.id==='sy')?.currency));
}

function showMovement(id) {
  const row = report.movements.find(move=>move.id===id);
  const fields = [
    ['المرجع',dateOnly(row.reference)],['الحركة',html(kind[row.kind])],['المنتج',html(row.product_name)],['الكمية',n(row.quantity)],
    ['من',html(row.source_name || '—')],['إلى',html(row.destination_name || '—')],['نفّذها',html(row.actor_name)],['التاريخ',eventDate(row.created_at)]
  ];
  const detailLabels = { order:'رقم الطلب',phone:'جوال العميل',shipment:'رقم الشحنة',fee:'أجر التركيب',reason:'السبب',tracking:'بوليصة الشحن',problem:'العطل',cost:'تكلفة الإصلاح',expected:'الرصيد المسجّل',actual:'الرصيد الفعلي',warrantyExpense:'مصروف ضمان' };
  for (const [key,label] of Object.entries(detailLabels)) {
    const value = row.details[key];
    if (value === null || value === undefined || value === '') continue;
    fields.push([label,['fee','cost'].includes(key) ? money(value,row.currency) : value === true ? 'نعم' : html(value)]);
  }
  const photo = row.attachment && ['admin','technician'].includes(getRole()) ? `<img class="detail-photo" src="/api/photo/${html(row.attachment)}" alt="صورة التركيب">` : '';
  modal('تفاصيل الحركة','',summaryRows(fields)+photo,undefined,getRole() === 'admin' && !row.reversed && row.kind!=='reversal' ? `<div class="action-row" style="margin-top:14px">${( ['issue','install','return'].includes(row.kind) ? button('تعديل السجل','record-edit','secondary',row.id) : '') + button('حذف الحركة','reverse','quiet danger',row.id)}</div>` : '');
}

function showRepair(id) {
  const row = state.repairs.find(repair=>repair.id===id);
  modal('تفاصيل جهاز الصيانة','',summaryRows([
    ['المنتج',html(row.product_name)],['المتجر',html(row.store_name)],['الطلب',dateOnly(row.order_no)],['تاريخ الشراء',dateOnly(row.order_date)],
    ['الشحن',dateOnly(row.tracking)],['العطل',html(row.problem)],['الحالة',html(states[row.state])],
    ['بديل الضمان',row.replacement ? 'تم الإرسال' : '—'],['تكلفة المصنع',row.cost === null ? '—' : money(row.cost,row.currency)]
  ]),undefined,row.state === 'received' ? `<div class="action-row" style="margin-top:14px">${button('تسجيل النتيجة','finish','',id)}${row.replacement ? '' : button('إرسال بديل','replace','secondary',id)}</div>` : '');
}

document.addEventListener('click', async event => {
  const clicked = event.target.closest('[data-action]');
  if (!clicked) return;
  const { action, id } = clicked.dataset;
  try {
    if(action==='excel'){
      clicked.disabled=true;
      try {
        const form=clicked.closest('form');
        if(form){const values=Object.fromEntries(new FormData(form));if(values.from&&values.to&&values.from>values.to){notify('يجب أن يسبق تاريخ البداية تاريخ النهاية.');return;}
          filters={...filters,...values,offset:0};await refresh();}
        await exportReport();
      }finally{clicked.disabled=false;}
      return;
    }
    if (action === 'close') { dialog.close(); return; }
    if (action === 'more') { more = !more; render(); return; }
    if (action === 'nav') {
      if (!has(id)) return;
      if (page !== id) filters = { from:'',to:'',technician:'',store:'',kind:'',offset:0 };
      page = id; more = false;
      await refresh(); window.scrollTo(0,0); return;
    }
    if (action === 'clear-filters') {
      filters = { from:'',to:'',technician:'',store:'',kind:'',offset:0 };
      await refresh(); return;
    }
    if (action === 'paginate') {
      filters.offset += id === 'next' ? 100 : -100;
      await refresh(); window.scrollTo(0,0); return;
    }
    if (action === 'demo') {
      await api('login',preview.accounts[id]);
      page = 'home'; await refresh(); return;
    }
    if (action === 'logout') {
      await api('logout',{}); page = 'home'; more = false; await refresh(); return;
    }
    if (action === 'movement') { showMovement(id); return; }
    if (action === 'repair-view') { showRepair(id); return; }
    if (action === 'catalog' || action === 'odoo-retry') {
      clicked.disabled = true;
      try {
        const result = await api(action === 'catalog' ? 'odoo/catalog' : 'odoo/retry',{});
        if (result.error || result.configured === false) throw Error(result.error || 'odoo_not_configured');
        notify(action === 'catalog' ? `تمت مزامنة ${result.products} منتج و${result.warehouses} مستودع. تحتاج ${result.unmapped} مستودعات إلى تحديد الفرع.` : result.running ? 'المزامنة جارية.' : `تم إرسال ${result.sent} حركة.`);
      } finally { await refresh(); clicked.disabled = false; }
      return;
    }
    formFor(action,id);
  } catch (error) { notify(errorText(error)); }
});

document.addEventListener('submit', async event => {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  const path = form.dataset.form;
  const data = new FormData(form);
  const values = Object.fromEntries(data);
  const message = form.querySelector('.form-message');
  const submit = form.querySelector('button:not([type])');
  if (submit) submit.disabled = true;
  if (message) message.textContent = '';
  try {
    if (path === 'account/password') {
      if (values.password !== values.confirm) { message.textContent = 'تأكيد كلمة السر غير مطابق.'; return; }
      await api(path,{current:values.current,password:values.password});
      form.reset();
      notify('تم تغيير كلمة السر.');
      return;
    }
    if (path === 'filters') {
      if(values.from && values.to && values.from>values.to){notify('يجب أن يسبق تاريخ البداية تاريخ النهاية.');return;}
      filters = { ...filters, ...values, offset:0 };
      await refresh(); return;
    }
    if (path === 'repair-filter') { filters.repair = values.state; render(); return; }
    if(path==='products/save'){const photo=data.get('imageFile'); delete values.imageFile; if(photo?.size) values.image=await encodeImage(photo);}
    if (path === 'accounts') values.stores = data.getAll('stores');
    if (path === 'accounts/edit') values.active = values.active === 'true';
    if (['accounts','accounts/edit'].includes(path) && form.elements.managesStock) {
      values.managesStock = data.has('managesStock');
    }
    if (path === 'records/edit' && values.fee !== undefined) values.fee=Math.round(Number(values.fee)*100);
    if (path === 'install') {
      data.set('fee',Math.round(Number(values.fee)*100));
      const photo = data.get('photo');
      if (photo?.size > 350_000) {
        const jpeg = await encodeImage(photo, 1280);
        const bytes = Uint8Array.from(atob(jpeg), character => character.charCodeAt(0));
        data.set('photo', new Blob([bytes], { type: 'image/jpeg' }), 'installation.jpg');
      }
    }
    if (path === 'repairs/finish') values.cost = Math.round(Number(values.cost)*100);
    if (path === 'orders') {
      values.rows = values.lines.trim().split(/\r?\n/).filter(line=>line.trim()).map(line => {
        const [order,date,required,...remaining] = line.split(/[,،;\t]/).map(item=>item.trim());
        if (!order || !date || !['0','1'].includes(required) || remaining.length) throw Error('invalid_input');
        return { order,date,required:required==='1' };
      });
      delete values.lines;
    }
    await api(path,path === 'install' ? data : values);
    if (path === 'setup') {
      await api('login',{ login:values.login,password:values.password });
    }
    if (dialog.open) dialog.close();
    await refresh();
    if (!['login','setup'].includes(path)) notify('تم حفظ العملية.');
  } catch (error) {
    if (message && message.isConnected) message.textContent = errorText(error);
    else notify(errorText(error));
  } finally { if (submit) submit.disabled = false; }
});

document.addEventListener('change', async event => {
  if(event.target.name==='product'){
    const box=dialog.querySelector('[data-product-preview]');
    if(box){box.innerHTML=thumbnail(state.products.find(p=>String(p.id)===event.target.value));box.hidden=!box.innerHTML;}
  }
  if(event.target.name==='imageFile'){
    const box=dialog.querySelector('[data-image-preview]'),file=event.target.files[0];
    if(file && box) try{box.innerHTML='<img class="product-thumb" alt="معاينة الصورة" src="data:image/jpeg;base64,'+await encodeImage(file)+'">';} catch{box.textContent='تعذّرت قراءة الصورة. اختر صورة أخرى.';}
  }
  const form = event.target.closest('[data-form="accounts"]');
  if (!form || !['branch','role'].includes(event.target.name)) return;
  const stores = form.querySelector('[data-technician-stores]');
  stores.hidden = form.elements.role.value !== 'technician';
  const warehouse = form.querySelector('[data-technician-warehouse]');
  warehouse.hidden = warehouse.disabled = stores.hidden;
  for (const checkbox of stores.querySelectorAll('[data-branch] input')) {
    checkbox.disabled = stores.hidden || checkbox.closest('[data-branch]').dataset.branch !== form.elements.branch.value;
    if (checkbox.disabled) checkbox.checked = false;
  }
});

try {
  await refresh();
} catch (error) {
  app.innerHTML = `<main class="loading"><h1>مِحور</h1><p>${errorText(error)}</p><button class="button" onclick="location.reload()">إعادة المحاولة</button></main>`;
}
