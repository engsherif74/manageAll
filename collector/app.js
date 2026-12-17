/* ============================================================
   collector/app.js — V4
   المنطق الكامل (معتمد على auth.js)
============================================================ */

import {
  db, initDb, buildBldKey, normalizeName, recordPayment, getUnreadSubscribers,
  searchByFullCode, searchByName, getCurrentPeriod, getBuildingWithMovements,
  getDigitConfig, getLineOfRoute, setLineOfRoute, inferLineOfRoute,
  getGovMap, getRegionMap, formatSubscriberRef, billPendingReadings,
  numberToArabicWords, listDistinct, FIELD_ORDER, FIELD_LABELS
} from '../shared/db.js';
import { importFromServer } from './importer.js';
import { requireAuth, getSession, getSessionProfile, logout } from './auth.js';

/* ===================== 1) حارس الصفحة ===================== */
await requireAuth();
const session = getSession();

/* ===================== 2) State ===================== */
const state = {
  sector: '', blk: '', bld: '', apt: '',
  subscribers: null,
  allSubscribers: [],
  byKey: new Map(), buildings: {}, readKeys: new Set(),
  searchMode: 'code', searchGov: '', searchRegion: '', searchQuery: '',
  searchCode: Array(8).fill(''), searchBld: null, searchHighlight: '',
  ledgerTab: 'pay',
  lineOfRoute: null, govMap: {}, regionMap: {}, digitCfg: {},
  routes: [], buttons: [],
  showAll: false 
  
};
let currentTab = 'home';

const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function toast(msg, ms = 2200) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtMoney = (n) => `${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} ج`;
const fmtDate = (d) => new Date(d).toLocaleString('ar-EG');
function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
const digitsOnly = (v) => String(v ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '');
const bldDigits = () => FIELD_ORDER.slice(0, 6).reduce((n, f) => n + (state.digitCfg[f] || 2), 0);
const govName = (c) => state.govMap[c] ? `${state.govMap[c]}` : c;
const regionName = (c) => state.regionMap[c] ? `${state.regionMap[c]}` : c;
const refOf = (sub, opts) => formatSubscriberRef(sub, state.lineOfRoute, opts);

function makeDialog(html, style = '') {
  const d = document.createElement('dialog');
  if (style) d.style.cssText = style;
  d.innerHTML = html;
  document.body.appendChild(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return d;
}

function refreshAll() { state.subscribers = null; switchTab(currentTab, true); }

/* ===================== 3) الثيمات ===================== */
function applyTheme(theme) {
  document.body.setAttribute('data-theme', theme);
  try { localStorage.setItem('app-theme', theme); } catch (e) {}
  $$('[data-theme-pick]').forEach(b => b.classList.toggle('active', b.dataset.themePick === theme));
  const colors = { light: '#ffffff', dark: '#0a1722', desert: '#f5e6d0', highcontrast: '#000000', green: '#e6f4ea', orange: '#fff3e6' };
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && colors[theme]) meta.setAttribute('content', colors[theme]);
}
function initTheme() {
  let t = 'light';
  try { t = localStorage.getItem('app-theme') || 'light'; } catch (e) {}
  applyTheme(t);
}

/* ===================== 4) القائمة ===================== */
function closeMenu() {
  const menu = $('menu'); if (menu) menu.hidden = true;
  const themeWrap = $('themeWrap'); if (themeWrap) themeWrap.classList.remove('open');
}

async function bindMenu() {
  const menuBtn = $('menuBtn');
  if (menuBtn) {
    menuBtn.onclick = (e) => {
      e.stopPropagation();
      const menu = $('menu');
      const h = menu.hidden;
      closeMenu();
      menu.hidden = !h;
    };
  }
  document.addEventListener('click', (e) => {
    const menu = $('menu');
    if (menu && !menu.contains(e.target)) closeMenu();
  });

  const themeToggle = $('themeToggle');
  if (themeToggle) {
    themeToggle.onclick = (e) => { e.stopPropagation(); $('themeWrap').classList.toggle('open'); };
  }
  $$('[data-theme-pick]').forEach(b => b.onclick = (e) => { e.stopPropagation(); applyTheme(b.dataset.themePick); });
  $$('[data-nav]').forEach(b => b.onclick = () => { closeMenu(); switchTab(b.dataset.nav); });

  const homeBtn = $('homeBtn');
  if (homeBtn) homeBtn.onclick = () => switchTab('home');
  $$('.tabs button').forEach(b => b.onclick = () => switchTab(b.dataset.tab));

  const exitBtn = $('exitBtn');
  if (exitBtn) exitBtn.onclick = async () => {
    if (!confirm('تسجيل الخروج ومسح البيانات من الجهاز؟')) return;
    await logout();
    location.replace('../login.html');
  };

  const net = () => {
    const netStatus = $('netStatus');
    if (netStatus) netStatus.textContent = navigator.onLine ? 'متصل' : 'غير متصل';
  };
  window.addEventListener('online', net);
  window.addEventListener('offline', net);
  net();

  // أزرار إضافية من settings.buttons
  const profile = await getSessionProfile();
  if (menu && profile?.buttons?.length) {
    const extras = profile.buttons
      .sort((a, b) => (a.order || 0) - (b.order || 0))
      .map(b => {
        const url = /^https?:\/\//.test(b.file) ? b.file : `pages/${b.file}`;
        return `<button type="button" data-ext="${escapeHtml(url)}">🔗 ${escapeHtml(b.name)}</button>`;
      }).join('');
    menu.insertAdjacentHTML('beforeend', extras);
    $$('[data-ext]', menu).forEach(btn => {
      btn.onclick = () => { closeMenu(); location.href = btn.dataset.ext; };
    });
  }
}

/* ===================== 5) switchTab ===================== */
function removeSelectionBar() { const b = $('selectionBar'); if (b) b.remove(); }

