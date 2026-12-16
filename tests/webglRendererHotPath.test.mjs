import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { createDefaultParams } from '../src/types/live2d.ts';
import { PartRole } from '../src/engine/partRole.ts';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const { Live2DWebGLRenderer } = await vite.ssrLoadModule('/src/engine/webglRenderer.ts')
  .finally(() => vite.close());

const anchors = { headBase0X: 100, headBase0Y: 80, neckBase0X: 100, neckBase0Y: 140 };

// Let the renderer initialize its own buffers and frame state. Only stub the GPU.
function makeRenderer(params, faceTurn = false) {
  const gl = {
    createShader: () => ({}), getShaderParameter: () => true,
    createProgram: () => ({}), getProgramParameter: () => true,
    shaderSource() {}, compileShader() {}, deleteShader() {},
    attachShader() {}, linkProgram() {}, getUniformLocation() {},
    uniform1i() {}, uniform1f() {}, uniform2f() {}, uniform2fv() {}, uniform3f() {},
    bindVertexArray() {}, activeTexture() {}, bindTexture() {}, drawElements() {},
  };
  const renderer = new Live2DWebGLRenderer({
    getContext: () => gl, addEventListener() {}, ownerDocument: {},
  });
  renderer.manifest = {
    canvasWidth: 200, canvasHeight: 300, parts: [], faceTurn: faceTurn ? {} : undefined,
    eyeLCenter: [140, 80], eyeRCenter: [60, 80], mouthCenter: [100, 130],
  };
  renderer.prepareFrameKinematics(params, renderer.manifest, anchors, 4.25, false);
  return renderer;
}

function part(role, sideSign = 1) {
  return {
    role, sideSign, hashPhase: 0.5, rootX: 80, rootY: 60,
    meta: { id: 'sample', opacity: 1, bounds: { x: 40, y: 60, w: 80, h: 40 } },
    basePositions: new Float32Array([40, 60, 120, 100]),
    deformedPositions: new Float32Array(4),
    uvs: new Float32Array([0, 0, 1, 1]),
  };
}

test('hoisted rotations preserve asymmetric brows, both arms and floating props', () => {
  const params = {
    ...createDefaultParams(), ParamAngleX: 12, ParamAngleY: -6, ParamAngleZ: 5,
    ParamBodyAngleZ: 7, ParamBreath: 0.6, ParamRibbonSway: 0.3,
    ParamBrowLAngle: 0.7, ParamBrowRAngle: -0.44, ParamArmL: 0.4, ParamArmR: 0.4,
  };
  const renderer = makeRenderer(params);

  // Opposite corners in canvas pixels from the pre-optimization renderer (eb43378).
  for (const [role, side, expected] of [
    ['BROW', 1, [58.15409, 60.65817, 137.87126, 97.48607]],
    ['BROW', -1, [59.26311, 58.35854, 136.76242, 99.78424]],
    ['ARM_LIMB', 1, [53.31379, 56.26528, 137.74358, 92.81297]],
    ['ARM_LIMB', -1, [53.84509, 47.91350, 128.82263, 101.22851]],
    ['PROP_FLOAT', 1, [39.29062, 58.38110, 119.07133, 98.81670]],
  ]) {
    const sample = part(PartRole[role], side);
    renderer.deformPart(sample, params, anchors);
    expected.forEach((value, i) => {
      const actual = sample.deformedPositions[i];
      assert.ok(Math.abs(actual - value) < 1e-4, `${role} side ${side} [${i}] got ${actual}, expected ${value}`);
    });
  }
});

test('face edges clamp and interpolate in place, and the cache follows profile changes', t => {
  const renderer = makeRenderer(createDefaultParams(), true);
  const { skull } = renderer;
  skull.profile = { v0: -1, step: 1, top: -1, bot: 1, L: [-4, -2, -1], R: [5, 4, 2] };
  for (const [v, left, right] of [[-2, -4, 5], [-0.5, -3, 4.5], [2, -1, 2]]) {
    assert.equal(skull.evalEdgesAt(v), undefined);
    assert.deepEqual([skull.edgeL, skull.edgeR], [left, right]);
  }

  const uploaded = [];
  t.mock.method(renderer.gl, 'uniform2fv', (_, data) => uploaded.push(data[0]));
  const face = part(PartRole.FACE_BASE);
  const draw = () => renderer.drawPartMesh(face, 1, 0, 0, 0, 0);
  const edges = t.mock.method(skull, 'evalEdgesAt');
  draw();
  const firstDraw = edges.mock.callCount();
  assert.ok(firstDraw > 0);
  draw();
  assert.equal(edges.mock.callCount(), firstDraw);
  skull.profile = { ...skull.profile, L: [-3, -2, -1] };
  draw();
  assert.deepEqual(uploaded, [-4, -4, -3]);
});

test('an interrupted ear deformation releases the skull anchor', t => {
  const params = createDefaultParams();
  const renderer = makeRenderer(params, true);
  const anchor = t.mock.method(renderer.skull, 'anchorAt');
  const clear = t.mock.method(renderer.skull, 'clearAnchor');
  t.mock.method(renderer.skull, 'project', () => { throw new Error('projection failed'); });
  assert.throws(() => renderer.deformPart(part(PartRole.CAT_EAR), params, anchors), /projection failed/);
  assert.equal(anchor.mock.callCount(), 1);
  assert.equal(clear.mock.callCount(), 1);
});
