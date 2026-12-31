/* Optics helpers: DORI distances and the "equivalent lens". Pure, no DOM. Approximate by design. */
import { rad } from './geometry.js';

/** Distance (m) at which the camera still delivers `ppm` pixels per metre horizontally. */
export function doriDist(cam, ppm, C) {
  const px = C.RES_HPX[cam.res] || C.RES_HPX[4];
  if (cam.fov >= 180) return px / (rad(cam.fov) * ppm);          // arc approximation for fisheye
  return px / (2 * Math.tan(rad(cam.fov / 2)) * ppm);
}

/** Equivalent fixed lens (mm) for a field of view, interpolated from C.LENS_FOV_DEG; null for fisheye. */
export function lensMm(fov, C) {
  if (fov >= 180) return null;
  const t = C.LENS_FOV_DEG;                       // [[mm, deg], ...] with deg decreasing
  if (fov >= t[0][1]) return t[0][0] * t[0][1] / fov;   // wider than the widest lens: scale
  for (let i = 1; i < t.length; i++) {
    const [m0, f0] = t[i - 1], [m1, f1] = t[i];
    if (fov >= f1) return m0 + (m1 - m0) * (f0 - fov) / (f0 - f1);
  }
  const [mL, fL] = t[t.length - 1];
  return mL * fL / fov;                            // narrower than the longest lens: scale
}
