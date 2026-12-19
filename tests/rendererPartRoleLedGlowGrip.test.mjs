import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { sampleGridInto } from '../src/engine/gripBinding.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

function createFakeWebGL2Canvas() {
  let nextId = 1;
  const drawnLedGlowByTexture = new Map();
  let boundTexture = null;
  let currentLedGlow = 0;

  const gl = new Proxy(
    {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      TEXTURE_2D: 0x0de1,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      CLAMP_TO_EDGE: 0x812f,
      LINEAR: 0x2601,
      LINEAR_MIPMAP_LINEAR: 0x2703,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      ARRAY_BUFFER: 0x8892,
      ELEMENT_ARRAY_BUFFER: 0x8893,
      DYNAMIC_DRAW: 0x88e8,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      UNSIGNED_SHORT: 0x1403,
      TRIANGLES: 0x0004,
      LINES: 0x0001,
      BLEND: 0x0be2,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      STENCIL_TEST: 0x0b90,
      COLOR_BUFFER_BIT: 0x4000,
      STENCIL_BUFFER_BIT: 0x0400,
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
      createShader: () => ({ id: nextId++ }),
      createProgram: () => ({ id: nextId++ }),
      getShaderParameter: () => true,
      getProgramParameter: () => true,
      getUniformLocation: (_prog, name) => ({ name }),
      createTexture: () => ({ id: nextId++ }),
      createBuffer: () => ({ id: nextId++ }),
      createVertexArray: () => ({ id: nextId++ }),
      createFramebuffer: () => ({ id: nextId++ }),
      bindTexture: (_target, tex) => {
        boundTexture = tex;
      },
      uniform1f: (loc, val) => {
        if (loc && loc.name === 'u_ledGlow') {
          currentLedGlow = val;
        }
      },
      drawElements: () => {
        if (boundTexture) {
          drawnLedGlowByTexture.set(boundTexture, currentLedGlow);
        }
      },
      getExtension: () => null,
      isContextLost: () => false,
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return () => {};
      },
    }
  );

  const canvas = {
    width: 600,
    height: 800,
    clientWidth: 600,
    clientHeight: 800,
    ownerDocument: {
      defaultView: {
        devicePixelRatio: 1,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    },
    getContext: (kind) => (kind === 'webgl2' ? gl : null),
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 800 }),
  };

  return { canvas, drawnLedGlowByTexture };
}

function makePart(id, extra = {}) {
  return {
    id,
    name: id,
    nameZh: id,
    group: 'body',
    src: `./parts/${id}.png`,
    zIndex: 10,
    pivot: [512, 600],
    bounds: { x: 400, y: 500, w: 224, h: 300 },
    meshCols: 4,
    meshRows: 4,
    visible: true,
    opacity: 1,
    ...extra,
  };
}

function makeSyntheticManifest(packId, parts) {
  return parseRigManifest(
    {
      schema: 2,
      modelName: `Synthetic ${packId}`,
      version: '1.0.0',
      canvasWidth: 1024,
      canvasHeight: 1536,
      headPivot: [512, 540],
      neckPivot: [512, 590],
      eyeLCenter: [576, 448],
      eyeRCenter: [448, 448],
      mouthCenter: [512, 520],
      bust: false,
      parts,
    },
    packId
  );
}