function switchTab(tab, keepScroll = false) {
  currentTab = tab;
  if (tab !== 'home') removeSelectionBar();
  $$('.view').forEach(v => v.classList.remove('active'));
  const v = $(`view-${tab}`);
  if (v) v.classList.add('active');
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  if (!keepScroll) window.scrollTo(0, 0);
  const map = { home: renderHome, search: renderSearch, readings: renderReadings,
    ledger: renderLedger, details: renderDetails, settings: renderSettings };
  (map[tab] || renderHome)();
}

/* ===================== 6) renderHome ===================== */
async function ensureLineOfRoute() {
  if (state.lineOfRoute) return state.lineOfRoute;
  const profile = await getSessionProfile();
  if (profile?.routes?.length) {
    // نستخدم أول خط سير كـ lineOfRoute
    const r = profile.routes[0];
    state.routes = profile.routes;
    state.lineOfRoute = { gov: '20', region: '06', route: '02', sub: '00' };
    return state.lineOfRoute;
  }
  let lor = await getLineOfRoute();
  if (!lor) {
    lor = await inferLineOfRoute();
    if (lor) await setLineOfRoute(lor);
  }
  if (lor) { lor = { ...lor }; delete lor.route; }
  state.lineOfRoute = lor;
  return lor;
}

async function loadRouteData() {
  const allSubs = await db.subscribers.toArray();
  state.allSubscribers = allSubs;

  const govs = uniqSorted(allSubs.map(s => s.gov));
  if (!state.searchGov || !govs.includes(state.searchGov)) {
    state.searchGov = govs[0] || '';
  }
  const regs = uniqSorted(allSubs.filter(s => s.gov === state.searchGov).map(s => s.region));
  if (!state.searchRegion || !regs.includes(state.searchRegion)) {
    state.searchRegion = regs[0] || '';
  }

  const subs = allSubs.filter(s => s.gov === state.searchGov && s.region === state.searchRegion);
  state.subscribers = subs;
  state.byKey = new Map(subs.map(s => [s.key, s]));

  state.buildings = {};
  subs.forEach(s => {
    
    const b = state.buildings[s.bldKey] || (state.buildings[s.bldKey] = {
      bldKey: s.bldKey, sector: s.sector, blk: s.blk, bld: s.bld, apts: []
    });
    b.apts.push(s);
  });

  const reads = await db.movements.where('period').equals(getCurrentPeriod())
    .filter(m => m.type === 'read').toArray();
  state.readKeys = new Set(reads.map(r => r.key));

  const who = $('who');
  if (who) who.textContent = `${session.name} · ${govName(state.searchGov)} · ${regionName(state.searchRegion)}`;
}

const uniqSorted = (arr) => [...new Set(arr)].sort();
const optHtml = (vals, sel, label, withAll) =>
  (withAll ? `<option value="">${withAll}</option>` : '') +
  vals.map(v => `<option value="${v}" ${v === sel ? 'selected' : ''}>${label} ${v}</option>`).join('');

