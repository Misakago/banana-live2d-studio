/** Signed double area of a projected triangle, in the grid's canvas (Y-down) coordinates. */
function area(p: Float32Array, a: number, b: number, c: number): number {
  return (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[c] - p[a]) * (p[b + 1] - p[a + 1]);
}

/** With a rest grid, flag near-folds early so the 10% area guard can engage smoothly. */
export function hasGridFold(
  p: Float32Array, cols: number, rows: number, base?: Float32Array
): boolean {
  const stride = 2 * (cols + 1);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const a = row * stride + col * 2, b = a + stride;
      // Both triangles have equal rest area in an axis-aligned source grid.
      const floor = base ? 0.2 * area(base, a, a + 2, b) : 0;
      if (area(p, a, a + 2, b) <= floor || area(p, a + 2, b + 2, b) <= floor) return true;
    }
  }
  return false;
}

/**
 * Signed double area along the blend is A + Bt + Ct². Stop before a
 * front-facing triangle shrinks below 10% of its original projected area.
 */
function triangleLimit(
  p: Float32Array, target: Float32Array, a: number, b: number, c: number, limit: number
): number {
  const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1];
  const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1];
  const margin = 0.9 * (ux * vy - uy * vx);
  // A fold already present in the reference pose cannot be repaired by reducing this blend.
  if (margin <= 0) return limit;
  const dux = target[b] - target[a] - ux, duy = target[b + 1] - target[a + 1] - uy;
  const dvx = target[c] - target[a] - vx, dvy = target[c + 1] - target[a + 1] - vy;
  const linear = ux * dvy - uy * dvx + dux * vy - duy * vx;
  const quadratic = dux * dvy - duy * dvx;
  // A convex quadratic can dip below the floor even if both ends are safe.
  const interiorMin = linear < 0 && linear + 2 * quadratic * limit > 0;
  if (!interiorMin && margin + limit * (linear + limit * quadratic) >= 0) return limit;
  const discriminant = linear * linear - 4 * quadratic * margin;
  // First positive root, including the linear case. Extend the tangent limit
  // continuously when the minimum just clears the floor instead of snapping to 1.
  return Math.min(limit, 2 * margin / (Math.sqrt(Math.max(0, discriminant)) - linear));
}

/** One safe blend weight for both triangles of every cell, with absolute XY inputs. */
export function limitGridBlend(
  rest: Float32Array, target: Float32Array, cols: number, rows: number
): number {
  const stride = 2 * (cols + 1);
  let limit = 1;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const a = row * stride + col * 2, b = a + stride;
      limit = triangleLimit(rest, target, a, a + 2, b, limit);
      limit = triangleLimit(rest, target, a + 2, b + 2, b, limit);
    }
  }
  return limit;
}

/** Project the three vertices along the signed area gradient. Keep a small
 * fraction of the previous area, without amplifying an existing fold. */
function restoreArea(p: Float32Array, ref: Float32Array, a: number, b: number, c: number): boolean {
  const before = area(ref, a, b, c);
  // Near edge-on, 10% of an already tiny area can be lost on Float32 writeback.
  // Never require more area than the reference pose itself provides.
  const deficit = Math.min(before, Math.max(0.001, before * 0.1)) - area(p, a, b, c);
  if (deficit <= 0) return false;
  const ax = p[b + 1] - p[c + 1], ay = p[c] - p[b];
  const bx = p[c + 1] - p[a + 1], by = p[a] - p[c];
  const cx = p[a + 1] - p[b + 1], cy = p[b] - p[a];
  const norm = ax * ax + ay * ay + bx * bx + by * by + cx * cx + cy * cy;
  if (norm === 0) return false;
  // Bound the correction by the edge lengths on nearly collapsed cells.
  const t = Math.min(1, deficit / norm);
  p[a] += t * ax;
  p[a + 1] += t * ay;
  p[b] += t * bx;
  p[b + 1] += t * by;
  p[c] += t * cx;
  p[c + 1] += t * cy;
  return true;
}

/** Adjacent triangles share vertices. Relax their area constraints locally
 * so one nearly edge-on triangle cannot stop the whole jaw. */
export function restoreGridWinding(
  ref: Float32Array, p: Float32Array, cols: number, rows: number
): void {
  const stride = 2 * (cols + 1);
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const a = row * stride + col * 2, b = a + stride;
        if (restoreArea(p, ref, a, a + 2, b)) changed = true;
        if (restoreArea(p, ref, a + 2, b + 2, b)) changed = true;
      }
    }
    if (!changed) return;
  }
}
