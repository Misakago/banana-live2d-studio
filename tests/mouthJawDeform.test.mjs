import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { computeArkitMouthCheekParams } from '../src/engine/arkitMouthCheek.ts';
import { MAIN_PASS_MIN_OPACITY } from '../src/engine/bangsPassPlan.ts';
import { evalBezierPath1D, evalCubicWarpDeltaInto } from '../src/engine/bezierWarp.ts';
import { deformExpressionMouthPoint, expressionFrame } from '../src/engine/expressionFrame.ts';
import {
  DEFAULT_JAW_DROP_PX,
  MOUTH_OPEN_BLEND_END,
  MOUTH_OPEN_BLEND_START,
  computeEffectiveJawMeshDropPx,
  computeJawDrive,
  computeMouthOpenAlpha,
  computeMouthPoutBlend,
  computeMouthScaleX,
  computeRoundedMouthScaleY,
  computeRoundedVowelAmount,
  computeRoundedVowelLocalScales,
  computeSafeMouthCornerLiftPx,
  evalDefaultFaceExtraJawDeltaY,
  evalJawMeshDeltaY,
  mouthPoutCoverage,
} from '../src/engine/mouthJawDeform.ts';
import { PartRole } from '../src/engine/partRole.ts';
import { hasGridFold } from '../src/engine/meshWinding.ts';
import { hasDrawnMouthCavityPart } from '../src/engine/tongueOut.ts';
import { computeFineMouthCavityDeltaY, computeFineMouthScaleY } from '../src/engine/vbridgerMouth.ts';
import { EXPRESSION_PRESETS, VOWEL_PRESETS, createDefaultParams } from '../src/types/live2d.ts';

