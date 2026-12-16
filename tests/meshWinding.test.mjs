import assert from 'node:assert/strict';
import test from 'node:test';
import { hasGridFold, limitGridBlend, restoreGridWinding } from '../src/engine/meshWinding.ts';

const square = Float32Array.of(0, 0, 1, 0, 0, 1, 1, 1);

test('local winding correction leaves unrelated motion and existing folds alone', () => {
  const ref = Float32Array.of(0, 0, 1, 0, 2, 0, 0, 1, 1, 1, 2, 1);
  const posed = ref.map((x, i) => i % 2 ? x + 3 : x);
  posed[1] = 4.1;
  assert.ok(hasGridFold(posed, 2, 1));
  restoreGridWinding(ref, posed, 2, 1);
  assert.equal(hasGridFold(posed, 2, 1), false);
  assert.deepEqual([posed[5], posed[11]], [3, 4], 'the far edge keeps the full translation');
  const folded = square.slice();
  folded[1] = 1.1;
  const same = folded.slice();
  restoreGridWinding(folded, same, 1, 1);
  assert.deepEqual(same, folded);
});

test('a translation is unrestricted, but either triangle can limit the grid blend', () => {
  assert.equal(limitGridBlend(square, square.map(x => x + 10), 1, 1), 1);
  for (const [index, value] of [[0, 2], [7, -1]]) {
    const target = square.slice();
    target[index] = value;
    assert.equal(hasGridFold(target, 1, 1), true);
    const weight = limitGridBlend(square, target, 1, 1);
    assert.ok(Math.abs(weight - 0.45) < 1e-6);
    assert.equal(hasGridFold(square.map((x, i) => x + weight * (target[i] - x)), 1, 1), false);
  }
});

test('valid end poses can collapse halfway through a blend', () => {
  const rotated = square.map(x => 1 - x);
  assert.equal(hasGridFold(rotated, 1, 1), false);
  // A 180-degree rotation has signed double area (1 - 2t)^2.
  const weight = limitGridBlend(square, rotated, 1, 1);
  assert.ok(Math.abs(weight - (1 - Math.sqrt(0.1)) / 2) < 1e-6);
});

test('the guard anticipates folds and stays continuous at a tangency', () => {
  const thin = square.map((x, i) => i % 2 ? x * 0.15 : x);
  assert.equal(hasGridFold(thin, 1, 1), false);
  assert.equal(hasGridFold(thin, 1, 1, square), true);
  // Area (1 - 2t)^2 + (k*t)^2 touches the safety floor at k=2/3.
  for (const k of [2 / 3 - 1e-6, 2 / 3 + 1e-6]) {
    const end = Float32Array.of(0, 0, -1, k, -k, -1, -1 - k, k - 1);
    assert.ok(Math.abs(limitGridBlend(square, end, 1, 1) - 0.45) < 0.001);
  }
});