async function renderHome() {
  const view = $('view-home');
  if (!view) return;
  removeSelectionBar();
  if (!state.digitCfg.gov) state.digitCfg = await getDigitConfig();
  state.govMap = await getGovMap();
  state.regionMap = await getRegionMap();

  if (state.subscribers === null) await loadRouteData();

  if ((await db.subscribers.count()) === 0) {
    view.innerHTML = `<div class="card empty">
      <h2>لا توجد بيانات</h2>
      <p>يرجى تحميل ملف العملاء</p>
      <button id="btnFetch" class="btn btn-primary" style="margin-top:12px">📥 تحميل بيانات العملاء</button>
    </div>`;
    const btn = $('btnFetch');
    if (btn) {
      btn.onclick = async () => {
        try {
          await importFromServer((msg) => toast(msg));
          state.subscribers = null;
          renderHome();
        } catch (e) { toast('تعذر التحميل: ' + e.message); }
      };
    }
    return;
  }

  const allSubs = state.allSubscribers || [];
  const govs = uniqSorted(allSubs.map(s => s.gov));
  const regs = uniqSorted(allSubs.filter(s => s.gov === state.searchGov).map(s => s.region));
  const subsInRegion = state.subscribers || [];
  const subsSubs = uniqSorted(subsInRegion.map(s => s.sub || '00'));
  const hasMultipleSubs = subsSubs.length > 1 || (subsSubs.length === 1 && subsSubs[0] !== '00');
  

  let html = `<div class="card const-card" id="routeLabel" style="display:grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap:8px;">
    <div class="chip"><small>محافظة</small>
      <select id="selGov" style="border:none;background:transparent;font-weight:bold;width:100%">${optHtml(govs, state.searchGov, '', '')}</select></div>
    <div class="chip"><small>منطقة</small>
      <select id="selRegion" style="border:none;background:transparent;font-weight:bold;width:100%">${optHtml(regs, state.searchRegion, '', '')}</select></div>
    ${hasMultipleSubs ? `
    <div class="chip"><small>فرعي</small>
      <input id="inpSub" value="${escapeHtml(state.currentSub || subsSubs[0])}" style="border:none;background:transparent;font-weight:bold;width:100%;text-align:center"></div>` : `
    <div class="chip"><small>فرعي</small><b>00</b></div>`}
  </div>`;


  // ⬇️ زر إظهار الكل / رجوع
  html += `<div class="card" style="text-align:center;margin-bottom:10px">
    <button id="btnToggleAll" class="btn ${state.showAll ? 'btn-warning' : 'btn-primary'}" style="width:100%">
      ${state.showAll ? '⏪ رجوع (غير المسددين فقط)' : '👁️ إظهار الكل (مسدَّد + غير مسدد)'}
    </button>
  </div>`;

  // ⬇️ فلترة البنايات حسب showAll
  const blds = Object.values(state.buildings).map(b => ({
    ...b,
    apts: state.showAll ? b.apts : b.apts.filter(a => Number(a.dueAmount) > 0)
  })).filter(b => b.apts.length > 0);
  const totalRouteDue = blds.reduce((s, b) => s + b.apts.reduce((x, a) => x + (Number(a.dueAmount) || 0), 0), 0);



  if (!blds.length) {
    view.innerHTML = html + `<div class="card empty">✅ لا توجد مديونيات في المنطقة المختارة</div>`;
    bindHeaderEvents();
    const btnAll = $('btnToggleAll');
    if (btnAll) btnAll.onclick = () => { state.showAll = !state.showAll; renderHome(); };
    return;
  }
  
  
  

  const secs = uniqSorted(blds.map(b => b.sector));
  if (!secs.includes(state.sector)) { state.sector = secs[0]; state.blk = ''; state.bld = ''; state.apt = ''; }
  const blks = uniqSorted(blds.filter(b => b.sector === state.sector).map(b => b.blk));
  if (!blks.includes(state.blk)) { state.blk = blks[0]; state.bld = ''; state.apt = ''; }
  const bldList = blds.filter(b => b.sector === state.sector && b.blk === state.blk).sort((a, b) => a.bld.localeCompare(b.bld));
  if (state.bld && !bldList.some(b => b.bld === state.bld)) { state.bld = ''; state.apt = ''; }
  const curBld = bldList.find(b => b.bld === state.bld) || null;
  const aptVals = curBld ? uniqSorted(curBld.apts.map(a => a.apt)) : [];
  if (state.apt && !aptVals.includes(state.apt)) state.apt = '';

  html += `<div class="card"><div class="sel-grid">
    <div><label>القطاع</label><select id="selSector">${optHtml(secs, state.sector, 'قطاع')}</select></div>
    <div><label>البلوك</label><select id="selBlk">${optHtml(blks, state.blk, 'بلوك')}</select></div>
    <div><label>العمارة</label><select id="selBld">${optHtml(bldList.map(b => b.bld), state.bld, 'عمارة', '-- كل العمارات --')}</select></div>
    <div><label>الشقة</label><select id="selApt" ${curBld ? '' : 'disabled'}>${optHtml(aptVals, state.apt, 'شقة', '-- كل الشقق --')}</select></div>
  </div></div>`;

  


  if (state.showAll) {
    // ⬇️ وضع "إظهار الكل": كل العمارات مفتوحة (شققها تحتها)
    html += `<div class="card" style="text-align:center;font-weight:800">إجمالي خط السير: <span style="color:var(--danger)">${fmtMoney(totalRouteDue)}</span></div>`;
    html += bldList.map(b => {
      const due = b.apts.reduce((s, a) => s + (Number(a.dueAmount) || 0), 0);
      const apts = b.apts.sort((a, c) => (a.apt + a.sub).localeCompare(c.apt + c.sub));
      return `<div class="card" style="margin-bottom:12px">
        <div class="row-title">
          <h3>عمارة ${b.bld} <span style="color:var(--danger);font-size:13px">(${fmtMoney(due)})</span></h3>
          <span class="apt-sub">${apts.length} شقة</span>
        </div>
        ${apts.map(a => aptRowHome(a)).join('')}
      </div>`;
    }).join('');
  } else if (curBld) {
    // ⬇️ الوضع العادي: عمارة واحدة مفتوحة
    const apts = curBld.apts.filter(a => !state.apt || a.apt === state.apt)
      .sort((a, b) => (a.apt + a.sub).localeCompare(b.apt + b.sub));
    const totalDue = curBld.apts.reduce((s, a) => s + (Number(a.dueAmount) || 0), 0);
    html += `<div class="card">
      <div class="row-title">
        <div style="display:flex;align-items:center;gap:8px">
          <button id="btnBack" class="mini ghost">⏪ رجوع</button>
          <h3>عمارة ${curBld.bld} <span style="color:var(--danger);font-size:13px">(${fmtMoney(totalDue)})</span></h3>
        </div>
        <button id="btnSelectAll" class="mini read">تحديد الكل</button>
      </div>
      ${apts.map(a => aptRowHome(a)).join('')}
    </div>`;
  } else {
    // ⬇️ الوضع العادي: قائمة عمارات
    html += `<div class="card" style="text-align:center;font-weight:800">إجمالي خط السير: <span style="color:var(--danger)">${fmtMoney(totalRouteDue)}</span></div>`;
    html += bldList.map((b, i) => {
      const due = b.apts.reduce((s, a) => s + (Number(a.dueAmount) || 0), 0);
      return `<div class="bld-card" data-bld="${b.bld}" style="background:color-mix(in srgb, var(--primary) ${[0, 3, 6, 9][i % 4]}%, var(--card))">
        <div><b>عمارة ${b.bld}</b><div class="apt-sub">${b.apts.length} عميل</div></div>
        <div class="due">${fmtMoney(due)}</div></div>`;
    }).join('');
  }







  view.innerHTML = html;
  bindHeaderEvents();
  bindHomeEvents(curBld);
}

function bindHeaderEvents() {
  const selGov = $('selGov');
  if (selGov) selGov.onchange = (e) => {
    state.searchGov = e.target.value; state.searchRegion = '';
    state.subscribers = null; renderHome();
  };
  const selRegion = $('selRegion');
  if (selRegion) selRegion.onchange = (e) => {
    state.searchRegion = e.target.value; state.subscribers = null; renderHome();
  };
  const inpSub = $('inpSub');
  if (inpSub) inpSub.oninput = (e) => { state.currentSub = e.target.value; };
}