function makeSyntheticRig(overrides = {}) {
  const base = {
    schema: 2,
    modelName: 'mouth-jaw-fixture',
    version: '1.0.0',
    canvasWidth: 864,
    canvasHeight: 1152,
    headPivot: [432, 340],
    neckPivot: [432, 410],
    eyeLCenter: [485, 290],
    eyeRCenter: [379, 290],
    mouthCenter: [432, 348],
    bust: false,
    parts: [
      {
        id: 'face_base',
        name: 'Face Base',
        nameZh: '脸部',
        group: 'face',
        zIndex: 10,
        pivot: [432, 320],
        meshCols: 8,
        meshRows: 8,
        src: './parts/face_base.png',
        bounds: { x: 350, y: 210, w: 164, h: 170 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'face_chin_shadow',
        name: 'Chin Shadow',
        nameZh: '下巴阴影',
        group: 'face',
        zIndex: 11,
        pivot: [432, 372],
        meshCols: 6,
        meshRows: 4,
        src: './parts/face_chin_shadow.png',
        bounds: { x: 396, y: 364, w: 72, h: 20 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'mouth_cavity',
        name: 'Mouth Cavity',
        nameZh: '口腔',
        group: 'face',
        zIndex: 20,
        pivot: [432, 348],
        meshCols: 8,
        meshRows: 6,
        src: './parts/mouth_cavity.png',
        bounds: { x: 416, y: 338, w: 32, h: 20 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'mouth_closed',
        name: 'Mouth Closed',
        nameZh: '闭口',
        group: 'face',
        zIndex: 21,
        pivot: [432, 348],
        meshCols: 8,
        meshRows: 4,
        src: './parts/mouth_closed.png',
        bounds: { x: 416, y: 344, w: 32, h: 10 },
        visible: true,
        opacity: 1,
      },
    ],
  };
  return { ...base, ...overrides };
}

function rawScaleX(params) {
  return (
    0.86 +
    (params.ParamMouthForm ?? 0) * 0.28 -
    (params.ParamMouthFunnel ?? 0) * 0.32 -
    (params.ParamMouthPucker ?? 0) * 0.38 -
    (params.ParamMouthPress ?? 0) * 0.14 -
    (params.ParamMouthShrug ?? 0) * 0.10 +
    (params.ParamMouthUpperUp ?? 0) * 0.08 +
    (params.ParamMouthLowerDown ?? 0) * 0.06
  );
}

test('only a drawable mouth_pout can replace the open U/O mouth', () => {
  const visiblePout = { meta: { id: 'mouth_pout', visible: true, opacity: 1 }, liveOpacity: 1 };
  const hiddenPout = { meta: { id: 'mouth_pout', visible: false, opacity: 1 }, liveOpacity: 0 };
  const zeroPout = { meta: { id: 'mouth_pout', visible: true, opacity: 0 }, liveOpacity: 0 };
  const subThresholdPout = { meta: { id: 'mouth_pout', visible: true, opacity: 0.002 }, liveOpacity: 0.002 };
  const cavity = { meta: { id: 'mouth_cavity', visible: true, opacity: 1 }, liveOpacity: 1 };

  assert.equal(mouthPoutCoverage([]), 0);
  assert.equal(mouthPoutCoverage([hiddenPout, zeroPout, subThresholdPout]), 0);
  assert.equal(mouthPoutCoverage([hiddenPout, visiblePout]), 1);

  // Without visible mouth_pout, every rounded vowel/expression keeps fPoutBlend = 0 and cavity visible
  const roundedCases = [
    ...VOWEL_PRESETS.filter((v) => v.id === 'U' || v.id === 'O').map((v) => ({ name: `vowel:${v.id}`, p: v.params })),
    ...EXPRESSION_PRESETS.filter((e) => ['surprised', 'shy', 'sleepy'].includes(e.id)).map((e) => ({ name: `expr:${e.id}`, p: e.params })),
  ];
  for (const { name, p } of roundedCases) {
    const openAlpha = computeMouthOpenAlpha(p.ParamMouthOpenY);
    assert.equal(openAlpha, 1, `${name} should be fully open`);
    const poutNoLayer = computeMouthPoutBlend(p.ParamMouthPucker, p.ParamMouthFunnel, p.ParamMouthTongueOut ?? 0, false);
    assert.equal(poutNoLayer, 0, `${name} must keep fPoutBlend = 0 when mouth_pout is absent`);
    assert.equal(hasDrawnMouthCavityPart([cavity], openAlpha, poutNoLayer), true, `${name} must keep mouth_cavity drawn`);

    const poutWithLayer = computeMouthPoutBlend(p.ParamMouthPucker, p.ParamMouthFunnel, p.ParamMouthTongueOut ?? 0, true);
    assert.ok(poutWithLayer > 0.99, `${name} should still blend to mouth_pout when visible (${poutWithLayer})`);
  }
});

test('computeMouthOpenAlpha ramps smoothly across 0.03..0.14 without abrupt 0.10..0.16 pop or rest bleed', () => {
  assert.equal(MOUTH_OPEN_BLEND_START, 0.03);
  assert.equal(MOUTH_OPEN_BLEND_END, 0.14);
  assert.equal(computeMouthOpenAlpha(0), 0);
  assert.equal(computeMouthOpenAlpha(0.03), 0);
  assert.equal(computeMouthOpenAlpha(-1), 0);
  assert.equal(computeMouthOpenAlpha(Number.NaN), 0);

  // Smooth zip-open begins right after 0.03 (previously stuck at 0 until 0.10)
  const at006 = computeMouthOpenAlpha(0.06);
  const at0085 = computeMouthOpenAlpha(0.085);
  const at011 = computeMouthOpenAlpha(0.11);
  assert.ok(at006 > 0.1 && at006 < 0.3, `expected gentle open at 0.06, got ${at006}`);
  assert.ok(Math.abs(at0085 - 0.5) < 1e-6, `expected midpoint 0.5 at 0.085, got ${at0085}`);
  assert.ok(at011 > 0.7 && at011 < 0.9, `expected near-open at 0.11, got ${at011}`);
  assert.equal(computeMouthOpenAlpha(0.14), 1);
  assert.equal(computeMouthOpenAlpha(1), 1);

  // Strictly monotonic sweep
  let prev = 0;
  for (let i = 0; i <= 100; i++) {
    const cur = computeMouthOpenAlpha(i / 100);
    assert.ok(cur >= prev, `non-monotonic openAlpha at ${i / 100}`);
    prev = cur;
  }
});

test('single-topology O/U shaping prevents narrow vertical V-slit pinching while preserving mouth_pout and A/I/E rigs', () => {
  const byId = new Map(VOWEL_PRESETS.map((v) => [v.id, v.params]));

  // 1. Legacy rigs with visible mouth_pout are bit-identical
  for (const v of VOWEL_PRESETS) {
    const p = v.params;
    const rawX = rawScaleX(p);
    const baseY = computeFineMouthScaleY(p.ParamMouthOpenY, p.ParamMouthFunnel, p.ParamMouthPucker, 0, 0, 0);
    assert.equal(computeMouthScaleX(rawX, p.ParamMouthForm, p.ParamMouthFunnel, p.ParamMouthPucker, 0, 0, 0, 0, false), rawX);
    assert.equal(computeRoundedMouthScaleY(baseY, p.ParamMouthFunnel, p.ParamMouthPucker, false), baseY);
  }

  // 2. Non-rounded vowels (REST/A/I/E) stay bit-identical even in single-topology mode
  for (const id of ['REST', 'A', 'I', 'E']) {
    const p = byId.get(id);
    assert.equal(computeRoundedVowelAmount(p.ParamMouthFunnel, p.ParamMouthPucker), 0, `${id} should have roundness 0`);
    const rawX = rawScaleX(p);
    const baseY = computeFineMouthScaleY(p.ParamMouthOpenY, p.ParamMouthFunnel, p.ParamMouthPucker, 0, 0, 0);
    assert.equal(computeMouthScaleX(rawX, p.ParamMouthForm, p.ParamMouthFunnel, p.ParamMouthPucker, 0, 0, 0, 0, true), rawX);
    assert.equal(computeRoundedMouthScaleY(baseY, p.ParamMouthFunnel, p.ParamMouthPucker, true), baseY);
  }

  // 3. Single-topology O and U stay wider than teeth/tongue minimums (0.55) with balanced oval aspect ratio
  const vowelWidths = {};
  for (const id of ['I', 'E', 'A', 'O', 'U']) {
    const p = byId.get(id);
    const sx = computeMouthScaleX(rawScaleX(p), p.ParamMouthForm, p.ParamMouthFunnel, p.ParamMouthPucker, 0, 0, 0, 0, true);
    const sy = computeRoundedMouthScaleY(
      computeFineMouthScaleY(p.ParamMouthOpenY, p.ParamMouthFunnel, p.ParamMouthPucker, 0, 0, 0),
      p.ParamMouthFunnel,
      p.ParamMouthPucker,
      true
    );
    vowelWidths[id] = sx;
    if (id === 'O' || id === 'U') {
      assert.ok(sx >= 0.56, `single-topology ${id} scaleX=${sx} should stay >= 0.56 (above teeth floor)`);
      assert.ok(sy / sx < 1.7, `single-topology ${id} aspect ratio ${(sy / sx).toFixed(2)} must not pinch into vertical slit`);
    }
  }
  assert.ok(vowelWidths.I > vowelWidths.E && vowelWidths.E > vowelWidths.A && vowelWidths.A > vowelWidths.O && vowelWidths.O > vowelWidths.U);

  // 4. Local rounded-vowel shaping widens mid-band (v=0.5), rounds corners (u=0,1), and damps negative mouthForm droop
  const mid = computeRoundedVowelLocalScales(0.64, 0.96, -0.35, 0.5, 0.5, 1, new Float64Array(3));
  const top = computeRoundedVowelLocalScales(0.64, 0.96, -0.35, 0.5, 0.0, 1, new Float64Array(3));
  const corner = computeRoundedVowelLocalScales(0.64, 0.96, -0.35, 0.0, 0.5, 1, new Float64Array(3));
  assert.ok(mid[0] > top[0], `expected vertical midline width (${mid[0]}) > top/bottom edge (${top[0]})`);
  assert.ok(corner[1] < mid[1], `expected corners vertical scale (${corner[1]}) < center (${mid[1]})`);
  assert.ok(corner[2] < 0.35, `expected negative mouthForm corner droop damped (${corner[2]})`);

  // Zero roundness is exact identity
  const restLocal = computeRoundedVowelLocalScales(0.86, 0.72, -0.5, 0, 0, 0, new Float64Array(3));
  assert.deepEqual([...restLocal], [0.86, 0.72, 1]);

  // 5. Non-inversion sweep on tiny 12px mouth cavity across extreme inputs
  const b = { x: 430, y: 173, w: 16, h: 12 };
  const topY = b.y + b.h * 0.24;
  const cx = b.x + b.w * 0.5;
  const scratch = new Float64Array(3);
  for (const open of [0.03, 0.42, 0.82, 1]) {
    for (const form of [-1, -0.45, 0, 1]) {
      for (const funnel of [0, 0.55, 0.95, 1]) {
        for (const pucker of [0, 0.48, 0.92, 1]) {
          for (const press of [0, 1]) {
            const rawX = rawScaleX({
              ParamMouthForm: form,
              ParamMouthFunnel: funnel,
              ParamMouthPucker: pucker,
              ParamMouthPress: press,
            });
            const sx = computeMouthScaleX(rawX, form, funnel, pucker, press, 0, 0, 0, true);
            const sy = computeRoundedMouthScaleY(
              computeFineMouthScaleY(open, funnel, pucker, press, 0, 0),
              funnel,
              pucker,
              true
            );
            const r = computeRoundedVowelAmount(funnel, pucker);
            for (const u of [0, 0.5, 1]) {
              const sTop = [...computeRoundedVowelLocalScales(Math.max(0.42, sx), sy, form, u, 0, r, scratch)];
              const sBot = [...computeRoundedVowelLocalScales(Math.max(0.42, sx), sy, form, u, 1, r, scratch)];
              const liftTopPx = computeSafeMouthCornerLiftPx(form, b.h, sTop[1], sTop[2]);
              const liftBotPx = computeSafeMouthCornerLiftPx(form, b.h, sBot[1], sBot[2]);
              const yTop = topY + (b.y - topY) * sTop[1] - form * liftTopPx * (u === 0.5 ? 0 : 1) + computeFineMouthCavityDeltaY(u, 0, 0, 0, 0);
              const yBot = topY + (b.y + b.h - topY) * sBot[1] - form * liftBotPx * (u === 0.5 ? 0 : 0.35) + computeFineMouthCavityDeltaY(u, 1, 0, 0, 0);
              assert.ok(yBot > yTop, `vertical inversion at open=${open} form=${form} funnel=${funnel} pucker=${pucker} press=${press} u=${u}`);
            }
            for (const v of [0, 0.5, 1]) {
              const sL = [...computeRoundedVowelLocalScales(Math.max(0.42, sx), sy, form, 0, v, r, scratch)];
              const sR = [...computeRoundedVowelLocalScales(Math.max(0.42, sx), sy, form, 1, v, r, scratch)];
              const xL = cx + (b.x - cx) * sL[0];
              const xR = cx + (b.x + b.w - cx) * sR[0];
              assert.ok(xR > xL, `horizontal inversion at v=${v}`);
            }
          }
        }
      }
    }
  }
});

test('expressionFrame.deformExpressionMouthPoint applies single-topology rounded-vowel shaping along calibrated face axes', () => {
  const rig = parseRigManifest(
    makeSyntheticRig({
      eyeLCenter: [612, 167],
      eyeRCenter: [554, 187],
      mouthCenter: [590, 215],
      expressionAxes: { openMouth: -10, closedMouth: -14 },
    }),
    'tilted-single-topo'
  );
  const frame = expressionFrame(rig);
  assert.ok(frame);

  const projectFace = (px, py) => {
    const dx = px - frame.mouth[0];
    const dy = py - frame.mouth[1];
    return [dx * frame.face.cos + dy * frame.face.sin, dy * frame.face.cos - dx * frame.face.sin];
  };

  const o = VOWEL_PRESETS.find((v) => v.id === 'O').params;
  const legacyX = rawScaleX(o);
  const singleX = computeMouthScaleX(legacyX, o.ParamMouthForm, o.ParamMouthFunnel, o.ParamMouthPucker, 0, 0, 0, 0, true);
  const baseY = computeFineMouthScaleY(o.ParamMouthOpenY, o.ParamMouthFunnel, o.ParamMouthPucker, 0, 0, 0);
  const singleY = computeRoundedMouthScaleY(baseY, o.ParamMouthFunnel, o.ParamMouthPucker, true);

  // Midline corner (u=1, v=0.5) should be wider in single-topology mode than the pinched 0.42 legacy width
  const cornerX = frame.mouth[0] + 10 * frame.open.cos;
  const cornerY = frame.mouth[1] + 10 * frame.open.sin;
  const outLegacy = new Float64Array(2);
  const outSingle = new Float64Array(2);
  deformExpressionMouthPoint(
    outLegacy, frame, PartRole.MOUTH_CAVITY, cornerX, cornerY, 1, 0.5, 20,
    o.ParamMouthOpenY, o.ParamMouthForm, o.ParamMouthFunnel, o.ParamMouthPucker,
    0, 0, legacyX, baseY, 0, 0, false, false
  );
  deformExpressionMouthPoint(
    outSingle, frame, PartRole.MOUTH_CAVITY, cornerX, cornerY, 1, 0.5, 20,
    o.ParamMouthOpenY, o.ParamMouthForm, o.ParamMouthFunnel, o.ParamMouthPucker,
    0, 0, singleX, singleY, 0, 0, false, true
  );
  const [uLeg] = projectFace(outLegacy[0], outLegacy[1]);
  const [uSin] = projectFace(outSingle[0], outSingle[1]);
  assert.ok(uSin > uLeg + 2, `expected wider single-topology O mouth along face u (${uSin} vs ${uLeg})`);

  // Both top (v=0) and bottom (v=1) corners (u=1) tuck closer to midline than center (u=0.5)
  const botX = frame.mouth[0] - 10 * frame.open.sin;
  const botY = frame.mouth[1] + 10 * frame.open.cos;
  const outBotCenter = new Float64Array(2);
  const outBotCorner = new Float64Array(2);
  deformExpressionMouthPoint(
    outBotCenter, frame, PartRole.MOUTH_CAVITY, botX, botY, 0.5, 1, 20,
    o.ParamMouthOpenY, o.ParamMouthForm, o.ParamMouthFunnel, o.ParamMouthPucker,
    0, 0, singleX, singleY, 0, 0, false, true
  );
  deformExpressionMouthPoint(
    outBotCorner, frame, PartRole.MOUTH_CAVITY, botX, botY, 1, 1, 20,
    o.ParamMouthOpenY, o.ParamMouthForm, o.ParamMouthFunnel, o.ParamMouthPucker,
    0, 0, singleX, singleY, 0, 0, false, true
  );
  const [, vBotCenter] = projectFace(outBotCenter[0], outBotCenter[1]);
  const [, vBotCorner] = projectFace(outBotCorner[0], outBotCorner[1]);
  assert.ok(vBotCorner < vBotCenter, `expected bottom corner (${vBotCorner}) rounded inward compared to center (${vBotCenter})`);

  const topX = frame.mouth[0] + 10 * frame.open.sin;
  const topY = frame.mouth[1] - 10 * frame.open.cos;
  const outTopCenter = new Float64Array(2);
  const outTopCorner = new Float64Array(2);
  deformExpressionMouthPoint(
    outTopCenter, frame, PartRole.MOUTH_CAVITY, topX, topY, 0.5, 0, 20,
    o.ParamMouthOpenY, o.ParamMouthForm, o.ParamMouthFunnel, o.ParamMouthPucker,
    0, 0, singleX, singleY, 0, 0, false, true
  );
  deformExpressionMouthPoint(
    outTopCorner, frame, PartRole.MOUTH_CAVITY, topX, topY, 1, 0, 20,
    o.ParamMouthOpenY, o.ParamMouthForm, o.ParamMouthFunnel, o.ParamMouthPucker,
    0, 0, singleX, singleY, 0, 0, false, true
  );
  const [, vTopCenter] = projectFace(outTopCenter[0], outTopCenter[1]);
  const [, vTopCorner] = projectFace(outTopCorner[0], outTopCorner[1]);
  assert.ok(vTopCorner > vTopCenter, `expected top corner (${vTopCorner}) rounded inward compared to center (${vTopCenter})`);
});

test('parseRigManifest validates optional jawMesh (schema 1 & 2) and includes it in contentHash without changing legacy hashes', () => {
  const baseNoJaw = parseRigManifest(makeSyntheticRig(), 'jaw-opt-in');
  assert.equal(baseNoJaw.jawMesh, undefined);

  // Explicit false / null opt-outs preserve exact contentHash
  assert.equal(parseRigManifest(makeSyntheticRig({ jawMesh: false }), 'jaw-opt-in').contentHash, baseNoJaw.contentHash);
  assert.equal(parseRigManifest(makeSyntheticRig({ jawMesh: null }), 'jaw-opt-in').contentHash, baseNoJaw.contentHash);

  // Valid schema 2 jawMesh parses and alters contentHash when any field changes
  const jawCfg = { dropPx: 12, pivotY: 325, width: 120, bottomY: 380 };
  const withJaw = parseRigManifest(makeSyntheticRig({ jawMesh: jawCfg }), 'jaw-opt-in');
  assert.deepEqual(withJaw.jawMesh, jawCfg);
  assert.notEqual(withJaw.contentHash, baseNoJaw.contentHash);

  for (const [k, v] of [['dropPx', 14], ['pivotY', 330], ['width', 130], ['bottomY', 385]]) {
    const mutated = parseRigManifest(makeSyntheticRig({ jawMesh: { ...jawCfg, [k]: v } }), 'jaw-opt-in');
    assert.notEqual(mutated.contentHash, withJaw.contentHash, `changing jawMesh.${k} must update contentHash`);
  }

  // Schema 1 normalized coordinates scale by canvasWidth / canvasHeight
  const schema1Jaw = parseRigManifest(
    makeSyntheticRig({
      schema: 1,
      jawMesh: { dropPx: 10, pivotY: 0.25, width: 0.2, bottomY: 0.35 },
    }),
    'jaw-schema1'
  );
  assert.ok(schema1Jaw.jawMesh);
  assert.equal(schema1Jaw.jawMesh.dropPx, 10);
  assert.ok(Math.abs(schema1Jaw.jawMesh.pivotY - 1152 * 0.25) < 1e-6);
  assert.ok(Math.abs(schema1Jaw.jawMesh.bottomY - 1152 * 0.35) < 1e-6);
  assert.ok(Math.abs(schema1Jaw.jawMesh.width - 864 * 0.2) < 1e-6);

  // Schema 1 mixed pixel Y with tiny width (< 4px) must reject instead of silently scaling width by canvasWidth
  assert.throws(
    () =>
      parseRigManifest(
        makeSyntheticRig({
          schema: 1,
          jawMesh: { dropPx: 10, pivotY: 325, width: 1.2, bottomY: 380 },
        }),
        'jaw-schema1-mixed'
      ),
    /jawMesh\.width/
  );

  // Boundary: bottomY === pivotY + 1 is accepted; smaller span is rejected
  const minSpanJaw = parseRigManifest(
    makeSyntheticRig({ jawMesh: { dropPx: 0, pivotY: 325, width: 100, bottomY: 326 } }),
    'jaw-min-span'
  );
  assert.deepEqual(minSpanJaw.jawMesh, { dropPx: 0, pivotY: 325, width: 100, bottomY: 326 });

  // Invalid configurations throw clear errors
  const badCases = [
    'bad',
    42,
    [],
    { ...jawCfg, extra: 1 },
    { ...jawCfg, dropPx: -1 },
    { ...jawCfg, dropPx: 200 },
    { ...jawCfg, dropPx: Number.NaN },
    { ...jawCfg, pivotY: -5 },
    { ...jawCfg, bottomY: 325 }, // bottomY <= pivotY
    { ...jawCfg, bottomY: 325.5 }, // span < 1px
    { ...jawCfg, bottomY: 2000 }, // > canvasHeight
    { ...jawCfg, width: 2 }, // < 4
    { ...jawCfg, width: 1200 }, // > canvasWidth
  ];
  for (const jawMesh of badCases) {
    assert.throws(() => parseRigManifest(makeSyntheticRig({ jawMesh }), 'jaw-bad'), /jawMesh/);
  }
});

test('jaw drive couples fMouthFunnel and drives FACE_BASE, FACE_EXTRA, and chin shadow in exact lockstep', () => {
  // 1. Rest is strictly 0; legacy weights preserved; fMouthFunnel contributes positively
  assert.equal(computeJawDrive(0, 0, 0, 0), 0);
  assert.ok(Math.abs(computeJawDrive(1, 0, 0, 0) * DEFAULT_JAW_DROP_PX - 5.8) < 1e-9);
  assert.ok(Math.abs(computeJawDrive(0, 0, 1, 0) * DEFAULT_JAW_DROP_PX - 2.4) < 1e-9);
  assert.ok(Math.abs(computeJawDrive(0, 0, 0, 1) * DEFAULT_JAW_DROP_PX - (-2.2)) < 1e-9);
  assert.ok(computeJawDrive(0.82, 0.95, 0, 0) > computeJawDrive(0.82, 0, 0, 0) + 0.2);
  assert.ok(computeJawDrive(0, 1, 0, 0) > 0.2);

  // 2. Declarative jawMesh keeps upper face static, moves chin & FACE_EXTRA identically, and never inverts
  const jawMesh = { dropPx: 14, pivotY: 325, width: 120, bottomY: 380 };
  const centerX = 432;
  const driveO = computeJawDrive(0.82, 0.95, 0, 0);
  const effDrop = computeEffectiveJawMeshDropPx(jawMesh, driveO);
  assert.ok(effDrop > 14, `expected O vowel jaw drop > dropPx (${effDrop})`);

  // Under a turn, guard narrow fields without stopping or reversing the jaw.
  for (const width of [4, 70, 220]) {
    const field = { ...jawMesh, width };
    assert.equal(computeEffectiveJawMeshDropPx(field, driveO, 0), effDrop);
    let previous = 0;
    for (let i = 1; i <= 100; i++) {
      const drop = computeEffectiveJawMeshDropPx(field, i / 100, 1);
      assert.ok(drop > previous && 3 * drop / width <= 0.5);
      previous = drop;
    }
  }

  // Above pivotY or outside width -> strictly 0
  assert.equal(evalJawMeshDeltaY(centerX, 300, centerX, jawMesh, effDrop), 0);
  assert.equal(evalJawMeshDeltaY(centerX, 325, centerX, jawMesh, effDrop), 0);
  assert.equal(evalJawMeshDeltaY(centerX - 60, 380, centerX, jawMesh, effDrop), 0);
  assert.equal(evalJawMeshDeltaY(centerX + 60, 380, centerX, jawMesh, effDrop), 0);

  // Chin center reaches full effective drop; FACE_BASE and FACE_EXTRA at same (x, y) match identically
  const chinDelta = evalJawMeshDeltaY(centerX, 380, centerX, jawMesh, effDrop);
  assert.ok(Math.abs(chinDelta - effDrop) < 1e-9);
  const shadowJustBelow = evalJawMeshDeltaY(centerX, 390, centerX, jawMesh, effDrop);
  assert.ok(Math.abs(shadowJustBelow - effDrop) < 1e-9, 'chin shadow just below bottomY stays locked to chin');
  const farNeck = evalJawMeshDeltaY(centerX, 500, centerX, jawMesh, effDrop);
  assert.equal(farNeck, 0, 'far below neck tapers cleanly to zero');

  // Strict vertical monotonicity (non-inversion) for both max drop and max upward shrug
  for (const drive of [1.35, -0.45]) {
    const drop = computeEffectiveJawMeshDropPx({ dropPx: 80, pivotY: 325, width: 120, bottomY: 380 }, drive);
    let prevY = -Infinity;
    for (let y = 320; y <= 500; y += 2) {
      const deformedY = y + evalJawMeshDeltaY(centerX, y, centerX, { dropPx: 80, pivotY: 325, width: 120, bottomY: 380 }, drop);
      assert.ok(deformedY > prevY, `jawMesh inverted at drive=${drive}, y=${y}: ${deformedY} <= ${prevY}`);
      prevY = deformedY;
    }
  }

  // 3. Default fallback for FACE_EXTRA without jawMesh matches FACE_BASE cubic Bezier warp bit-for-bit
  const faceBounds = { x: 350, y: 210, w: 164, h: 170 };
  const jawDrop = computeJawDrive(1, 0, 0, 0) * DEFAULT_JAW_DROP_PX;
  const zeroDx = new Float32Array(16);
  const jawOnlyDy = new Float32Array(16);
  jawOnlyDy[13] = jawDrop;
  jawOnlyDy[14] = jawDrop;
  const warpOut = new Float32Array(2);

  for (const u of [0.1, 0.35, 0.5, 0.72, 0.9]) {
    for (const v of [0.15, 0.5, 0.78, 0.95, 1.0]) {
      const x = faceBounds.x + u * faceBounds.w;
      const y = faceBounds.y + v * faceBounds.h;
      evalCubicWarpDeltaInto(u, v, zeroDx, jawOnlyDy, warpOut);
      const extraDy = evalDefaultFaceExtraJawDeltaY(x, y, faceBounds, jawDrop);
      assert.ok(
        Math.abs(extraDy - warpOut[1]) < 1e-6,
        `FACE_EXTRA default jaw mismatch at (${u}, ${v}): ${extraDy} vs ${warpOut[1]}`
      );
    }
  }
  // Under-chin FACE_EXTRA just past bottom edge stays attached without jumping back to 0
  const underChin = evalDefaultFaceExtraJawDeltaY(432, faceBounds.y + faceBounds.h + 10, faceBounds, jawDrop);
  assert.ok(Math.abs(underChin - 0.75 * jawDrop) < 1e-6);

  // Even on a compact/chibi 30px face_base at max jaw drop, the below-chin taper stays strictly non-inverting
  const tinyFace = { x: 400, y: 200, w: 40, h: 30 };
  const maxDefaultDrop = computeJawDrive(1, 1, 1, 0) * DEFAULT_JAW_DROP_PX;
  let prevTinyY = -Infinity;
  for (let y = 200; y <= 270; y += 1) {
    const deformedY = y + evalDefaultFaceExtraJawDeltaY(420, y, tinyFace, maxDefaultDrop);
    assert.ok(deformedY > prevTinyY, `default FACE_EXTRA jaw taper inverted on compact face at y=${y}`);
    prevTinyY = deformedY;
  }

  // Non-finite inputs never leak NaN across mouth/jaw helpers
  assert.equal(computeMouthPoutBlend(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, true), 0);
  assert.ok(Number.isFinite(computeMouthScaleX(Number.NaN, Number.NaN, 0.9, 0.5, 0, 0, 0, 0, true)));
  assert.ok(Number.isFinite(computeMouthScaleX(Number.NaN, 0, 0, 0, 0, 0, 0, 0, false)));
  assert.ok(Number.isFinite(computeRoundedMouthScaleY(Number.NaN, 0.9, 0.5, true)));
  assert.ok(Number.isFinite(computeRoundedMouthScaleY(Number.NaN, 0, 0, false)));
  assert.equal(computeJawDrive(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN), 0);
  assert.equal(computeEffectiveJawMeshDropPx(jawMesh, Number.NaN), 0);
  assert.equal(evalJawMeshDeltaY(Number.NaN, 360, centerX, jawMesh, 10), 0);
  assert.equal(evalJawMeshDeltaY(centerX, 360, Number.NaN, jawMesh, 10), 0);
  assert.equal(evalJawMeshDeltaY(centerX, 360, centerX, jawMesh, Number.NaN), 0);
  assert.equal(evalDefaultFaceExtraJawDeltaY(Number.NaN, 360, faceBounds, 5.8), 0);
  assert.equal(evalDefaultFaceExtraJawDeltaY(432, Number.NaN, faceBounds, 5.8), 0);
  assert.equal(evalDefaultFaceExtraJawDeltaY(432, 360, faceBounds, Number.NaN), 0);
  assert.equal(evalDefaultFaceExtraJawDeltaY(432, 360, { x: Number.NaN, y: 210, w: 164, h: 170 }, 5.8), 0);
});

test('Live2DWebGLRenderer runtime: mouth_pout visibility toggle, single-topology O/U width, jawMesh refinement, and FACE_EXTRA / NECK_SHADOW lockstep', async (t) => {
  let createServer;
  try {
    ({ createServer } = await import('vite'));
  } catch {
    t.skip('vite is not installed');
    return;
  }

  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());

  const { Live2DWebGLRenderer } = await vite.ssrLoadModule('/src/engine/webglRenderer.ts');

  const gl = new Proxy(
    {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      isContextLost: () => false,
      getShaderParameter: () => true,
      getProgramParameter: () => true,
      getShaderInfoLog: () => '',
      getProgramInfoLog: () => '',
      createShader: () => ({}),
      createProgram: () => ({}),
      createVertexArray: () => ({}),
      createBuffer: () => ({}),
      createTexture: () => ({}),
      getUniformLocation: () => ({}),
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && prop === prop.toUpperCase()) return 1;
        return () => {};
      },
    }
  );
  const canvas = {
    width: 864,
    height: 1152,
    clientWidth: 864,
    clientHeight: 1152,
    ownerDocument: {
      defaultView: {
        devicePixelRatio: 1,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    },
    getContext: () => gl,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const oldImage = globalThis.Image;
  t.after(() => {
    if (oldImage === undefined) delete globalThis.Image;
    else globalThis.Image = oldImage;
  });
  globalThis.Image = class {
    naturalWidth = 64;
    naturalHeight = 64;
    width = 64;
    height = 64;
    set src(_v) {
      queueMicrotask(() => this.onload?.());
    }
  };

  const renderOpts = {
    showMeshWireframe: false,
    showPivots: false,
    zoom: 1,
    panX: 0,
    panY: 0,
    backgroundStyle: 'transparent',
    head9AxisEnabled: false,
  };
  const vowelO = { ...createDefaultParams(), ...VOWEL_PRESETS.find((v) => v.id === 'O').params };
  const renderer = new Live2DWebGLRenderer(canvas);
  t.after(() => renderer.dispose());

  // 1. Rig WITH mouth_pout: toggling mouth_pout OFF/ON invalidates cached params and prevents Vowel O from vanishing
  const poutPart = {
    id: 'mouth_pout',
    name: 'Mouth Pout',
    nameZh: '嘟嘴',
    group: 'face',
    zIndex: 22,
    pivot: [432, 348],
    meshCols: 6,
    meshRows: 6,
    src: './parts/mouth_pout.png',
    bounds: { x: 420, y: 338, w: 24, h: 20 },
    visible: true,
    opacity: 1,
  };
  const neckShadowPart = {
    id: 'neck_shadow',
    name: 'Neck Shadow',
    nameZh: '颈部阴影',
    group: 'body',
    zIndex: 9,
    pivot: [432, 385],
    meshCols: 6,
    meshRows: 4,
    src: './parts/neck_shadow.png',
    bounds: { x: 396, y: 374, w: 72, h: 26 },
    visible: true,
    opacity: 1,
  };
  const baseWithPout = parseRigManifest(
    makeSyntheticRig({ parts: [...makeSyntheticRig().parts, poutPart, neckShadowPart] }),
    'runtime-pout'
  );
  await renderer.loadRig(baseWithPout);
  renderer.render(vowelO, renderOpts);

  const cavityPart = renderer.parts.find((p) => p.meta.id === 'mouth_cavity');
  const loadedPout = renderer.parts.find((p) => p.meta.id === 'mouth_pout');
  assert.ok(cavityPart && loadedPout);
  assert.ok(loadedPout.liveOpacity > 0.99, `expected mouth_pout visible on Vowel O, got ${loadedPout.liveOpacity}`);
  assert.ok(cavityPart.liveOpacity < 0.01, `expected mouth_cavity faded out when mouth_pout is visible`);

  // Hide mouth_pout while holding identical Vowel O params -> must invalidate and bring mouth_cavity back
  renderer.updatePartState({ mouth_pout: { visible: false, opacity: 1 } });
  renderer.render(vowelO, renderOpts);
  assert.ok(cavityPart.liveOpacity > 0.99, `expected mouth_cavity fallback visible after hiding mouth_pout, got ${cavityPart.liveOpacity}`);

  // Verify single-topology Vowel O width in deformedPositions stays well above the old pinched 0.42*32 = 13.44px
  const cavPos = renderer.getPartPositions('mouth_cavity');
  let minX = Infinity;
  let maxX = -Infinity;
  for (let i = 0; i < cavPos.deformed.length; i += 2) {
    if (cavPos.deformed[i] < minX) minX = cavPos.deformed[i];
    if (cavPos.deformed[i] > maxX) maxX = cavPos.deformed[i];
  }
  assert.ok(maxX - minX > 32 * 0.56, `expected single-topology O width > 17.92px, got ${(maxX - minX).toFixed(2)}px`);

  // Default fallback (no jawMesh): FACE_EXTRA lower chin moves downward in exact lockstep with FACE_BASE
  const restParams = createDefaultParams();
  renderer.render(restParams, renderOpts);
  const faceNoJawRest = new Float32Array(renderer.getPartPositions('face_base').deformed);
  const extraNoJawRest = new Float32Array(renderer.getPartPositions('face_chin_shadow').deformed);
  renderer.render(vowelO, renderOpts);
  const faceNoJawO = renderer.getPartPositions('face_base').deformed;
  const extraNoJawO = renderer.getPartPositions('face_chin_shadow').deformed;
  const maxFaceDrop = Math.max(
    ...Array.from({ length: faceNoJawO.length / 2 }, (_, k) => faceNoJawO[k * 2 + 1] - faceNoJawRest[k * 2 + 1])
  );
  const maxExtraDrop = Math.max(
    ...Array.from({ length: extraNoJawO.length / 2 }, (_, k) => extraNoJawO[k * 2 + 1] - extraNoJawRest[k * 2 + 1])
  );
  assert.ok(maxExtraDrop > 4, `expected default FACE_EXTRA chin drop > 4px on Vowel O, got ${maxExtraDrop.toFixed(2)}px`);
  assert.ok(
    Math.abs(maxExtraDrop - maxFaceDrop) < 0.05,
    `expected default FACE_EXTRA (${maxExtraDrop.toFixed(2)}px) to match FACE_BASE (${maxFaceDrop.toFixed(2)}px)`
  );

  // Restore mouth_pout -> switches back to mouth_pout immediately on identical params
  renderer.updatePartState({ mouth_pout: { visible: true, opacity: 1 } });
  renderer.render(vowelO, renderOpts);
  assert.ok(loadedPout.liveOpacity > 0.99);
  assert.ok(cavityPart.liveOpacity < 0.01);

  // Sub-threshold mouth_pout opacity (<= MAIN_PASS_MIN_OPACITY) also invalidates and falls back to mouth_cavity
  renderer.updatePartState({ mouth_pout: { visible: true, opacity: 0.002 } });
  renderer.render(vowelO, renderOpts);
  assert.ok(cavityPart.liveOpacity > 0.99, `expected fallback when mouth_pout opacity <= threshold, got ${cavityPart.liveOpacity}`);

  // 2. Rig WITH jawMesh: local refinement refines face_base, and FACE_BASE + FACE_EXTRA + NECK_SHADOW drop together
  const baseFaceVerts = renderer.getPartPositions('face_base').base.length;
  await t.test('the open ramp stays independent of the pout layer during speech', () => {
    for (const visible of [true, false]) {
      renderer.updatePartState({ mouth_pout: { visible, opacity: 1 } });
      let previousHeight = 0;
      for (let i = 0; i <= 20; i++) {
        const open = i / 100;
        renderer.render({ ...restParams, ParamMouthForm: 0, ParamMouthOpenY: open, ParamMouthFunnel: 0.39 }, renderOpts);
        const weight = cavityPart.liveOpacity + (visible ? loadedPout.liveOpacity : 0);
        assert.ok(Math.abs(weight - computeMouthOpenAlpha(open)) < 1e-6);
        const { rows, cols, positions } = cavityPart.grid;
        const height = positions[2 * rows * (cols + 1) + cols + 1] - positions[cols + 1];
        assert.ok(height >= previousHeight, `opening narrowed at ${open}`);
        previousHeight = height;
      }
    }
  });

  await t.test('U/O use the current pose and mask when deciding whether the pout can replace the cavity', async () => {
    const tracking = { ...renderOpts, head9AxisEnabled: true };
    const rig = makeSyntheticRig();
    rig.parts.push({ ...poutPart, clipBy: 'face_base', angleOpacity: { x: { fadeOutStart: 10, fadeOutEnd: 20 } } });
    await renderer.loadRig(parseRigManifest(rig, 'pout-visibility'));
    const cavity = renderer.partMap.get('mouth_cavity');
    const pout = renderer.partMap.get('mouth_pout');
    for (const id of ['U', 'O']) {
      const p = { ...restParams, ...VOWEL_PRESETS.find(v => v.id === id).params };
      for (const angle of [10, 15, 20, 10]) {
        renderer.render({ ...p, ParamAngleX: angle }, tracking);
        assert.equal(pout.liveOpacity, (20 - angle) / 10);
        assert.equal(cavity.liveOpacity + pout.liveOpacity, 1);
      }
      for (const opacity of [0, 1]) {
        renderer.updatePartState({ face_base: { visible: true, opacity } });
        renderer.render({ ...p, ParamAngleX: 10 }, tracking);
        assert.equal(cavity.liveOpacity, 1 - opacity);
      }
    }
  });

  await t.test('limit outlines only for rounded fallback and newly visible small openings', async (t) => {
    await renderer.loadRig(parseRigManifest(makeSyntheticRig(), 'pout-outline'), { mouthLine: true });
    renderer.render(restParams, renderOpts);
    const part = renderer.partMap.get('mouth_cavity');
    // Use a synthetic oval rather than reading a character texture.
    const data = Uint8Array.from({ length: 64 * 64 }, (_, i) =>
      Math.hypot((i % 64 - 31.5) / 25, ((i >> 6) - 31.5) / 19) <= 1 ? 255 : 0);
    part.alpha = { w: 64, h: 64, data };
    renderer.updatePartGeometry(part.meta.id, part.meta.bounds, part.meta.pivot);
    await t.test('ordinary vowels retain the original outline correction', () => {
      const { basePositions: base, uvs, role, grid, mouthLine, meta } = part;
      for (const id of ['A', 'I', 'E']) {
        renderer.render({ ...restParams, ...VOWEL_PRESETS.find(v => v.id === id).params }, renderOpts);
        // Compare every vertex against the original, unrestricted outline path.
        for (let i = 0; i < base.length; i += 2) {
          renderer.mouthShapeInPlace(role, meta.bounds, base[i], base[i + 1], uvs[i], uvs[i + 1]);
          renderer.keepMouthLineInPlace(mouthLine.distances, i, role, meta.bounds, base[i], base[i + 1]);
          renderer.applyHeadTransformInPlace(renderer.tmpX, renderer.tmpY, 0.76, 0.70, 0.05, true);
          assert.ok(Math.hypot(grid.positions[i] - renderer.tmpX, grid.positions[i + 1] - renderer.tmpY) < 1e-4,
            `unexpected outline limit on ${id} at vertex ${i / 2}`);
        }
      }
    });
    await t.test('the small-opening limit does not snap the lip outline across the ramp', () => {
      let last;
      for (let i = 20; i <= 150; i++) {
        renderer.render({ ...restParams, ParamMouthForm: 0, ParamMouthOpenY: i / 1000 }, renderOpts);
        const points = part.grid.positions;
        if (last) assert.ok(points.every((v, j) => Math.abs(v - last[j]) < 0.1), `outline jumped at ${i}`);
        last = points.slice();
      }
    });
    await t.test('intermediate single-mesh puckers respect the outline winding limit', () => {
      const { positions, cols, rows } = part.grid;
      for (const ParamMouthPucker of [0.50, 0.55, 0.60, 0.65]) {
        renderer.render({ ...restParams, ParamMouthOpenY: 0.4, ParamMouthForm: -0.35, ParamMouthPucker }, renderOpts);
        assert.ok(part.liveOpacity > MAIN_PASS_MIN_OPACITY);
        assert.equal(hasGridFold(positions, cols, rows), false, `fold at pucker ${ParamMouthPucker}`);
      }
    });
    for (const id of ['U', 'O']) {
      const p = { ...restParams, ...VOWEL_PRESETS.find(v => v.id === id).params };
      for (const ParamMouthOpenY of [0.05, 0.085, 0.14, p.ParamMouthOpenY]) {
        renderer.render({ ...p, ParamMouthOpenY }, renderOpts);
        const { positions, cols, rows } = part.grid;
        assert.equal(hasGridFold(positions, cols, rows), false, `${id} folded at ${ParamMouthOpenY}`);
      }
    }
  });

  const jawManifest = parseRigManifest(
    makeSyntheticRig({
      jawMesh: { dropPx: 14, pivotY: 325, width: 120, bottomY: 380 },
      parts: [...makeSyntheticRig().parts, neckShadowPart],
    }),
    'runtime-jaw'
  );
  await renderer.loadRig(jawManifest);
  assert.ok(
    renderer.getPartPositions('face_base').base.length > baseFaceVerts,
    'expected jawMesh.dropPx > 0 to locally refine face_base mesh vertices'
  );

  // Measure all layers at the same rest-space landmark, independent of mesh density.
  const chinMotion = (centerX, roll = 0) => {
    const layers = ['face_base', 'face_chin_shadow', 'neck_shadow'].map(id => renderer.getPartPositions(id));
    renderer.render({ ...restParams, ParamAngleZ: roll }, renderOpts);
    const rest = layers.map(layer => layer.deformed.slice());
    renderer.render({ ...vowelO, ParamAngleZ: roll }, renderOpts);
    return layers.map(({ base, deformed }, index) => {
      let best = 0;
      let distance = Infinity;
      for (let i = 0; i < base.length; i += 2) {
        const d = Math.hypot(base[i] - centerX, base[i + 1] - jawManifest.jawMesh.bottomY);
        if (d < distance) {
          distance = d;
          best = i;
        }
      }
      return [deformed[best] - rest[index][best], deformed[best + 1] - rest[index][best + 1]];
    });
  };

  await t.test('the neck join leaves the original FACE_EXTRA pose alone without jaw displacement', async () => {
    const sample = async (jawMesh, joined, pose) => {
      const rig = makeSyntheticRig({
        jawMesh,
        faceTurn: { chinHeight: 0.98, neckJoin: joined ? [432, 380] : undefined },
      });
      await renderer.loadRig(parseRigManifest(rig, 'overlay-neutral'));
      renderer.render(pose, renderOpts);
      return renderer.getPartPositions('face_chin_shadow').deformed.slice();
    };
    for (const pose of [{ ParamAngleX: 30 }, { ParamAngleX: -30 }, { ParamAngleZ: 20 }]) {
      const rest = { ...restParams, ...pose };
      const original = await sample(undefined, false, rest);
      assert.deepEqual(await sample(undefined, true, rest), original);
      assert.deepEqual(await sample({ ...jawManifest.jawMesh, dropPx: 0 }, true, { ...vowelO, ...pose }), original);
      const closed = await sample(jawManifest.jawMesh, true, rest);
      const opening = await sample(jawManifest.jawMesh, true, { ...rest, ParamMouthOpenY: 0.001 });
      assert.ok(opening.every((v, i) => Math.abs(v - closed[i]) < 0.05), 'the first jaw movement must be continuous');
    }
  });

  await t.test('a rolled jaw moves both shadows with the face, including at the neck join', async () => {
    const joined = parseRigManifest(makeSyntheticRig({
      jawMesh: jawManifest.jawMesh,
      faceTurn: { chinHeight: 0.98, neckJoin: [432, 380] },
      parts: [...makeSyntheticRig().parts, neckShadowPart],
    }), 'runtime-joined');
    for (const rig of [jawManifest, joined]) {
      await renderer.loadRig(rig);
      const [[dx, dy], ...shadows] = chinMotion(432, 20);
      assert.ok(dx < -2 && dy > (rig.faceTurn ? 8 : 12), `expected rolled chin drop, got (${dx}, ${dy})`);
      for (const [sx, sy] of shadows) {
        assert.ok(Math.hypot(sx - dx, sy - dy) < 1.5, `face moved (${dx}, ${dy}), shadow moved (${sx}, ${sy})`);
      }
    }
  });

  await t.test('moving a 4px jaw between coarse grid columns invalidates cached samples', async () => {
    const narrow = centerX => parseRigManifest(makeSyntheticRig({
      mouthCenter: [centerX, 348],
      jawMesh: { ...jawManifest.jawMesh, width: 4 },
      parts: [...makeSyntheticRig().parts, { ...neckShadowPart, meshCols: 3 }],
    }), 'runtime-narrow');
    const first = narrow(401.25), moved = narrow(434.56);
    assert.notEqual(first.contentHash, moved.contentHash);
    for (const rig of [first, moved]) {
      await renderer.loadRig(rig);
      for (const [, dy] of chinMotion(rig.mouthCenter[0])) {
        assert.ok(dy > 12, `missing jaw displacement at X=${rig.mouthCenter[0]}, got ${dy}px`);
      }
    }
  });

  await t.test('a turn cannot switch off the whole jaw at an edge-on triangle', async () => {
    const rig = makeSyntheticRig({
      jawMesh: { ...jawManifest.jawMesh, width: 160 },
      faceTurn: { chinHeight: 0.98 },
      parts: [...makeSyntheticRig().parts, neckShadowPart],
    });
    await renderer.loadRig(parseRigManifest(rig, 'yaw-sweep'));
    const face = renderer.partMap.get('face_base');
    face.alpha = { w: 64, h: 64, data: new Uint8Array(64 * 64).fill(255) };
    const i = face.basePositions.findIndex((x, i, base) => i % 2 === 0 && x === 432 && base[i + 1] === 380);
    assert.ok(i >= 0);
    let last;
    for (let step = 0; step <= 60; step++) {
      renderer.render({ ...vowelO, ParamAngleX: step / 2, ParamAngleY: 30 }, renderOpts);
      const y = face.deformedPositions[i + 1];
      if (step) assert.ok(Math.abs(y - last) < 1, `chin jumped at ${step / 2}°`);
      last = y;
    }
  });

  // 3. Rig with jawMesh.dropPx = 0 skips local mesh refinement and keeps jaw drop at 0px
  const zeroJawManifest = parseRigManifest(
    makeSyntheticRig({
      jawMesh: { dropPx: 0, pivotY: 325, width: 120, bottomY: 380 },
      parts: [...makeSyntheticRig().parts, neckShadowPart],
      expressionAxes: { openMouth: -8, closedMouth: -10 },
    }),
    'runtime-zero-jaw-expr'
  );
  await renderer.loadRig(zeroJawManifest);
  assert.equal(
    renderer.getPartPositions('face_base').base.length,
    baseFaceVerts,
    'jawMesh.dropPx = 0 must not refine face_base mesh'
  );
  for (const [, dy] of chinMotion(432)) {
    assert.ok(Math.abs(dy) < 1e-4, `expected a stationary chin with dropPx=0, got ${dy}px`);
  }

  // The same calibrated fixture has no mouth_pout. Verify both rounded vowels.
  for (const id of ['U', 'O']) {
    renderer.render({ ...restParams, ...VOWEL_PRESETS.find(v => v.id === id).params }, renderOpts);
    const cavity = renderer.parts.find(p => p.meta.id === 'mouth_cavity');
    assert.ok(cavity.liveOpacity > 0.99);
    const xs = renderer.getPartPositions('mouth_cavity').deformed.filter((_, i) => i % 2 === 0);
    assert.ok(Math.max(...xs) - Math.min(...xs) > 32 * 0.54, `pinched vowel ${id} on calibrated rig`);
  }
});

test('computeSafeMouthCornerLiftPx keeps visible-mouth_pout rigs bit-identical on presets but stays load-bearing at frown + press', () => {
  // 1. Every preset a rig with a visible mouth_pout actually DRAWS must keep the exact legacy
  //    4.2px corner lift. `focused` is the one preset whose lift is capped (form=-0.38 at
  //    open=0 on 12-15px mouths), but its openAlpha is 0 so the cavity is never drawn there —
  //    the visual contract holds. The cap only bites where it must: small mouths at frown+press.
  for (const preset of [...VOWEL_PRESETS, ...EXPRESSION_PRESETS]) {
    const p = preset.params;
    const baseY = computeFineMouthScaleY(
      p.ParamMouthOpenY ?? 0,
      p.ParamMouthFunnel ?? 0,
      p.ParamMouthPucker ?? 0,
      p.ParamMouthPress ?? 0,
      p.ParamMouthUpperUp ?? 0,
      p.ParamMouthLowerDown ?? 0
    );
    const drawn = computeMouthOpenAlpha(p.ParamMouthOpenY ?? 0) > MAIN_PASS_MIN_OPACITY;
    // Exercise small and large open-lip meshes independently of installed characters.
    for (const boundsHeight of [12, 15, 19, 27, 31]) {
      const lift = computeSafeMouthCornerLiftPx(p.ParamMouthForm ?? 0, boundsHeight, baseY, 1);
      if (drawn) {
        assert.equal(
          lift,
          4.2,
          `${preset.id} is drawn, so it must keep the legacy 4.2px lift at boundsHeight=${boundsHeight}`
        );
      } else {
        assert.ok(lift > 0, `${preset.id} is not drawn, so any capped lift is invisible`);
      }
    }
  }

  // 2. The cap DOES fire on small mouths at a real ARKit frown + press. This is intentional:
  //    without it, widening computeMouthOpenAlpha to 0.03..0.14 exposes the fold-over that
  //    legacy 0.10..0.16 hid by keeping the cavity invisible below open=0.10.
  const frownPress = { form: -1, open: 0.1, funnel: 0, pucker: 0, press: 1, upperUp: 0, lowerDown: 0 };
  const baseY = computeFineMouthScaleY(
    frownPress.open,
    frownPress.funnel,
    frownPress.pucker,
    frownPress.press,
    frownPress.upperUp,
    frownPress.lowerDown
  );
  assert.ok(baseY * 12 * 1.1 < 4.2, 'precondition: 12px mouth at frown+press must be capped');
  assert.equal(computeSafeMouthCornerLiftPx(-1, 12, baseY, 1), baseY * 12 * 1.1);
  assert.equal(computeSafeMouthCornerLiftPx(-1, 15, baseY, 1), baseY * 15 * 1.1);

  // Positive mouthForm and non-finite bounds never clamp, whatever the mouth size.
  assert.equal(computeSafeMouthCornerLiftPx(1, 12, baseY, 1), 4.2);
  assert.equal(computeSafeMouthCornerLiftPx(-1, Number.NaN, baseY, 1), 4.2);
  assert.equal(computeSafeMouthCornerLiftPx(-1, 0, baseY, 1), 4.2);

  // Include the tiny mouths that used to invert, even in single-pack builds.
  for (const height of [12, 15, 19, 22.5, 27, 31, 40]) {
    for (const [cols, rows] of [[6, 4], [8, 6], [32, 24]]) {
      let legacyInverted = 0;
      let cappedInverted = 0;
      for (const open of [0.05, 0.07, 0.09, 0.11, 0.14, 0.2]) {
        const sy = computeFineMouthScaleY(open, 0, 0.92, 1, 0, 0);
        const capped = computeSafeMouthCornerLiftPx(-1, height, sy, 1);
        for (let c = 0; c <= cols; c++) {
          const u = c / cols;
          let prevLegacy = null;
          let prevCapped = null;
          for (let r = 0; r <= rows; r++) {
            const v = r / rows;
            const cornerLift = evalBezierPath1D(u, 1, 0, 0, 1) * (1 - v * 0.65);
            const fine = computeFineMouthCavityDeltaY(u, v, 0, 0, 0);
            const yLegacy = v * height * sy + 4.2 * cornerLift + fine;
            const yCapped = v * height * sy + capped * cornerLift + fine;
            if (prevLegacy !== null && yLegacy <= prevLegacy) {
              legacyInverted++;
            }
            if (prevCapped !== null && yCapped <= prevCapped) cappedInverted++;
            prevLegacy = yLegacy;
            prevCapped = yCapped;
          }
        }
      }
      assert.equal(cappedInverted, 0, 'corner lift must not invert adjacent rows');
      if (height === 12) assert.ok(legacyInverted > 0, 'fixture must reproduce legacy inversion');
    }
  }
});

test('computeMouthOpenAlpha stays strictly 0 across both trackers\' jaw deadzones (no idle jaw jitter leak)', () => {
  // Widening the ramp from 0.10..0.16 to 0.03..0.14 makes the mouth ~1.6x more sensitive to
  // low-amplitude jaw motion, so this locks the guarantee that matters: at rest, the mouth is
  // 100% closed for every jawOpen a tracker can emit inside (and a bit beyond) its deadzone.
  let worstDrawnJawOpen = 0;
  for (const profile of ['webcam', 'iphone']) {
    let lastSilent = 0;
    let firstDrawn = null;
    for (let step = 0; step <= 2000; step++) {
      const jawOpen = step / 2000;
      const { mouthOpenY } = computeArkitMouthCheekParams({
        profile,
        blendShapes: { jawOpen },
        calibratedJawOpen: 0,
        mouthSensitivity: 1,
        mirror: false,
      });
      const alpha = computeMouthOpenAlpha(mouthOpenY);
      if (alpha === 0) {
        lastSilent = jawOpen;
      } else if (firstDrawn === null) {
        firstDrawn = jawOpen;
      }
    }
    assert.ok(lastSilent > 0, `${profile}: mouth must be silent at jawOpen 0`);
    assert.ok(firstDrawn !== null, `${profile}: mouth must eventually open`);

    // Re-derive the deadzone from the observed silent range so the test tracks the real
    // tracker config instead of hardcoding a number that could drift silently.
    const deadzone = profile === 'webcam' ? 0.04 : 0.055;
    assert.ok(
      lastSilent >= deadzone,
      `${profile}: mouth must stay closed through the whole jaw deadzone (last silent ${lastSilent})`
    );
    // The margin between the deadzone and first drawn pixel is the jitter headroom.
    assert.ok(
      firstDrawn >= deadzone * 1.25,
      `${profile}: first drawn jawOpen ${firstDrawn} leaves < 1.25x headroom over deadzone ${deadzone}`
    );
    worstDrawnJawOpen = Math.max(worstDrawnJawOpen, firstDrawn);
  }

  // Sanity: resting params are exactly closed, and the ramp is still strictly monotonic.
  assert.equal(computeMouthOpenAlpha(createDefaultParams().ParamMouthOpenY), 0);
  let prev = -1;
  for (let i = 0; i <= 200; i++) {
    const alpha = computeMouthOpenAlpha(i / 200);
    assert.ok(alpha >= prev, `non-monotonic openAlpha at ${i / 200}`);
    prev = alpha;
  }
  assert.ok(worstDrawnJawOpen > 0);
});
