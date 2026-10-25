const EPSILON = 1e-9;

function finite(value, name) {
  if (!Number.isFinite(value)) throw new TypeError(`${name} must be a finite number.`);
  return value;
}

function pointCoordinates(point, name = 'Point') {
  return { x: finite(point?.x, `${name}.x`), y: finite(point?.y, `${name}.y`) };
}

function scales({ scaleX = 1, scaleY = 1 } = {}) {
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX === 0 || scaleY === 0) {
    throw new RangeError('Texture scales must be finite and nonzero.');
  }
  return { scaleX, scaleY };
}

/**
 * Normalize tile geometry to an anchor position and dimensions in scene pixels.
 * V14 stores the anchor position; V13 stores the unrotated upper-left corner
 * and rotates around the center, independently of the texture's anchor.
 */
export function tileGeometry(tile, generation = 14) {
  const width = Math.abs(finite(tile?.width, 'Tile width'));
  const height = Math.abs(finite(tile?.height, 'Tile height'));
  const x = finite(tile?.x, 'Tile x');
  const y = finite(tile?.y, 'Tile y');
  const rotation = finite(tile?.rotation ?? 0, 'Tile rotation');
  if (Number(generation) < 14) {
    return { x: x + width / 2, y: y + height / 2, width, height, anchorX: 0.5, anchorY: 0.5, rotation };
  }
  return {
    x, y, width, height, rotation,
    anchorX: finite(tile?.texture?.anchorX ?? 0.5, 'Tile anchorX'),
    anchorY: finite(tile?.texture?.anchorY ?? 0.5, 'Tile anchorY')
  };
}

/** Convert a scene point to unrotated tile pixels, optionally undoing texture scale. */
export function worldToTile(point, geometry, scale = {}) {
  const p = pointCoordinates(point);
  const { scaleX, scaleY } = scales(scale);
  const angle = geometry.rotation * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = p.x - geometry.x;
  const dy = p.y - geometry.y;
  return {
    x: (cos * dx + sin * dy) / scaleX + geometry.anchorX * geometry.width,
    y: (-sin * dx + cos * dy) / scaleY + geometry.anchorY * geometry.height
  };
}

/** Convert unrotated tile pixels to a scene point. Inverse of worldToTile. */
export function tileToWorld(point, geometry, scale = {}) {
  const p = pointCoordinates(point);
  const { scaleX, scaleY } = scales(scale);
  const angle = geometry.rotation * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = (p.x - geometry.anchorX * geometry.width) * scaleX;
  const dy = (p.y - geometry.anchorY * geometry.height) * scaleY;
  return {
    x: geometry.x + cos * dx - sin * dy,
    y: geometry.y + sin * dx + cos * dy
  };
}

/** Hint token centers at the top, right, bottom and left edge midpoints. */
export function tileHintSpots(tile, generation = 14, padding = 40) {
  finite(padding, 'Hint padding');
  if (padding < 0) throw new RangeError('Hint padding cannot be negative.');
  const geometry = tileGeometry(tile, generation);
  return [
    { x: geometry.width / 2, y: -padding },
    { x: geometry.width + padding, y: geometry.height / 2 },
    { x: geometry.width / 2, y: geometry.height + padding },
    { x: -padding, y: geometry.height / 2 }
  ].map(point => tileToWorld(point, geometry));
}

/** Rectangle boundary in local tile coordinates, without a repeated final point. */
export function rectanglePoints(geometry) {
  const width = Math.abs(finite(geometry?.width, 'Rectangle width'));
  const height = Math.abs(finite(geometry?.height, 'Rectangle height'));
  return [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
}

/**
 * Intersect a finite segment with a closed polygon in the same coordinate space.
 * Return unique crossings ordered along the segment, including endpoint hits.
 * Parallel/collinear edge pairs do not have a unique intersection and are skipped.
 */
export function segmentIntersections(start, end, points) {
  const a = pointCoordinates(start, 'Segment start');
  const b = pointCoordinates(end, 'Segment end');
  const polygon = Array.from(points ?? [], point => pointCoordinates(point, 'Polygon point'));
  if (polygon.length < 3) return [];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return [];
  let area = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i];
    const q = polygon[(i + 1) % polygon.length];
    area += p.x * q.y - p.y * q.x;
  }
  if (area === 0) return [];
  const hits = [];
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i];
    const q = polygon[(i + 1) % polygon.length];
    const ex = q.x - p.x;
    const ey = q.y - p.y;
    const denominator = dx * ey - dy * ex;
    if (Math.abs(denominator) <= Number.EPSILON * 16 * (Math.abs(dx * ey) + Math.abs(dy * ex) + 1)) continue;
    const px = p.x - a.x;
    const py = p.y - a.y;
    const t = (px * ey - py * ex) / denominator;
    const u = (px * dy - py * dx) / denominator;
    if (t < -EPSILON || t > 1 + EPSILON || u < -EPSILON || u > 1 + EPSILON) continue;
    const t0 = Math.max(0, Math.min(1, t));
    if (hits.some(hit => Math.abs(hit.t0 - t0) <= EPSILON)) continue;
    hits.push({ x: a.x + dx * t0, y: a.y + dy * t0, t0 });
  }
  return hits.sort((left, right) => left.t0 - right.t0);
}