function aptRowHome(a) {
  const due = Number(a.dueAmount) || 0;
  const isPaid = due <= 0;
  const hasRead = state.readKeys.has(a.key);

  // ⬇️ المسدَّد في وضع "إظهار الكل": الاسم + الموقع + badge فقط
  if (isPaid && state.showAll) {
    return `<div class="card apt-card paid" style="margin-bottom:8px">
      <div class="apt-main">
        <div style="min-width:0">
          <div class="apt-name">${escapeHtml(a.name)} <span class="paid-badge">مسدَّد</span></div>
          <div class="apt-sub">${escapeHtml(refOf(a, { withSector: true }))}</div>
        </div>
      </div>
    </div>`;
  }

  // غير مسدد (عادي)
  return `<div class="card apt-card" style="margin-bottom:8px">
    <div class="apt-main">
      <input type="checkbox" class="chk-apt" data-key="${a.key}">
      <div style="min-width:0">
        <div class="apt-name">${escapeHtml(a.name)} ${hasRead ? '✅' : ''}</div>
        <div class="apt-sub">${escapeHtml(refOf(a, { withSector: true }))} · ${a.count || 0} فاتورة</div>
        <div class="apt-due">مستحق: ${fmtMoney(due)}</div>
      </div>
    </div>
    <div class="apt-actions">
      <button class="btn-notify" data-act="notify" data-key="${a.key}" title="إخطار">🔔</button>
      <button class="mini pay" data-act="pay" data-key="${a.key}">تحصيل</button>
      <button class="mini ${hasRead ? 'done' : 'read'}" data-act="read" data-key="${a.key}">${hasRead ? 'تعديل' : 'قراءة'}</button>
    </div>
  </div>`;
}






  
  
  function bindHomeEvents(curBld) {
  const btnAll = $('btnToggleAll');
  if (btnAll) btnAll.onclick = () => { state.showAll = !state.showAll; renderHome(); };

  const sel = (id, fn) => { const e = $(id); if (e) e.onchange = (ev) => { fn(ev.target.value); renderHome(); }; };
  
  
  sel('selSector', v => { state.sector = v; state.blk = ''; state.bld = ''; state.apt = ''; });
  sel('selBlk', v => { state.blk = v; state.bld = ''; state.apt = ''; });
  sel('selBld', v => { state.bld = v; state.apt = ''; });
  sel('selApt', v => { state.apt = v; });
  $$('.bld-card').forEach(c => c.onclick = () => { state.bld = c.dataset.bld; state.apt = ''; renderHome(); });
  if (!curBld) return;

  const btnBack = $('btnBack');
  if (btnBack) btnBack.onclick = () => { state.bld = ''; state.apt = ''; renderHome(); };
  const btnSelectAll = $('btnSelectAll');
  if (btnSelectAll) {
    btnSelectAll.onclick = () => {
      const chks = $$('.chk-apt');
      const all = chks.every(c => c.checked);
      chks.forEach(c => c.checked = !all);
      updateSelectionBar();
    };
  }
  $$('.chk-apt').forEach(c => c.onchange = updateSelectionBar);

  $$('[data-act]').forEach(b => b.onclick = () => {
    const sub = state.byKey.get(b.dataset.key);
    if (!sub) return;
    if (b.dataset.act === 'notify') openNotifyModal(sub);
    else if (b.dataset.act === 'pay') openPaymentModal(sub, 'route');
    else openReadingDialog(sub);
  });
}

function updateSelectionBar() {
  const selected = $$('.chk-apt:checked').map(c => state.byKey.get(c.dataset.key)).filter(Boolean);
  let bar = $('selectionBar');
  if (!selected.length) { if (bar) bar.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'selectionBar'; bar.className = 'selection-bar'; document.body.appendChild(bar); }
  const total = selected.reduce((s, a) => s + (Number(a.dueAmount) || 0), 0);
  bar.innerHTML = `<div style="font-weight:800">المحدد: ${selected.length} شقة · الإجمالي: ${fmtMoney(total)}</div>
    <button id="btnPayBulk" class="btn btn-success">سداد المحدد</button>`;
  const btnPayBulk = $('btnPayBulk');
  if (btnPayBulk) {
    btnPayBulk.onclick = async () => {
      if (!confirm(`تأكيد سداد ${selected.length} عميل بإجمالي ${fmtMoney(total)}؟`)) return;
      const moves = [];
      for (const a of selected) {
        try { moves.push(await recordPayment({ key: a.key, name: a.name, amount: a.dueAmount, count: a.count, source: 'route' })); }
        catch (e) { toast('تعذر سداد ' + a.name + ': ' + e.message); }
      }
      bar.remove();
      state.subscribers = null;
      if (moves.length && typeof showReceipt === 'function') await showReceipt(moves);
      renderHome();
    };
  }
}

/* ===================== 7) renderSearch ===================== */
async function renderSearch() {
  const view = $('view-search');
  if (!view) return;
  if (!state.digitCfg.gov) state.digitCfg = await getDigitConfig();
  state.govMap = await getGovMap();
  state.regionMap = await getRegionMap();
  const m = state.searchMode;

  let inputs = '';
  if (m === 'code') {
    inputs = `<div class="code-grid" id="codeGrid">${FIELD_ORDER.map((f, i) => `
      <div><input id="cf-${i}" data-i="${i}" inputmode="numeric" maxlength="${state.digitCfg[f] || 2}" autocomplete="off" value="${escapeHtml(state.searchCode[i])}" placeholder="${'0'.repeat(state.digitCfg[f] || 2)}">
      <small>${FIELD_LABELS[f]}</small></div>`).join('')}</div>
      <div class="apt-sub" style="text-align:center">أدخل كود العمارة (أول ${bldDigits()} رقم) على الأقل — تظهر العمارة كاملة</div>`;
  } else {
    const govs = await listDistinct('gov');
    let regs = [];
    const g = resolveLocal(state.searchGov, state.govMap, 'gov');
    if (g) regs = await listDistinct('region', s => s.gov === g);
    inputs = `<div class="sel-grid" style="margin-bottom:8px">
      <div><label>المحافظة (إلزامي)</label><input id="sGov" list="dlGov" value="${escapeHtml(state.searchGov)}" placeholder="اسم أو رقم"></div>
      <div><label>المنطقة (إلزامي)</label><input id="sRegion" list="dlRegion" value="${escapeHtml(state.searchRegion)}" placeholder="اسم أو رقم"></div></div>
      <datalist id="dlGov">${govs.map(c => `<option value="${c}">${escapeHtml(state.govMap[c] || '')}</option>`).join('')}</datalist>
      <datalist id="dlRegion">${regs.map(c => `<option value="${c}">${escapeHtml(state.regionMap[c] || '')}</option>`).join('')}</datalist>
      <input id="sName" placeholder="اسم العميل..." value="${escapeHtml(state.searchQuery)}">`;
  }

  view.innerHTML = `<div class="card search-filters">
      <div class="search-mode">
        <button data-mode="code" class="${m === 'code' ? 'on' : ''}">🔢 بالكود</button>
        <button data-mode="name" class="${m === 'name' ? 'on' : ''}">👤 بالاسم</button>
      </div>${inputs}
    </div><div id="searchResult"></div>`;

  $$('[data-mode]', view).forEach(b => b.onclick = () => {
    state.searchMode = b.dataset.mode; state.searchBld = null; renderSearch();
  });
  if (m === 'code') bindCodeInputs(); else bindNameInputs();
  runSearch();
}

