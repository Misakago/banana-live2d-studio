import assert from 'node:assert/strict';
import test from 'node:test';
import { createBridgeController } from '../scripts/vtsIphoneBridgePlugin.mjs';
import { obsBridgePlugin } from '../server/obsBridgePlugin.ts';

// Use the headers emitted by both Vite middlewares for an HTML navigation.
function documentMetrics(host, { localIps = [], allowLan = false, remoteAddress = '127.0.0.1' } = {}) {
  const iphone = createBridgeController({ getLocalLanIps: () => localIps });
  const middlewares = [iphone.middleware];
  const old = process.env.OBS_BRIDGE_ALLOW_LAN;
  try {
    process.env.OBS_BRIDGE_ALLOW_LAN = allowLan ? '1' : '0';
    obsBridgePlugin().configurePreviewServer({ middlewares: { use: fn => middlewares.push(fn) } });
    const req = { method: 'GET', url: '/?obs=1', headers: { host, accept: 'text/html' }, socket: { remoteAddress } };
    const headers = new Headers();
    const res = { appendHeader: (key, value) => headers.append(key, value) };
    for (const middleware of middlewares) middleware(req, res, () => {});
    return headers.get('server-timing')?.split(',').map(name => ({ name: name.trim() })) ?? [];
  } finally {
    iphone.close();
    if (old === undefined) delete process.env.OBS_BRIDGE_ALLOW_LAN;
    else process.env.OBS_BRIDGE_ALLOW_LAN = old;
  }
}

function mockNavigation(t, serverTiming) {
  const prev = globalThis.window;
  globalThis.window = { performance: { getEntriesByType: () => [{ serverTiming }] } };
  t.after(() => {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  });
}

test('static pages skip probes and Vite advertises only permitted bridges', async t => {
  const { discoverBridges } = await import('../src/bridge/bridgeDiscovery.ts');
  mockNavigation(t, []);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected static probe'));
  for (const [metrics, iphone, obs] of [
    [[], false, false],
    [[{ name: 'cdn-cache' }], false, false],
    [documentMetrics('localhost:5179'), true, true],
    [documentMetrics('[::1]:5179'), true, true],
    [documentMetrics('192.168.1.42'), true, false],
    [documentMetrics('192.168.1.42', { allowLan: true }), true, true],
    [documentMetrics('198.18.0.1', { localIps: ['198.18.0.1'] }), true, false],
    [documentMetrics('example.org'), false, false],
  ]) {
    window.performance.getEntriesByType = () => [{ serverTiming: metrics }];
    const reports = [];
    discoverBridges(result => reports.push(result));
    assert.deepEqual(reports, [{ iphone, obs }]);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

for (const scenario of ['static', 'offline', 'recovery', 'timeout']) {
  test('legacy bridge discovery shares a bounded document check: ' + scenario, async t => {
    // Each import has a separate document cache.
    const { discoverBridges } = await import('../src/bridge/bridgeDiscovery.ts?' + scenario);
    mockNavigation(t, undefined);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const calls = [], reports = [];
    const flush = () => new Promise(resolve => setImmediate(resolve));
    t.mock.method(globalThis, 'fetch', (url, init) => new Promise((resolve, reject) => {
      calls.push({ url, ...init, reject, finish: markers =>
        resolve(new Response(null, { headers: { 'Server-Timing': markers } })) });
    }));
    const unmount = discoverBridges(() => reports.push('unmounted'));
    unmount();
    discoverBridges(result => reports.push(result));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, './index.html');
    assert.equal(calls[0].method, 'HEAD');
    if (scenario === 'static') calls[0].finish('cdn-cache');
    else if (scenario === 'offline') calls[0].reject(new Error('offline'));
    else {
      t.mock.timers.tick(999);
      await flush();
      assert.deepEqual(reports, []);
      t.mock.timers.tick(1);
    }
    await flush();
    assert.deepEqual(reports, [{ iphone: false, obs: false }]);
    if (scenario === 'static' || scenario === 'offline') {
      assert.equal(calls.length, 1);
      return;
    }
    assert.equal(calls.length, 2);
    assert.equal(calls[0].signal.aborted, true);
    calls[0].finish('langcore-obs');
    if (scenario === 'timeout') t.mock.timers.tick(3000);
    calls[1].finish('cdn-cache, langcore-iphone');
    await flush();
    t.mock.timers.tick(10000);
    await flush();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].signal.aborted, scenario === 'timeout');
    assert.deepEqual(reports.slice(1), scenario === 'timeout' ? [] : [{ iphone: true, obs: false }]);
  });
}
