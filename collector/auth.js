/* ============================================================
   collector/auth.js — V4
   تسجيل الدخول + إدارة الجلسة + فك التشفير + تخزين مؤقت
============================================================ */
import { db, normalizeSubscriber } from '../shared/db.js';

const CFG = {
  schema: 1,
  iter: 210000,
  salt: 'collect-app-v1',
  /*dataPath: '../data/'
  */
  dataPath: '/manageAll/data/'
};

const enc = new TextEncoder();
const dec = new TextDecoder();
const AES = { name: 'AES-GCM', length: 256 };
const SESSION_KEY = 'app-session';

/* ---------- base64 ---------- */
const b64dec = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const b64enc = (u) => btoa(String.fromCharCode(...u));

/* ---------- اشتقاق المفتاح (مطابق للأدمن) ---------- */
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

/* ---------- فك التشفير ---------- */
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

/* ---------- جلب من السيرفر ---------- */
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

  // 1) keys.bin
  let keys;
  try { keys = await fetchJson('keys.bin'); }
  catch (e) { throw new Error('ملفات البيانات غير متاحة على الاستضافة'); }

  if (!keys.envelopes || !keys.envelopes[no]) {
    throw new Error('رقم الأداء غير مسجّل');
  }

  // 2) اشتق مفتاح المحصّل
  const userKey = await deriveKey(password, no);

  // 3) فك غلاف master
  let masterRaw;
  try {
    masterRaw = await unseal(userKey, b64dec(keys.envelopes[no]));
  } catch (e) {
    throw new Error('رقم الأداء أو كلمة السر غير صحيحة');
  }

  const masterKey = await crypto.subtle.importKey(
    'raw', masterRaw, 'AES-GCM', true, ['encrypt', 'decrypt']
  );

  // 4) settings
  let settings = null;
  try {
    const sBytes = await fetchBin(`settings_${no}.bin`);
    settings = await unpack(sBytes, userKey);
  } catch (e) { /* optional */ }

  // 5) route
  let route = null;
  try {
    const rBytes = await fetchBin(`route_${no}.bin`);
    route = await unpack(rBytes, masterKey);
  } catch (e) { /* optional */ }

  // 6) احفظ الجلسة
  const name = (keys.names && keys.names[no]) || `محصّل ${no}`;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ no, name }));

  // 7) احفظ في IndexedDB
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

  // 8) احفظ بيانات العملاء
  if (route && route.categories) {
    await saveRouteData(route);
  }

  return { no, name };
}

/* ---------- حفظ بيانات route في subscribers ---------- */
async function saveRouteData(route) {
  const subs = [];
  for (const [catId, tree] of Object.entries(route.categories || {})) {
    const { sectors = {}, names = {} } = tree;
    for (const [sector, blks] of Object.entries(sectors)) {
      for (const [blk, blds] of Object.entries(blks)) {
        for (const [bld, apts] of Object.entries(blds)) {
          for (const [apt, cv] of Object.entries(apts)) {
            const count = Array.isArray(cv) ? cv[0] : (cv.count || 0);
            const value = Array.isArray(cv) ? cv[1] : (cv.value || 0);
            const key = [sector, blk, bld, apt, '00']
              .map(x => String(x).padStart(2, '0')).join('');
            const nameKey = `${sector}${blk}${bld}${apt}`;
            subs.push(normalizeSubscriber({
              key,
              gov: '20', region: '06', route: '02',
              sector, blk, bld, apt, sub: '00',
              name: names[nameKey] || '',
              dueAmount: Number(value) || 0,
              count: Number(count) || 0,
              prevReading: 0, months: 1,
              inRoute: 1, status: 'active', cat: catId
            }));
          }
        }
      }
    }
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
  await db.movements.clear();
}

/* ---------- حارس الصفحات ---------- */
export async function requireAuth() {
  const s = getSession();
  if (!s) { location.replace('../login.html'); return null; }
  return s;
}