function resolveLocal(input, map, field) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (/^[0-9٠-٩]+$/.test(raw)) return digitsOnly(raw).padStart(state.digitCfg[field] || 2, '0');
  const n = normalizeName(raw);
  const hit = Object.entries(map).find(([, v]) => normalizeName(v) === n)
    || Object.entries(map).find(([, v]) => normalizeName(v).includes(n));
  return hit ? hit[0] : '';
}

function bindCodeInputs() {
  const inputs = FIELD_ORDER.map((_, i) => $(`cf-${i}`));
  const run = debounce(() => { state.searchBld = null; runSearch(); }, 250);
  inputs.forEach((inp, i) => {
    if (!inp) return;
    const w = state.digitCfg[FIELD_ORDER[i]] || 2;
    inp.oninput = () => {
      let v = digitsOnly(inp.value);
      if (v.length > w) {
        let rest = v; let k = i;
        while (rest && k < inputs.length) {
          const wk = state.digitCfg[FIELD_ORDER[k]] || 2;
          if (inputs[k]) inputs[k].value = rest.slice(0, wk);
          state.searchCode[k] = inputs[k] ? inputs[k].value : '';
          rest = rest.slice(wk); k++;
        }
        if (inputs[Math.min(k, inputs.length - 1)]) inputs[Math.min(k, inputs.length - 1)].focus();
      } else {
        inp.value = v; state.searchCode[i] = v;
        if (v.length === w && i < inputs.length - 1 && inputs[i + 1]) inputs[i + 1].focus();
      }
      run();
    };
    inp.onkeydown = (e) => { if (e.key === 'Backspace' && !inp.value && i > 0 && inputs[i - 1]) inputs[i - 1].focus(); };
    inp.onfocus = () => inp.select();
  });
}

function bindNameInputs() {
  const run = debounce(() => { state.searchBld = null; runSearch(); }, 300);
  const sGov = $('sGov');
  if (sGov) {
    sGov.oninput = (e) => { state.searchGov = e.target.value; run(); };
    sGov.onchange = () => renderSearch();
  }
  const sRegion = $('sRegion');
  if (sRegion) sRegion.oninput = (e) => { state.searchRegion = e.target.value; run(); };
  const sName = $('sName');
  if (sName) sName.oninput = (e) => { state.searchQuery = e.target.value; run(); };
}

async function runSearch() {
  const box = $('searchResult');
  if (!box) return;
  try {
    if (state.searchBld) return showBuildingResult(state.searchBld, state.searchHighlight);

    if (state.searchMode === 'code') {
      const code = state.searchCode.join('');
      if (code.length < bldDigits()) { box.innerHTML = ''; return; }
      const found = await searchByFullCode(code);
      if (!found.length) { box.innerHTML = `<div class="card empty">لا توجد نتائج لهذا الكود</div>`; return; }
      const full = FIELD_ORDER.reduce((n, f) => n + (state.digitCfg[f] || 2), 0);
      state.searchHighlight = code.length >= full && found.length === 1 ? found[0].key : '';
      return showBuildingResult(found[0].bldKey, state.searchHighlight);
    }

    if (!state.searchGov.trim() || !state.searchRegion.trim()) {
      box.innerHTML = `<div class="card empty">اختر المحافظة والمنطقة أولاً (إلزامي للبحث بالاسم)</div>`; return;
    }
    if (!state.searchQuery.trim()) { box.innerHTML = ''; return; }
    const res = await searchByName(state.searchQuery, state.searchGov, state.searchRegion);
    if (!res.length) { box.innerHTML = `<div class="card empty">لا توجد نتائج</div>`; return; }
    box.innerHTML = res.map(s => `<div class="card ${Number(s.dueAmount) > 0 ? '' : 'paid'}" style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <div><div class="apt-name">${escapeHtml(s.name)} ${Number(s.dueAmount) > 0 ? '' : '<span class="paid-badge">مسدَّد</span>'}</div>
        <div class="apt-sub">${escapeHtml(refOf(s, { withSector: true }))}</div>
        <div class="apt-due">${fmtMoney(s.dueAmount)}</div></div>
        <button class="mini read" data-bld="${s.bldKey}" data-key="${s.key}">عرض العمارة</button></div>`).join('');
    $$('[data-bld]', box).forEach(b => b.onclick = () => {
      state.searchBld = b.dataset.bld; state.searchHighlight = b.dataset.key; runSearch();
    });
  } catch (e) { console.error(e); box.innerHTML = `<div class="card empty">خطأ: ${escapeHtml(e.message)}</div>`; }
}

