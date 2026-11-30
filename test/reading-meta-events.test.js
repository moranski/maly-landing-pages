// Co-authored-by: Codex <codex@openai.com>
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const origin = 'https://land.maly.school';
const landing = `${origin}/landing/reading/`;
const fbp = 'fb.2.1709136167115.1234567890';
const fbc = 'fb.2.1709136167115.OldClick.ABcDEFGh';
const cloudflare = {
  env: {
    SITE_URL: origin,
    META_CAPI_DATASET_ID: '123',
    META_CAPI_ACCESS_TOKEN: 'test-token',
    META_CAPI_RATE_LIMITER: { limit: async () => ({ success: true }) },
  },
  pending: [],
};
const workerModule = `data:text/javascript,${encodeURIComponent(`
  const state = globalThis[Symbol.for('reading-meta-worker-test')];
  export const env = state.env;
  export const waitUntil = promise => state.pending.push(promise);
`)}`;
const consentModule = 'data:text/javascript,export const COOKIE_NAME = "consent"';
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/src/pages/api/reading-meta-event.ts')) {
      if (specifier === 'cloudflare:workers') return { url: workerModule, shortCircuit: true };
      if (specifier === '@emplugins/emprivacy') return { url: consentModule, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const testState = Symbol.for('reading-meta-worker-test');
globalThis[testState] = cloudflare;
const { POST } = await import('../src/pages/api/reading-meta-event.ts').finally(() => {
  hook.deregister();
  delete globalThis[testState];
});

function post({ event = 'PageView', body, marketing = true, gpc = false } = {}) {
  const headers = {
    Origin: origin,
    Referer: `${landing}?fbclid=NewClick&private=hidden`,
    'X-Landing-Event': event,
    'CF-Connecting-IP': '2001:db8::1',
    'User-Agent': 'Test browser',
  };
  if (gpc) headers['Sec-GPC'] = '1';
  return POST({
    request: new Request(`${origin}/api/reading-meta-event`, { method: 'POST', headers, body }),
    cookies: { get: () => ({ value: JSON.stringify({ v: '1', f: 0, a: 0, m: marketing }) }) },
  });
}

test('the endpoint returns 202 before Meta responds and sends the matching fields for both events', async t => {
  const responses = [];
  const fetcher = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => responses.push(resolve)));
  const accepted = t.mock.method(console, 'info', () => {});
  const events = ['PageView', 'CheckoutClick'];
  try {
    for (const event of events) {
      const response = await post({ event, body: JSON.stringify({ fbp, fbc, referrer_url: 'https://facebook.com/path?private=1' }) });
      assert.equal(response.status, 202);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    assert.equal(cloudflare.pending.length, 2);
    assert.equal(accepted.mock.callCount(), 0);
    for (const [index, call] of fetcher.mock.calls.entries()) {
      const [url, options] = call.arguments;
      assert.equal(url, 'https://graph.facebook.com/v25.0/123/events');
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      const { data: [event] } = JSON.parse(options.body);
      assert.equal(event.event_name, events[index]);
      assert.equal(event.event_source_url, landing);
      assert.equal(event.referrer_url, 'https://facebook.com');
      assert.deepEqual(event.user_data, { client_ip_address: '2001:db8::1', client_user_agent: 'Test browser', fbp, fbc });
    }
  } finally {
    for (const respond of responses) respond(Response.json({ events_received: 1 }));
    await Promise.all(cloudflare.pending.splice(0));
  }
  assert.equal(accepted.mock.callCount(), 2);
});

test('bodyless and invalid requests keep base events, while consent and GPC suppress delivery', async t => {
  const fetcher = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const warning = t.mock.method(console, 'warn', () => {});
  for (const body of [undefined, '{', 'x'.repeat(4097), JSON.stringify({ fbp: 'bad', fbc: 123, referrer_url: 'file:///private' })]) {
    assert.equal((await post({ body })).status, 202);
    const { data: [event] } = JSON.parse(fetcher.mock.calls.at(-1).arguments[1].body);
    assert.deepEqual(event.user_data, { client_ip_address: '2001:db8::1', client_user_agent: 'Test browser' });
    assert.equal('referrer_url' in event, false);
  }
  await Promise.all(cloudflare.pending.splice(0));
  assert.equal(warning.mock.callCount(), 4);
  assert.equal((await post({ marketing: false })).status, 403);
  assert.equal((await post({ gpc: true })).status, 403);
  assert.equal(fetcher.mock.callCount(), 4);
});