test('Live2DWebGLRenderer suppresses procedural CAT_EAR u_ledGlow when ledGlow is false and propagates multi-hop grips topologically', async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());

  const oldImage = globalThis.Image;
  const oldWindow = globalThis.window;
  t.after(() => {
    if (oldImage === undefined) delete globalThis.Image;
    else globalThis.Image = oldImage;
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  });

  let imageLoads = 0;
  globalThis.Image = class FakeImage {
    width = 64;
    height = 64;
    set src(_url) {
      imageLoads++;
      queueMicrotask(() => this.onload?.());
    }
  };
  globalThis.window = {
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const { Live2DWebGLRenderer } = await vite.ssrLoadModule('/src/engine/webglRenderer.ts');
  const { canvas, drawnLedGlowByTexture } = createFakeWebGL2Canvas();
  const renderer = new Live2DWebGLRenderer(canvas);
  t.after(() => renderer.dispose());

  // Reversed zIndex multi-hop grip chain: charm (z=5) -> hand_prop (z=20) -> skirt_pleated (z=40)
  // Plus cat_ear_L (ledGlow: false) vs cat_ear_R (default emissive)
  const manifestA = makeSyntheticManifest('synthetic_a', [
    makePart('body_inner', { zIndex: 1 }),
    makePart('face_base', { group: 'face', zIndex: 2, pivot: [512, 460], bounds: { x: 360, y: 310, w: 304, h: 290 } }),
    makePart('charm', {
      group: 'accessory',
      zIndex: 5,
      pivot: [460, 560],
      bounds: { x: 420, y: 540, w: 180, h: 220 },
      grip: { part: 'hand_prop', at: [520, 680] },
    }),
    makePart('hand_prop', {
      group: 'accessory',
      zIndex: 20,
      pivot: [450, 550],
      bounds: { x: 410, y: 530, w: 200, h: 240 },
      grip: { part: 'skirt_pleated', at: [510, 720] },
    }),
    makePart('skirt_pleated', {
      group: 'body',
      zIndex: 40,
      pivot: [512, 520],
      bounds: { x: 380, y: 520, w: 264, h: 300 },
    }),
    // Draw emissive cat_ear_R BEFORE opted-out cat_ear_L to verify u_ledGlow actively resets from >0 back to 0
    makePart('cat_ear_R', {
      group: 'accessory',
      zIndex: 55,
      pivot: [434, 260],
      bounds: { x: 364, y: 180, w: 120, h: 120 },
    }),
    makePart('cat_ear_L', {
      group: 'accessory',
      zIndex: 56,
      pivot: [590, 260],
      bounds: { x: 540, y: 180, w: 120, h: 120 },
      ledGlow: false,
    }),
  ]);

  const manifestB = makeSyntheticManifest('synthetic_b', [
    makePart('body_inner', { zIndex: 1 }),
    makePart('face_base', { group: 'face', zIndex: 2, pivot: [512, 460], bounds: { x: 360, y: 310, w: 304, h: 290 } }),
  ]);

  await renderer.loadRig(manifestA);

  const params = createDefaultParams();
  params.ParamCatEarGlow = 1.5;
  params.ParamSkirtSway = 1.0;
  params.ParamBodyAngleX = 8;
  const renderOpts = { zoom: 1, panX: 0, panY: 0, wireframe: false, head9AxisEnabled: false };

  const assertMultiHopLocked = (label) => {
    const skirtPart = renderer.partMap.get('skirt_pleated');
    const handPart = renderer.partMap.get('hand_prop');
    const charmPart = renderer.partMap.get('charm');
    assert.ok(skirtPart && handPart && charmPart, `${label}: expected parts loaded`);

    const a = new Float32Array(2);
    const b = new Float32Array(2);
    // Hop 1: hand_prop @ [510, 720] matches skirt_pleated @ [510, 720]
    sampleGridInto(skirtPart.grid, 510, 720, a);
    sampleGridInto(handPart.grid, 510, 720, b);
    assert.ok(
      Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-3,
      `${label}: hand_prop drifted from skirt_pleated (${a} vs ${b})`
    );
    // Confirm skirt actually moved significantly from rest pose so the test isn't vacuous
    assert.ok(Math.hypot(a[0] - 510, a[1] - 720) > 1.0, `${label}: skirt should deform under ParamSkirtSway`);

    // Hop 2: charm (lower zIndex!) @ [520, 680] matches hand_prop's POST-grip position @ [520, 680]
    sampleGridInto(handPart.grid, 520, 680, a);
    sampleGridInto(charmPart.grid, 520, 680, b);
    assert.ok(
      Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-3,
      `${label}: charm drifted from post-grip hand_prop (${a} vs ${b})`
    );
  };

  renderer.render(params, renderOpts);

  // 1. CAT_EAR ledGlow: false emits u_ledGlow = 0 while default cat_ear_R emits u_ledGlow > 0
  const earL = renderer.partMap.get('cat_ear_L');
  const earR = renderer.partMap.get('cat_ear_R');
  assert.equal(drawnLedGlowByTexture.get(earL.texture), 0);
  assert.ok(
    drawnLedGlowByTexture.get(earR.texture) > 0.5,
    `expected default cat_ear_R u_ledGlow > 0.5, got ${drawnLedGlowByTexture.get(earR.texture)}`
  );

  // 2. Multi-hop grip chain holds with reversed zIndex
  assertMultiHopLocked('initial load');

  // 3. Switching away and back via rigCache preserves topological grip order
  await renderer.loadRig(manifestB);
  await renderer.loadRig(manifestA);
  params.ParamSkirtSway = -0.9;
  renderer.render(params, renderOpts);
  assertMultiHopLocked('after rigCache hot-swap');

  // 4. Hiding intermediate hand_prop detaches charm cleanly (no stale grip offset); showing it again re-locks charm
  const charmBeforeHide = new Float32Array(2);
  sampleGridInto(renderer.partMap.get('charm').grid, 520, 680, charmBeforeHide);
  renderer.updatePartState({ hand_prop: { visible: false, opacity: 1 } });
  renderer.render(params, renderOpts);
  const charmWhileHidden = new Float32Array(2);
  sampleGridInto(renderer.partMap.get('charm').grid, 520, 680, charmWhileHidden);
  assert.ok(
    Math.hypot(charmWhileHidden[0] - charmBeforeHide[0], charmWhileHidden[1] - charmBeforeHide[1]) > 1.0,
    `expected charm to detach from skirt-driven hand_prop when hidden (${charmWhileHidden} vs ${charmBeforeHide})`
  );
  renderer.updatePartState({ hand_prop: { visible: true, opacity: 1 } });
  renderer.render(params, renderOpts);
  assertMultiHopLocked('after intermediate visibility toggle');

  // 5. Direct loadRig with a cyclic grip manifest fails fast before loading any images
  const loadsBeforeCycle = imageLoads;
  const cyclicManifest = {
    ...manifestB,
    packId: 'synthetic_cyclic',
    contentHash: 'cyclic_hash',
    parts: [
      makePart('a', { zIndex: 1, grip: { part: 'b', at: [500, 650] } }),
      makePart('b', { zIndex: 2, grip: { part: 'a', at: [500, 650] } }),
    ],
  };
  await assert.rejects(() => renderer.loadRig(cyclicManifest), /grip cycle/i);
  assert.equal(imageLoads, loadsBeforeCycle);
});