async function showBuildingResult(bldKey, highlightKey) {
  const box = $('searchResult');
  if (!box) return;
  const apts = await getBuildingWithMovements(bldKey);
  if (!apts.length) { box.innerHTML = `<div class="card empty">العمارة غير موجودة</div>`; return; }
  const f = apts[0];
  const totalDue = apts.reduce((s, a) => s + (Number(a.dueAmount) || 0), 0);
  const reads = new Set((await db.movements.where('period').equals(getCurrentPeriod())
    .filter(m => m.type === 'read').toArray()).map(r => r.key));
  const back = state.searchMode === 'name' ? `<button id="btnBackRes" class="mini ghost">⏪ النتائج</button>` : '';
  box.innerHTML = `<div class="row-title">${back}<h3>${escapeHtml(bldLabel(f))} <span style="color:var(--danger);font-size:13px">(${fmtMoney(totalDue)})</span></h3></div>` +
    apts.map(a => {
      const paid = Number(a.dueAmount) <= 0;
      const hasRead = reads.has(a.key);
      return `<div class="card apt-card ${paid ? 'paid' : ''} ${a.key === highlightKey ? 'hl' : ''}">
        <div class="apt-main"><div style="min-width:0">
          <div class="apt-name">${escapeHtml(a.name)} ${paid ? '<span class="paid-badge">مسدَّد</span>' : ''}</div>
          <div class="apt-sub">شقة ${a.apt}${a.sub !== '00' ? ' · فرعي ' + a.sub : ''} · ${a.count || 0} فاتورة</div>
          <div class="apt-due">${paid ? 'لا مديونية' : 'مستحق: ' + fmtMoney(a.dueAmount)}</div>
        </div></div>
        <div class="apt-actions">
          ${paid ? '' : `<button class="mini pay" data-act="pay" data-key="${a.key}">سداد</button>`}
          <button class="mini ${hasRead ? 'done' : 'read'}" data-act="read" data-key="${a.key}">${hasRead ? 'تعديل القراءة' : 'قراءة'}</button>
        </div></div>`;
    }).join('');
  const byKey = new Map(apts.map(a => [a.key, a]));
  const back2 = $('btnBackRes'); if (back2) back2.onclick = () => { state.searchBld = null; runSearch(); };
  $$('[data-act]', box).forEach(b => b.onclick = () => {
    const sub = byKey.get(b.dataset.key);
    if (b.dataset.act === 'pay') openPaymentModal(sub, 'search');
    else openReadingDialog(sub);
  });
}

function bldLabel(s) {
  const lor = state.lineOfRoute || {};
  const p = [];
  if (s.gov !== lor.gov) p.push(`${FIELD_LABELS.gov} ${s.gov}`);
  if (s.region !== lor.region) p.push(`${FIELD_LABELS.region} ${s.region}`);
  p.push(`${FIELD_LABELS.sector} ${s.sector}`, `${FIELD_LABELS.blk} ${s.blk}`, `${FIELD_LABELS.bld} ${s.bld}`);
  return p.join(' · ');
}

/* ===================== 8) renderReadings ===================== */
async function renderReadings() {
  const view = $('view-readings');
  if (!view) return;
  removeSelectionBar();
  await ensureLineOfRoute();
  if (!state.digitCfg.gov) state.digitCfg = await getDigitConfig();
  state.govMap = await getGovMap(); state.regionMap = await getRegionMap();

  const list = await getUnreadSubscribers(getCurrentPeriod(), state.lineOfRoute);
  if (!list.length) {
    view.innerHTML = `<div class="card empty">✅ تم تسجيل قراءات كل العملاء لهذا الشهر</div>`;
    return;
  }

  const buildings = {};
  list.forEach(s => {
    const b = buildings[s.bldKey] || (buildings[s.bldKey] = { bldKey: s.bldKey, sector: s.sector, blk: s.blk, bld: s.bld, apts: [] });
    b.apts.push(s);
  });
  const bldList = Object.values(buildings);
  const secs = uniqSorted(bldList.map(b => b.sector));
  if (!secs.includes(state.sector)) { state.sector = secs[0]; state.blk = ''; state.bld = ''; }
  const blks = uniqSorted(bldList.filter(b => b.sector === state.sector).map(b => b.blk));
  if (!blks.includes(state.blk)) { state.blk = blks[0]; state.bld = ''; }
  const currentBlds = bldList.filter(b => b.sector === state.sector && b.blk === state.blk)
    .sort((a, b) => a.bld.localeCompare(b.bld));
  if (state.bld && !currentBlds.some(b => b.bld === state.bld)) state.bld = '';
  const curBld = currentBlds.find(b => b.bld === state.bld) || null;

  let html = `<div class="card summary" style="font-size:15px">إجمالي بانتظار القراءة: ${list.length} عميل</div>`;
  html += `<div class="card"><div class="sel-grid">
    <div><label>القطاع</label><select id="rSelSector">${optHtml(secs, state.sector, 'قطاع')}</select></div>
    <div><label>البلوك</label><select id="rSelBlk">${optHtml(blks, state.blk, 'بلوك')}</select></div>
    <div><label>العمارة</label><select id="rSelBld">${optHtml(currentBlds.map(b => b.bld), state.bld, 'عمارة', '-- كل العمارات --')}</select></div>
  </div></div>`;

  if (curBld) {
    const apts = curBld.apts.sort((a, b) => (a.apt + a.sub).localeCompare(b.apt + b.sub));
    html += `<div class="card">
      <div class="row-title">
        <div style="display:flex;align-items:center;gap:8px">
          <button id="rBtnBack" class="mini ghost">⏪ رجوع</button>
          <h3>عمارة ${curBld.bld} <span style="color:var(--primary);font-size:13px">(${apts.length} شقة غير مسجلة)</span></h3>
        </div>
      </div>
      ${apts.map(s => aptRowReading(s)).join('')}
    </div>`;
  } else {
    html += currentBlds.map((b, i) => {
      return `<div class="bld-card r-bld-card" data-bld="${b.bld}" style="background:color-mix(in srgb, var(--primary) ${[0, 3, 6, 9][i % 4]}%, var(--card))">
        <div><b>عمارة ${b.bld}</b><div class="apt-sub">${b.apts.length} عميل بانتظار القراءة</div></div>
        <div class="due" style="font-size:14px;color:var(--primary)">قراءة 📋</div></div>`;
    }).join('');
  }
  view.innerHTML = html;
  bindReadingsEvents(curBld);
}