async function browser(t, scenario, { cookie = '', search = '', referrer = '', blocked = false, marketing = true, gpc = false } = {}) {
  const writes = [];
  const requests = [];
  const listeners = new Map();
  const checkout = { protocol: 'https:', origin: 'https://pay.example', addEventListener: (event, listener) => listeners.set(event, listener) };
  const globals = {
    window: { location: new URL(`${landing}${search}`), navigator: { globalPrivacyControl: gpc }, emprivacy: { has: () => marketing } },
    document: {
      body: { dataset: { metaPilot: 'reading' } },
      readyState: 'complete',
      referrer,
      querySelector: () => checkout,
      get cookie() { if (blocked) throw new Error('Cookies blocked'); return cookie; },
      set cookie(value) { if (blocked) throw new Error('Cookies blocked'); writes.push(value); },
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => { delete globalThis[name]; });
  }
  t.mock.method(globalThis, 'fetch', (url, options) => {
    requests.push({ url, options, body: JSON.parse(options.body) });
    return new Promise(() => {});
  });
  const { installReadingMetaEvents } = await import(`../src/scripts/reading-meta-events.ts?${scenario}`);
  installReadingMetaEvents();
  assert.equal(listeners.get('click')(), undefined);
  return { requests, writes };
}

test('an immediate checkout uses the same IDs as PageView even with cookies blocked', async t => {
  const { requests, writes } = await browser(t, 'blocked', { blocked: true, search: '?fbclid=NewClick', referrer: 'https://facebook.com/path?q=private' });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(({ options }) => options.headers['X-Landing-Event']), ['PageView', 'CheckoutClick']);
  assert.ok(requests.every(({ options }) => options.keepalive));
  assert.deepEqual(requests[0].body, requests[1].body);
  assert.match(requests[0].body.fbp, /^fb\.2\.\d{13}\.\d+$/);
  assert.match(requests[0].body.fbc, /^fb\.2\.\d{13}\.NewClick$/);
  assert.equal(requests[0].body.referrer_url, 'https://facebook.com');
  assert.deepEqual(writes, []);
});

test('a returning visit reuses the browser and click cookies', async t => {
  const { requests, writes } = await browser(t, 'returning', { cookie: `_fbp=${fbp}; _fbc=${fbc}` });
  assert.deepEqual(requests[0].body, { fbp, fbc });
  assert.deepEqual(writes, []);
});

test('a new Meta click updates only the click cookie', async t => {
  const { requests, writes } = await browser(t, 'new-click', { cookie: `_fbp=${fbp}; _fbc=${fbc}`, search: '?fbclid=NewClick' });
  assert.equal(requests[0].body.fbp, fbp);
  assert.match(requests[0].body.fbc, /^fb\.2\.\d{13}\.NewClick$/);
  assert.deepEqual(writes, [`_fbc=${requests[0].body.fbc}; Path=/; Max-Age=7776000; Secure; SameSite=Lax`]);
});

test('a direct visit creates only a browser ID', async t => {
  const { requests, writes } = await browser(t, 'direct');
  assert.match(requests[0].body.fbp, /^fb\.2\.\d{13}\.\d+$/);
  assert.equal('fbc' in requests[0].body, false);
  assert.equal('referrer_url' in requests[0].body, false);
  assert.equal(writes.length, 1);
});

for (const [scenario, options] of [['no-consent', { marketing: false }], ['gpc', { gpc: true }]]) {
  test(`${scenario} suppresses browser tracking and cookie writes`, async t => {
    const { requests, writes } = await browser(t, scenario, { ...options, search: '?fbclid=NewClick' });
    assert.deepEqual(requests, []);
    assert.deepEqual(writes, []);
  });
}
