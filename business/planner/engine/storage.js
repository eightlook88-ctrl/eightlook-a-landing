/* Recording storage estimate. Pure, no DOM.
 *   GB = sum(bitrate Mbps) x 3600 x hours/day x days x motion factor / 8 / 1000
 *   TB = GB / 1000 (decimal), then x C.STORAGE_HEADROOM.
 * Cameras on every floor are assumed similar to the drawn plan (count x floors). Outdoor cameras (cam.out, A1) are
 * counted once: there is one outside, whatever the number of floors. */

/**
 * @param {{cams:Array<{res:number}>, floors:number, days:number, hours:number, activity:string, codec:string}} p
 * @param {object} C constants
 */
export function calcStorage(p, C) {
  const floors = p.floors || 1;
  const codecF = p.codec === 'h264' ? C.H264_FACTOR : 1;
  const motion = C.MOTION_FACTOR[p.activity] ?? C.MOTION_FACTOR.med;
  let mbps = 0;
  for (const c of p.cams) mbps += (C.BITRATE_H265_MBPS[c.res] ?? C.BITRATE_H265_MBPS[4]) * codecF * (c.out === true ? 1 : floors);
  const gb = mbps * 3600 * p.hours * p.days * motion / 8 / 1000;
  const tb = gb / 1000;
  return { mbps, codecF, motion, gb, tb, tbH: tb * C.STORAGE_HEADROOM };
}
