/* ============================================================
   collector/auth.js — V5
   تسجيل الدخول + directory + route + settings
============================================================ */
import { db, normalizeSubscriber } from '../shared/db.js';

const CFG = {
  schema: 1,
  iter: 210000,
  salt: 'collect-app-v1',
  dataPath: '/manageAll/data/'
};

const enc = new TextEncoder();
const dec = new TextDecoder();
const AES = { name: 'AES-GCM', length: 256 };
const SESSION_KEY = 'app-session';

const b64dec = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function deriveKey(password, no, role = 'collector') {
  const base = await crypto.subtle.importKey(
    'raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode(`${CFG.salt}|${role}|${no}`),
      iterations: CFG.iter, hash: 'SHA-256' },
    base, AES, false, ['encrypt', 'decrypt']
  );
}

async function unseal(key, data) {
  if (data[0] !== CFG.schema) throw new Error('إصدار ملف غير مدعوم');
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: data.slice(1, 13) }, key, data.slice(13)
  ));
}

async function gunzip(buf) {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unpack(bytes, key) {
  const raw = await unseal(key, bytes);
  const text = dec.decode(await gunzip(raw));
  return JSON.parse(text);
}

async function fetchBin(path) {
  const res = await fetch(CFG.dataPath + path, { cache: 'no-store' });
  if (!res.ok) throw new Error('تعذر تحميل ' + path);
  return new Uint8Array(await res.arrayBuffer());
}

async function fetchJson(path) {
  const res = await fetch(CFG.dataPath + path, { cache: 'no-store' });
  if (!res.ok) throw new Error('تعذر تحميل ' + path);
  return await res.json();
}

/* ---------- تسجيل الدخول ---------- */
export async function tryLogin(no, password) {
  no = String(no).trim();
  if (!no || !password) throw new Error('أدخل رقم الأداء وكلمة السر');

  let keys;
  try { keys = await fetchJson('keys.bin'); }
  catch (e) { throw new Error('ملفات البيانات غير متاحة على الاستضافة'); }

  if (!keys.envelopes || !keys.envelopes[no]) {
    throw new Error('رقم الأداء غير مسجّل');
  }

  const userKey = await deriveKey(password, no);
  let masterRaw;
  try {
    masterRaw = await unseal(userKey, b64dec(keys.envelopes[no]));
  } catch (e) {
    throw new Error('رقم الأداء أو كلمة السر غير صحيحة');
  }

  const masterKey = await crypto.subtle.importKey(
    'raw', masterRaw, 'AES-GCM', true, ['encrypt', 'decrypt']
  );

  let settings = null;
  try {
    const sBytes = await fetchBin(`settings_${no}.bin`);
    settings = await unpack(sBytes, userKey);
  } catch (e) { /* optional */ }

  let route = null;
  try {
    const rBytes = await fetchBin(`route_${no}.bin`);
    route = await unpack(rBytes, masterKey);
  } catch (e) { /* optional */ }

  let directory = null;
  try {
    const dBytes = await fetchBin('directory.bin');
    directory = await unpack(dBytes, masterKey);
  } catch (e) { /* optional */ }

  const name = (keys.names && keys.names[no]) || `محصّل ${no}`;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ no, name }));

  await db.open();
  await db.profile.put({
    empId: 'session',
    no, name,
    masterKeyRaw: Array.from(masterRaw),
    routes: (settings && settings.routes) || [],
    buttons: (settings && settings.buttons) || [],
    cycle: (route && route.cycle) || null,
    importedAt: new Date().toISOString()
  });

  if (directory && directory.clients) {
    await saveDirectoryData(directory);
  }
  if (route && route.clients) {
    await saveRouteData(route);
  }

  return { no, name };
}

/* ---------- حفظ directory في db.directory ---------- */
async function saveDirectoryData(directory) {
  const rows = [];
  for (const [key, c] of Object.entries(directory.clients || {})) {
    rows.push({
      key,
      name: c.name || '',
      nameNormalized: (c.name || '').trim(),
      gov: c.gov || '20',
      region: c.region || '06',
      route: c.route || '02',
      sector: c.sector || '00',
      blk: c.blk || '00',
      bld: c.bld || '00',
      apt: c.apt || '00',
      sub: c.sub || '00',
      cat: c.cat || ''
    });
  }
  await db.directory.clear();
  if (rows.length) await db.directory.bulkPut(rows);
}

/* ---------- حفظ route (مدمج) في subscribers ---------- */
async function saveRouteData(route) {
  const subs = [];
  for (const [key, c] of Object.entries(route.clients || {})) {
    subs.push(normalizeSubscriber({
      key,
      gov: '20', region: '06', route: '02',
      sector: c.sector, blk: c.blk, bld: c.bld, apt: c.apt, sub: '00',
      name: c.name || '',
      dueAmount: Number(c.dueAmount) || 0,
      count: Number(c.count) || 0,
      prevReading: 0, months: 1,
      inRoute: 1, status: 'active'
    }));
  }
  await db.subscribers.clear();
  if (subs.length) await db.subscribers.bulkPut(subs);
}

/* ---------- قراءة الجلسة ---------- */
export function getSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); }
  catch (e) { return null; }
}

export async function getSessionProfile() {
  await db.open();
  return await db.profile.get('session');
}

/* ---------- تسجيل الخروج ---------- */
export async function logout() {
  localStorage.removeItem(SESSION_KEY);
  await db.open();
  await db.profile.delete('session');
  await db.subscribers.clear();
  await db.directory.clear();
  await db.movements.clear();
}

/* ---------- حارس الصفحات ---------- */
export async function requireAuth() {
  const s = getSession();
  if (!s) { location.replace('../login.html'); return null; }
  return s;
}
