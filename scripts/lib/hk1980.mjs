// Hong Kong 1980 Grid (easting, northing in metres) to WGS84 longitude and latitude.
// Transverse Mercator on the International (Hayford) 1924 ellipsoid with the HK1980 grid
// parameters published by the Lands Department, then the Department's simple datum shift
// from HK80 to WGS84 (latitude −5.5″, longitude +8.8″, good to a few metres). Used only to
// place points on the website's map.
const a = 6378388, f = 1 / 297, e2 = 2 * f - f * f;
const lat0 = (22 + 18 / 60 + 43.68 / 3600) * Math.PI / 180, lon0 = (114 + 10 / 60 + 42.8 / 3600) * Math.PI / 180;
const N0 = 819069.8, E0 = 836694.05, k0 = 1;
const A0 = 1 - e2 / 4 - 3 * e2 ** 2 / 64, A2 = (3 / 8) * (e2 + e2 ** 2 / 4), A4 = (15 / 256) * e2 ** 2;
const M = (p) => a * (A0 * p - A2 * Math.sin(2 * p) + A4 * Math.sin(4 * p));
const M0 = M(lat0);

export function hk1980ToWgs84(E, N) {
  // Foot-point latitude by iteration.
  const Mp = M0 + (N - N0) / k0;
  let p = lat0;
  for (let i = 0; i < 20; i++) p += (Mp - M(p)) / (a * (1 - e2) / (1 - e2 * Math.sin(p) ** 2) ** 1.5);
  const s = Math.sin(p), t = Math.tan(p);
  const nu = a / Math.sqrt(1 - e2 * s * s), rho = a * (1 - e2) / (1 - e2 * s * s) ** 1.5, psi = nu / rho;
  const dE = (E - E0) / k0;
  const lat = p - (t / (k0 * rho)) * (dE ** 2 / (2 * k0 * nu)) * (1 + (dE ** 2 / (12 * k0 * k0 * nu * nu)) * (-4 * psi * psi + 9 * psi * (1 - t * t) + 12 * t * t));
  const lon = lon0 + (dE / (k0 * nu * Math.cos(p))) * (1 - (dE ** 2 / (6 * k0 * k0 * nu * nu)) * (psi + 2 * t * t));
  return [lon * 180 / Math.PI + 8.8 / 3600, lat * 180 / Math.PI - 5.5 / 3600];
}