function aptRowReading(s) {
  return `<div class="card apt-card" style="margin-bottom:8px">
    <div class="apt-main">
      <div style="min-width:0">
        <div class="apt-name">${escapeHtml(s.name)}</div>
        <div class="apt-sub">${escapeHtml(refOf(s, { withSector: true }))}</div>
        <div class="apt-sub">القراءة السابقة: <b>${s.prevReading}</b> · أشهر المحاسبة: <b>${s.months || 1}</b></div>
        <div class="apt-due">المديونية: ${fmtMoney(s.dueAmount)}</div>
      </div>
    </div>
    <div class="apt-actions">
      <button class="mini read" data-key="${s.key}">تسجيل قراءة</button>
    </div>
  </div>`;
}

function bindReadingsEvents(curBld) {
  const sel = (id, fn) => { const e = $(id); if (e) e.onchange = (ev) => { fn(ev.target.value); renderReadings(); }; };
  sel('rSelSector', v => { state.sector = v; state.blk = ''; state.bld = ''; });
  sel('rSelBlk', v => { state.blk = v; state.bld = ''; });
  sel('rSelBld', v => { state.bld = v; });
  $$('.r-bld-card').forEach(c => c.onclick = () => { state.bld = c.dataset.bld; renderReadings(); });
  if (curBld) {
    const backBtn = $('rBtnBack');
    if (backBtn) backBtn.onclick = () => { state.bld = ''; renderReadings(); };
  }
  $$('[data-key]', $('view-readings')).forEach(b => {
    b.onclick = async () => {
      const sub = await db.subscribers.get(b.dataset.key);
      if (sub) openReadingDialog(sub);
    };
  });
}

/* ===================== 9) renderLedger ===================== */
async function renderLedger() {
  const view = $('view-ledger');
  if (!view) return;
  await ensureLineOfRoute();
  const all = await db.movements.toArray();
  all.sort((a, b) => new Date(b.date) - new Date(a.date));
  const today = new Date().toDateString();
  const todayTotal = all.filter(m => m.type === 'pay' && new Date(m.date).toDateString() === today)
    .reduce((s, m) => s + (Number(m.amount) || 0), 0);

  const tab = state.ledgerTab;
  const lists = {
    pay: all.filter(m => m.type === 'pay'),
    read: all.filter(m => m.type === 'read'),
    pending: all.filter(m => m.type === 'read' && m.status === 'pending')
  };
  const rows = lists[tab].slice(0, 300);
  const subs = await db.subscribers.bulkGet(rows.map(m => m.key));
  const subMap = new Map(subs.filter(Boolean).map(s => [s.key, s]));

  let html = `<div class="card summary">تحصيلات اليوم: <b>${fmtMoney(todayTotal)}</b></div>
    <div class="search-mode ledger-tabs">
      <button data-ltab="pay" class="${tab === 'pay' ? 'on' : ''}">السداد (${lists.pay.length})</button>
      <button data-ltab="read" class="${tab === 'read' ? 'on' : ''}">القراءات (${lists.read.length})</button>
      <button data-ltab="pending" class="${tab === 'pending' ? 'on' : ''}">المعلقة (${lists.pending.length})</button>
    </div>`;

  if (!rows.length) {
    html += `<div class="card empty">لا توجد سجلات</div>`;
  } else {
    html += rows.map(m => {
      const sub = subMap.get(m.key);
      const name = m.name || (sub && sub.name) || 'غير معروف';
      const ref = sub ? refOf(sub, { withSector: true }) : '';
      if (tab === 'pay') {
        return `<div class="card" style="margin:0">
          <div class="row-title" style="margin:0">
            <div><div class="apt-name">${escapeHtml(name)} ${m.source === 'search' ? '<span class="badge">سداد خارج النطاق</span>' : ''}${m.partial ? '<span class="badge">جزئي</span>' : ''}</div>
            <div class="apt-sub">${escapeHtml(ref)}</div>
            <div class="apt-sub">${fmtDate(m.date)} · ${m.count || 0} فاتورة</div></div>
            <div style="font-weight:800;color:var(--primary);font-size:16px">${fmtMoney(m.amount)}</div>
          </div>
          <div style="margin-top:8px"><button class="mini read btn-print" data-id="${m.id}" style="width:100%">🖨️ طباعة${m.printed ? ' (طُبع)' : ''}</button></div></div>`;
      }
      return `<div class="card" style="margin:0">
        <div class="row-title" style="margin:0">
          <div><div class="apt-name">${escapeHtml(name)}</div>
          <div class="apt-sub">${escapeHtml(ref)}</div>
          <div class="apt-sub">${fmtDate(m.date)} · القراءة: <b>${m.reading}</b></div></div>
          <div><span class="badge ${m.status === 'billed' ? 'success' : 'warn'}">${m.status === 'billed' ? 'تمت الفوترة' : 'معلقة'}</span></div>
        </div></div>`;
    }).join('');
  }
  view.innerHTML = html;
  $$('[data-ltab]').forEach(b => b.onclick = () => { state.ledgerTab = b.dataset.ltab; renderLedger(); });
  $$('.btn-print').forEach(b => b.onclick = async () => {
    const m = await db.movements.get(Number(b.dataset.id));
    if (m) {
      m.printed = true;
      await db.movements.put(m);
      if (typeof showReceipt === 'function') showReceipt([m]);
      renderLedger();
    }
  });
}

/* ===================== 10) renderDetails ===================== */
async function renderDetails() {
  const view = $('view-details');
  if (!view) return;
  const profile = await getSessionProfile();
  const allSubs = await db.subscribers.toArray();
  const totalCount = allSubs.length;
  const totalDue = allSubs.reduce((s, a) => s + (Number(a.dueAmount) || 0), 0);
  const paidCount = allSubs.filter(a => Number(a.dueAmount) <= 0).length;

  view.innerHTML = `<div class="card">
    <h3>بياناتي</h3>
    <p>المحصّل: <b>${escapeHtml(session?.name || '-')}</b></p>
    <p>رقم الأداء: <b>${escapeHtml(session?.no || '-')}</b></p>
    <p>عدد خطوط السير: <b>${(profile?.routes || []).length}</b></p>
  </div>
  <div class="card">
    <h3>إحصائيات</h3>
    <p>إجمالي العملاء: <b>${totalCount}</b></p>
    <p>العملاء المسددون: <b>${paidCount}</b></p>
    <p>إجمالي المديونية: <b style="color:var(--danger)">${fmtMoney(totalDue)}</b></p>
    <button class="btn btn-danger" id="btnLogout" style="margin-top:12px;width:100%">تسجيل الخروج</button>
  </div>`;

  const btnLogout = $('btnLogout');
  if (btnLogout) {
    btnLogout.onclick = async () => {
      if (!confirm('تسجيل الخروج ومسح البيانات من الجهاز؟')) return;
      await logout();
      location.replace('../login.html');
    };
  }
}

