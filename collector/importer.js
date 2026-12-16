/* ============================================================
   collector/importer.js — V5
   إعادة استيراد route_<no>.bin + directory.bin
============================================================ */
import { db, normalizeSubscriber } from '../shared/db.js';
import { getSession, getSessionProfile } from './auth.js';

const DATA_PATH = '/manageAll/data/';

export async function importFromServer(onProgress = () => {}) {
  const session = getSession();
  if (!session) throw new Error('يجب تسجيل الدخول أولاً');

  const profile = await getSessionProfile();
  if (!profile || !profile.masterKeyRaw) {
    throw new Error('الجلسة منتهية — أعد تسجيل الدخول');
  }

  const masterKey = await crypto.subtle.importKey(
    'raw', new Uint8Array(profile.masterKeyRaw), 'AES-GCM', true, ['encrypt', 'decrypt']
  );

  onProgress('جارٍ تحميل البيانات...');
  const res = await fetch(`${DATA_PATH}route_${session.no}.bin`, { cache: 'no-store' });
  if (!res.ok) throw new Error('ملف route غير موجود');

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] !== 1) throw new Error('إصدار ملف غير مدعوم');

  const raw = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(1, 13) }, masterKey, bytes.slice(13)
  ));
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
  const text = new TextDecoder().decode(await new Response(stream).arrayBuffer());
  const route = JSON.parse(text);

  onProgress('جارٍ الحفظ...');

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

  onProgress('تم التحديث بنجاح');
  return { success: true, count: subs.length };
}
