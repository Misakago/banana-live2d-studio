import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import {
  OBS_LOCAL_PHYSICS_GAP_MS,
  decodeParamValues,
  encodeParamValues,
  resolveMirrorExternalForce,
  resolveObsLocalPhysics,
  shouldResetMirrorPhysics,
  toMirrorPhysicsConfig,
} from '../src/types/obsBridge.ts';

// App defaults.
const STUDIO_CONFIG = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 0.72,
  eyeJellyIntensity: 1.15,
  clothIntensity: 1.15,
  earBounce: 1.1,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: true,
  breathSpeed: 1.0,
  breathAmp: 1.0,
  autoBlink: true,
  blinkInterval: 3.4,
  ledPulse: true,
};

const PHYSICS_OUTPUTS = [
  'ParamHairFront', 'ParamHairSide1', 'ParamHairSide2', 'ParamHairBack1', 'ParamHairBack2',
  'ParamAhoge', 'ParamCatEarBounce', 'ParamEyeJellyX', 'ParamEyeJellyY', 'ParamLashWiggle',
  'ParamSkirtSway', 'ParamRibbonSway', 'ParamTailSway', 'ParamBustX', 'ParamBustY',
];

const rms = (xs) => Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length);

// Studio steps at `studioHz` and broadcasts its final pose; OBS renders at 60 Hz and holds the
// latest pose it received, like the real mirror.
function mirror({ studioHz, seconds = 10, localPhysics }) {
  const studio = new Live2DPhysicsEngine();
  const obs = new Live2DPhysicsEngine();
  const obsConfig = toMirrorPhysicsConfig(STUDIO_CONFIG);
  const control = createDefaultParams();
  const decoded = createDefaultParams();
  let latest = encodeParamValues(control);
  let studioSteps = 0;
  const rows = [];
  for (let frame = 1; frame <= 60 * seconds; frame++) {
    const t = frame / 60;
    while ((studioSteps + 1) / studioHz <= t + 1e-9) {
      studioSteps++;
      const ts = studioSteps / studioHz;
      control.ParamAngleX = Math.sin(ts * 2.1) * 22;
      control.ParamAngleZ = Math.sin(ts * 1.3) * 12;
      control.ParamBodyAngleX = Math.sin(ts * 0.9) * 8;
      latest = encodeParamValues(studio.update(1 / studioHz, control, STUDIO_CONFIG, true)).slice();
    }
    const mirrored = decodeParamValues(latest, decoded);
    const shown = localPhysics ? obs.update(1 / 60, mirrored, obsConfig, false) : mirrored;
    rows.push({ mirrored: { ...mirrored }, shown: { ...shown } });
  }
  return rows.slice(120);
}

test('?physics=local is the only value that turns local OBS physics on', () => {
  assert.equal(resolveObsLocalPhysics('?obs=1&physics=local'), true);
  assert.equal(resolveObsLocalPhysics('?obs=1'), false);
  assert.equal(resolveObsLocalPhysics('?obs=1&physics=1'), false);
  assert.equal(resolveObsLocalPhysics('?obs=1&physics=mirror'), false);
});

test('local OBS physics leaves every non-physics value exactly as Studio sent it', () => {
  const rows = mirror({ studioHz: 60, localPhysics: true });
  const untouched = Object.keys(rows[0].mirrored).filter((id) => !PHYSICS_OUTPUTS.includes(id));
  assert.ok(untouched.includes('ParamBreath') && untouched.includes('ParamEyeLOpen'));
  let blinked = false;
  for (const { mirrored, shown } of rows) {
    for (const id of untouched) assert.equal(shown[id], mirrored[id], id);
    if (mirrored.ParamEyeLOpen < 0.5) blinked = true;
  }
  assert.ok(blinked, 'the run must include a Studio blink');
});

test('local OBS physics moves hair on every OBS frame while a 50 Hz Studio repeats frames', () => {
  const moved = (rows) => {
    let n = 0;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].shown.ParamHairSide1 !== rows[i - 1].shown.ParamHairSide1) n++;
    }
    return n / (rows.length - 1);
  };
  const plain = moved(mirror({ studioHz: 50, localPhysics: false }));
  const local = moved(mirror({ studioHz: 50, localPhysics: true }));
  assert.ok(plain < 0.86, `mirror-only repeats about one frame in six, moved ${plain}`);
  assert.equal(local, 1);
});

test('local OBS physics swings about as far as Studio physics does', () => {
  for (const studioHz of [50, 60]) {
    const rows = mirror({ studioHz, localPhysics: true });
    for (const id of ['ParamHairFront', 'ParamHairSide1', 'ParamHairBack2', 'ParamSkirtSway', 'ParamBustX']) {
      const ratio = rms(rows.map((r) => r.shown[id])) / rms(rows.map((r) => r.mirrored[id]));
      assert.ok(ratio > 0.8 && ratio < 1.25, `${id} at ${studioHz} Hz: local/studio RMS ${ratio.toFixed(3)}`);
    }
  }
});

