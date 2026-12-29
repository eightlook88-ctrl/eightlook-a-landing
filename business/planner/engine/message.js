/* WhatsApp message for line 42. Pure, no DOM. CONTRACT (the CRM parser depends on it):
 * - line 1 starts with "[منشأة]" and contains " – <Arabic sector>" (Arabic sector in BOTH languages);
 * - then short summary lines (area, floors, cameras by type, retention, storage, coverage, "from Smart Planner");
 *   when coverage is incomplete the coverage line ends with "(غير مكتملة)" / "(incomplete)" (v3);
 * - then a blank line and "#CODE" as the last line; no other "#" anywhere; no prices, no personal data;
 * - total length under MESSAGE_MAX chars.
 * The vocabulary is kept here, not in i18n.js, so translation edits cannot break the contract. */

/** Facility type -> the exact Arabic sector value the CRM and the business page use (site_type). */
export const SECTOR_AR = Object.freeze({
  warehouse: 'مستودع', factory: 'مصنع', office: 'شركة / مكتب', showroom: 'معرض',
  restaurant: 'مطعم', clinic: 'عيادة', workshop: 'ورشة', other: 'أخرى'
});
export const SECTORS = Object.freeze(Object.values(SECTOR_AR));
export const MESSAGE_MAX = 700;

const W = {
  ar: {
    intro: 'السلام عليكم، أبغى معاينة لنظام مراقبة',
    from: 'من مخطط نظرة ثمانية الذكي (تقديري):',
    area: (a, f) => 'المساحة: ' + a + ' م² · الطوابق: ' + f,
    cams: (n, list) => 'الكاميرات: ' + n + (list ? ' (' + list + ')' : ''),
    keep: (d, tb) => 'الحفظ: ' + d + ' يوم · التخزين: ' + tb + ' تيرابايت',
    cov: c => 'التغطية التقديرية: ' + c + '%',
    weak: ' (غير مكتملة)',
    planNo: n => 'رقم المخطط: ' + n,
    planUrl: u => 'المخطط: ' + u,
    sep: '، ',
    type: { dome: 'قبّة', bullet: 'أسطوانية', ptz: 'متحركة PTZ', fisheye: 'بانورامية 360°' }
  },
  en: {
    intro: "Hello, I'd like a site visit for a surveillance system",
    from: 'From the EightLook Smart Planner (estimate):',
    area: (a, f) => 'Area: ' + a + ' m² · Floors: ' + f,
    cams: (n, list) => 'Cameras: ' + n + (list ? ' (' + list + ')' : ''),
    keep: (d, tb) => 'Retention: ' + d + ' days · Storage: ' + tb + ' TB',
    cov: c => 'Estimated coverage: ' + c + '%',
    weak: ' (incomplete)',
    planNo: n => 'Plan no.: ' + n,
    planUrl: u => 'Plan: ' + u,
    sep: ', ',
    type: { dome: 'dome', bullet: 'bullet', ptz: 'PTZ', fisheye: 'fisheye 360°' }
  }
};
const TYPE_ORDER = ['dome', 'bullet', 'ptz', 'fisheye'];

/**
 * @param {{lang:'ar'|'en', fac:string, area:number, floors:number, days:number, total:number,
 *          byType:Object<string,number>, tb:number, coverage:number, ref:string, weak?:boolean}} m
 *   weak = coverage is incomplete (see C.WEAK): the coverage line says so; nothing else changes.
 *   plan (A1, optional) = {no:'EL-XXXXX', url:'<viewBase>?k=<token>'}, given ONLY after the plan was saved: two lines
 *   ("رقم المخطط: …" / "المخطط: …", EN "Plan no.: …" / "Plan: …") go right before the blank line that precedes #CODE.
 *   Without plan the text is byte-identical to v5.
 */
export function buildMessage(m) {
  const w = W[m.lang] || W.ar;
  const sector = SECTOR_AR[m.fac] || SECTOR_AR.other;
  const clean = s => String(s).replace(/#/g, '');
  const list = TYPE_ORDER.filter(t => m.byType && m.byType[t]).map(t => m.byType[t] + ' ' + w.type[t]).join(w.sep);
  const lines = [
    '[منشأة] ' + w.intro + ' – ' + sector + '.',
    w.from,
    w.area(Math.round(m.area).toLocaleString('en-US'), m.floors),
    w.cams(m.total, list),
    w.keep(m.days, (Math.round(m.tb * 10) / 10).toFixed(1)),
    w.cov(Math.round(m.coverage * 100)) + (m.weak ? w.weak : '')
  ].map(clean);
  if (m.plan && m.plan.no && m.plan.url) lines.push(clean(w.planNo(m.plan.no)), clean(w.planUrl(m.plan.url)));
  const ref = /^[A-HJ-NP-Z2-9]{5}$/.test(m.ref || '') ? m.ref : '';
  let text = lines.join('\n') + (ref ? '\n\n#' + ref : '');
  if (text.length > MESSAGE_MAX) {          // defensive: drop the type list first
    lines[3] = clean(w.cams(m.total, ''));
    text = lines.join('\n') + (ref ? '\n\n#' + ref : '');
  }
  return text;
}