/* ===================== 11) renderSettings ===================== */
async function renderSettings() {
  const view = $('view-settings');
  if (!view) return;
  view.innerHTML = `<div class="card">
    <h3>الإعدادات</h3>
    <button class="btn btn-primary" id="btnRefresh" style="margin-top:10px;width:100%">🔄 تحديث البيانات من السيرفر</button>
    <button class="btn btn-ghost" id="btnExport" style="margin-top:10px;width:100%">📤 تصدير النسخة الاحتياطية</button>
  </div>`;
  const btnRefresh = $('btnRefresh');
  if (btnRefresh) {
    btnRefresh.onclick = async () => {
      try {
        await importFromServer((msg) => toast(msg));
        state.subscribers = null;
        toast('تم التحديث');
        switchTab('home');
      } catch (e) { toast('تعذر التحديث: ' + e.message); }
    };
  }
  const btnExport = $('btnExport');
  if (btnExport) {
    btnExport.onclick = async () => {
      const data = { subscribers: await db.subscribers.toArray(), movements: await db.movements.toArray() };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `backup-${Date.now()}.json`; a.click();
    };
  }
}

/* ===================== 12) النوافذ ===================== */
function openPaymentModal(sub, source = 'route') {
  const d = makeDialog(`
    <h3>تحصيل مديونية: ${escapeHtml(sub.name)}</h3>
    <p>المبلغ المستحق: <b>${fmtMoney(sub.dueAmount)}</b></p>
    <div style="margin:12px 0">
      <label>المبلغ المراد تحصيله:</label>
      <input id="payAmount" type="number" value="${sub.dueAmount}" style="width:100%;padding:8px;margin-top:4px">
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end">
      <button id="cancelPay" class="btn ghost">إلغاء</button>
      <button id="confirmPay" class="btn btn-success">تأكيد السداد</button>
    </div>
  `);
  d.querySelector('#cancelPay').onclick = () => d.close();
  d.querySelector('#confirmPay').onclick = async () => {
    const amt = Number(d.querySelector('#payAmount').value);
    if (!amt || amt <= 0) { toast('أدخل مبلغاً صحيحاً'); return; }
    try {
      const move = await recordPayment({
        key: sub.key, name: sub.name, amount: amt, count: sub.count,
        source, partial: amt < Number(sub.dueAmount)
      });
      d.close();
      toast('تم السداد بنجاح');
      state.subscribers = null;
      if (typeof showReceipt === 'function') await showReceipt([move]);
      refreshAll();
    } catch (e) { toast('خطأ في السداد: ' + e.message); }
  };
}

function openReadingDialog(sub) {
  const d = makeDialog(`
    <h3>تسجيل قراءة: ${escapeHtml(sub.name)}</h3>
    <p>القراءة السابقة: <b>${sub.prevReading || 0}</b></p>
    <div style="margin:12px 0">
      <label>القراءة الحالية:</label>
      <input id="currReading" type="number" placeholder="أدخل القراءة الحالية" style="width:100%;padding:8px;margin-top:4px">
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end">
      <button id="cancelRead" class="btn ghost">إلغاء</button>
      <button id="confirmRead" class="btn btn-primary">حفظ القراءة</button>
    </div>
  `);
  const input = d.querySelector('#currReading');
  input.focus();
  d.querySelector('#cancelRead').onclick = () => d.close();
  d.querySelector('#confirmRead').onclick = async () => {
    const val = Number(input.value);
    if (isNaN(val)) { toast('أدخل قراءة صحيحة'); return; }
    try {
      await db.movements.add({
        key: sub.key, name: sub.name, type: 'read', reading: val,
        prevReading: sub.prevReading || 0, period: getCurrentPeriod(),
        date: new Date().toISOString(), status: 'pending'
      });
      d.close();
      toast('تم حفظ القراءة بنجاح');
      state.subscribers = null;
      refreshAll();
    } catch (e) { toast('خطأ في حفظ القراءة: ' + e.message); }
  };
}

function openNotifyModal(sub) {
  const ref = refOf(sub, { withSector: true });
  const msg = `تنبيه من شركة الغاز: العميل ${sub.name} (${ref})، يوجد مديونية مستحقة بقيمة ${fmtMoney(sub.dueAmount)}. يرجى السداد في أقرب وقت.`;
  const d = makeDialog(`
    <h3>إخطار العملاء</h3>
    <textarea readonly style="width:100%;height:100px;padding:8px;margin:8px 0">${msg}</textarea>
    <div style="display:flex;gap:8px;justify-content:flex-end">
      <button id="closeNotify" class="btn ghost">إغلاق</button>
      <button id="copyNotify" class="btn btn-primary">📋 نسخ النص</button>
    </div>
  `);
  d.querySelector('#closeNotify').onclick = () => d.close();
  d.querySelector('#copyNotify').onclick = () => {
    navigator.clipboard.writeText(msg);
    toast('تم نسخ النص بنجاح');
    d.close();
  };
}

/* ===================== 13) Init ===================== */
document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  await bindMenu();
  try {
    await initDb();
    const profile = await getSessionProfile();
    state.routes = profile?.routes || [];

    const count = await db.subscribers.count();
    if (count === 0) {
      // نحاول نجيب البيانات تلقائياً
      try {
        await importFromServer((msg) => console.log(msg));
        state.subscribers = null;
      } catch (e) { console.error('Auto-import failed:', e); }
    }
    switchTab('home');
  } catch (e) { console.error("Initialization Error:", e); }
});
