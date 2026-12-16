/* ============================================================
   collector/importer.js — V4
   إعادة استيراد البيانات من data/route_<no>.bin
============================================================ */
import { db, normalizeSubscriber } from '../shared/db.js';
import { getSession, getSessionProfile } from './auth.js';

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
  const res = await fetch(`../data/route_${session.no}.bin`, { cache: 'no-store' });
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

  onProgress('تم التحديث بنجاح');
  return { success: true, count: subs.length };
}