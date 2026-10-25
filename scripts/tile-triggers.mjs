import {
  tileGeometry, worldToTile, tileToWorld, rectanglePoints, segmentIntersections
} from './tile-geometry.mjs';

const PATCH = Symbol.for('trap-automator.tile-geometry');

export function foundryGeneration() {
  return Number(globalThis.game?.release?.generation ?? globalThis.game?.version?.split('.')[0] ?? 13);
}

/** Only this module's trap tiles opt into the correction. Caches and other tiles delegate to MATT. */
function trapGeometry(tile, generation) {
  if (generation < 14 || tile.flags?.['trap-automator']?.trapData?.type !== 'trap') return null;
  try {
    return tileGeometry(tile, generation);
  } catch {
    return null;
  }
}

function alphaMask(tile) {
  if (!tile.flags?.['monks-active-tiles']?.usealpha) return { scaleX: 1, scaleY: 1 };
  // Reuse MATT's own transparency contour, keeping its alpha threshold/settings.
  const object = tile._object ?? tile.object;
  if (!object?._texturePolygon) object?._findTextureBorder?.();
  const polygon = object?._texturePolygon;
  const coordinates = object?._textureBorderPoints ?? polygon?.points;
  const scaleX = tile.texture?.scaleX ?? 1;
  const scaleY = tile.texture?.scaleY ?? 1;
  if (!polygon?.contains || !coordinates || !Number.isFinite(scaleX) || !scaleX
    || !Number.isFinite(scaleY) || !scaleY) return null;
  const points = [];
  for (let i = 0; i + 1 < coordinates.length; i += 2) points.push({ x: coordinates[i], y: coordinates[i + 1] });
  return { scaleX, scaleY, polygon, points };
}

/**
 * Match MATT's movement dispatcher and getTriggerPoints midpoint exactly. Token
 * positions remain top-left in v14. Changing only one stage to a native hex
 * center would make containment and intersection calculations disagree again.
 */
export function tokenCenter(token, position = token) {
  const x = position.x ?? token.x;
  const y = position.y ?? token.y;
  const size = token.parent?.dimensions?.size ?? 0;
  return {
    x: x + ((token.width ?? 0) * size) / 2,
    y: y + ((token.height ?? 0) * size) / 2
  };
}

/**
 * Correct containment and movement crossings together, without rewriting any
 * saved tile, action, macro, or trigger settings. Existing traps benefit on load.
 * MATT installs these methods during init; call this during ready afterwards.
 */
export function installTrapTileGeometry({
  generation = foundryGeneration(),
  TileDocument = globalThis.CONFIG?.Tile?.documentClass ?? globalThis.TileDocument
} = {}) {
  if (generation < 14) return false;
  const prototype = TileDocument?.prototype;
  if (typeof prototype?.pointWithin !== 'function' || typeof prototype?.getIntersections !== 'function') return false;

  const wrap = (name, corrected) => {
    const original = prototype[name];
    if (original[PATCH]) return;
    const wrapper = function (...args) {
      const geometry = trapGeometry(this, generation);
      if (!geometry) return original.apply(this, args);
      const mask = alphaMask(this);
      // Leave unsupported/custom mask implementations with their owning module.
      if (!mask) return original.apply(this, args);
      return corrected.call(this, geometry, mask, ...args);
    };
    Object.defineProperty(wrapper, PATCH, { value: true });
    prototype[name] = wrapper;
  };

  wrap('pointWithin', function (geometry, mask, point) {
    const local = worldToTile(point, geometry, mask);
    if (local.x < 0 || local.x > geometry.width || local.y < 0 || local.y > geometry.height) return false;
    return mask.polygon ? mask.polygon.contains(local.x, local.y) : true;
  });

  wrap('getIntersections', function (geometry, mask, token, destination) {
    if (!this.flags['monks-active-tiles']?.active) return [];
    const start = worldToTile(tokenCenter(token), geometry, mask);
    const end = worldToTile(tokenCenter(token, destination), geometry, mask);
    return segmentIntersections(start, end, mask.points ?? rectanglePoints(geometry)).map(point => ({
      ...tileToWorld(point, geometry, mask), t0: point.t0
    }));
  });
  return true;
}