test('mirror physics resets on a new Studio reset, on (re)start and after a pause', () => {
  const steady = { wasMirroring: true, frameGapMs: 16.7, prevFrameGapMs: 16.7, resetSeq: 100, appliedResetSeq: 100 };
  assert.equal(shouldResetMirrorPhysics(steady), false);
  assert.equal(shouldResetMirrorPhysics({ ...steady, resetSeq: undefined }), false);
  assert.equal(shouldResetMirrorPhysics({ ...steady, resetSeq: 99 }), false);
  assert.equal(shouldResetMirrorPhysics({ ...steady, resetSeq: 101 }), true);
  assert.equal(shouldResetMirrorPhysics({ ...steady, wasMirroring: false }), true);
  assert.equal(shouldResetMirrorPhysics({ ...steady, frameGapMs: OBS_LOCAL_PHYSICS_GAP_MS }), false);
  assert.equal(shouldResetMirrorPhysics({ ...steady, frameGapMs: OBS_LOCAL_PHYSICS_GAP_MS + 1 }), true);
  assert.equal(shouldResetMirrorPhysics({ ...steady, frameGapMs: Infinity }), true);
  assert.equal(shouldResetMirrorPhysics({ ...steady, frameGapMs: NaN }), true);
});

test('a source that always renders slowly is not treated as paused on every frame', () => {
  const base = { wasMirroring: true, resetSeq: undefined, appliedResetSeq: 0 };
  // Steady 3 fps: only the first frame, which has no earlier gap to compare with, resets.
  assert.equal(shouldResetMirrorPhysics({ ...base, frameGapMs: Infinity, prevFrameGapMs: 0 }), true);
  assert.equal(shouldResetMirrorPhysics({ ...base, frameGapMs: 333, prevFrameGapMs: Infinity }), false);
  assert.equal(shouldResetMirrorPhysics({ ...base, frameGapMs: 333, prevFrameGapMs: 333 }), false);
  assert.equal(shouldResetMirrorPhysics({ ...base, frameGapMs: 400, prevFrameGapMs: 333 }), false);
  // A real pause on that slow source, and the frame after it.
  assert.equal(shouldResetMirrorPhysics({ ...base, frameGapMs: 5000, prevFrameGapMs: 333 }), true);
  assert.equal(shouldResetMirrorPhysics({ ...base, frameGapMs: 333, prevFrameGapMs: 5000 }), false);
});

test('a held frame keeps gravity but gives its shake impulse only once', () => {
  const force = { gravityX: 0.4, gravityY: -0.2, impulseX: 1.2, impulseY: -0.7 };
  const scratch = { gravityX: 0, gravityY: 0, impulseX: 0, impulseY: 0 };
  assert.equal(resolveMirrorExternalForce(undefined, true, scratch), undefined);
  assert.equal(resolveMirrorExternalForce(undefined, false, scratch), undefined);
  assert.equal(resolveMirrorExternalForce(force, true, scratch), force);
  assert.deepEqual(resolveMirrorExternalForce(force, false, scratch), {
    gravityX: 0.4, gravityY: -0.2, impulseX: 0, impulseY: 0,
  });
  assert.deepEqual(force, { gravityX: 0.4, gravityY: -0.2, impulseX: 1.2, impulseY: -0.7 });

  // One shaken frame held for a second must not keep pushing the hair.
  const config = toMirrorPhysicsConfig(STUDIO_CONFIG);
  const peak = (holdImpulse) => {
    const engine = new Live2DPhysicsEngine();
    const pose = createDefaultParams();
    const shake = { gravityX: 0, gravityY: 0, impulseX: 1.2, impulseY: 0 };
    let max = 0;
    for (let i = 0; i < 60; i++) {
      const applied = holdImpulse ? shake : resolveMirrorExternalForce(shake, i === 0, scratch);
      max = Math.max(max, Math.abs(engine.update(1 / 60, pose, config, false, applied).ParamHairSide1));
    }
    return max;
  };
  assert.ok(peak(false) < peak(true) * 0.5, `once ${peak(false)} vs held ${peak(true)}`);
});

test('a reset drops the swing so a pose jump does not fling the hair', () => {
  const config = toMirrorPhysicsConfig(STUDIO_CONFIG);
  const peakAfterJump = (reset) => {
    const engine = new Live2DPhysicsEngine();
    const pose = createDefaultParams();
    for (let i = 0; i < 120; i++) engine.update(1 / 60, pose, config, false);
    pose.ParamAngleX = 30;
    pose.ParamBodyAngleX = 10;
    if (reset) engine.reset();
    let peak = 0;
    for (let i = 0; i < 90; i++) {
      peak = Math.max(peak, Math.abs(engine.update(1 / 60, pose, config, false).ParamHairSide1));
    }
    return peak;
  };
  assert.ok(peakAfterJump(true) < peakAfterJump(false) * 0.5);
});

test('the bridge relays the new frame fields untouched and still accepts frames without them', async () => {
  class MockWs extends EventEmitter {
    readyState = 1;
    sent = [];
    send(data) {
      this.sent.push(JSON.parse(String(data)));
    }
  }
  const { createObsBridgeCore } = await import('../server/obsBridgeCore.ts');
  const core = createObsBridgeCore();
  const studio = new MockWs();
  const obs = new MockWs();
  core.handleWsConnection(studio, 'studio');
  core.handleWsConnection(obs, 'obs');
  const oldFrame = { params: [0, 1], ts: 1 };
  const newFrame = {
    params: [0, 1],
    physicsResetSeq: 1765000000000,
    externalForce: { gravityX: 0.1, gravityY: 0, impulseX: 0, impulseY: -0.2 },
    ts: 2,
  };
  for (const frame of [oldFrame, newFrame]) {
    studio.emit('message', JSON.stringify({ type: 'frame:params', frame }));
    assert.deepEqual(obs.sent.at(-1), { type: 'frame:params', frame });
  }
  core.dispose();
});
