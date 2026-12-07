const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const crypto = require('node:crypto');
const net = require('node:net');

// Same isolation model as authorization.test.cjs: real source, fake DB/auth/Next.
function compile(file, dependencies = {}) {
  const source = fs.readFileSync(path.resolve(file), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  vm.runInNewContext(js, {
    exports, console: { log() {}, warn() {}, error() {}, info() {} }, process: { env: {} },
    Buffer, Date, Promise, Error, Set, Object, Array, String, Number, RegExp,
    require(id) {
      if (Object.hasOwn(dependencies, id)) return dependencies[id];
      throw new Error(`Unmocked dependency: ${id}`);
    },
  }, { filename: file });
  return exports;
}

// ---- fake DB -------------------------------------------------------------
function makeDb(rows = [], opts = {}) {
  const log = { inserts: [], updates: [], selectedColumns: null, lookups: 0 };
  let nextId = 100;
  const db = {
    query: { displayTokens: { findFirst: async ({ where }) => {
      log.lookups++;
      if (opts.throwOnRead) throw new Error('db down');
      return rows.find(r => r.tokenHash === where.value);
    } } },
    insert: () => ({ values: (v) => { log.inserts.push(v); return { returning: async () => { const row = { id: nextId++, ...v }; rows.push(row); return [row]; } }; } }),
    update: () => ({ set: (v) => ({ where: async () => { log.updates.push(v); } }) }),
    select: (cols) => { log.selectedColumns = Object.keys(cols); return { from: () => ({ orderBy: async () => rows }) }; },
  };
  return { db, log, rows };
}
const col = name => ({ col: name });
const schema = { displayTokens: new Proxy({}, { get: (_, k) => col(String(k)) }) };
const dz = {
  eq: (_c, value) => ({ value }), and: () => null, or: () => null, isNull: () => null,
  lt: () => null, desc: () => null, sql: () => 'now()',
};

function loadLib(rows, opts) {
  const m = makeDb(rows, opts);
  const lib = compile('src/lib/display-token.ts', {
    'server-only': {}, crypto, net, 'drizzle-orm': dz,
    '@/db': { db: m.db }, '@/db/schema': schema,
  });
  return { lib, ...m };
}

const NOW = Date.now();
function seed(lib, over = {}) {
  const token = lib.generateDisplayToken();
  return { token, row: { id: 1, name: 't', tokenHash: lib.hashDisplayToken(token), scope: 'workshop_wip',
    allowedIps: null, revokedAt: null, expiresAt: null, lastUsedAt: null, ...over } };
}

test('token: 256-bit base64url, unique, only hash stored', async () => {
  const { lib, log, rows } = loadLib([]);
  const a = lib.generateDisplayToken(), b = lib.generateDisplayToken();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
  const created = await lib.createDisplayTokenRecord({ name: ' Screen 1 ', createdBy: 5 });
  assert.equal(log.inserts[0].tokenHash, crypto.createHash('sha256').update(created.token).digest('hex'));
  assert.equal(JSON.stringify(rows).includes(created.token), false);
  assert.equal(log.inserts[0].name, 'Screen 1');
  assert.equal(log.inserts[0].scope, 'workshop_wip');
  assert.equal(log.inserts[0].allowedIps, null);
});

test('create rejects bad names and bad IP allowlists', async () => {
  const { lib } = loadLib([]);
  await assert.rejects(lib.createDisplayTokenRecord({ name: '  ', createdBy: 1 }));
  await assert.rejects(lib.createDisplayTokenRecord({ name: 'x'.repeat(101), createdBy: 1 }));
  await assert.rejects(lib.createDisplayTokenRecord({ name: 'ok', createdBy: 1, allowedIps: '10.0.0.0/8' }));
  await assert.rejects(lib.createDisplayTokenRecord({ name: 'ok', createdBy: 1, allowedIps: 'not-an-ip' }));
});

test('valid token passes; no DB write when recently used', async () => {
  const { lib, log, rows } = loadLib([]);
  const s = seed(lib, { lastUsedAt: new Date(NOW - 1000) }); rows.push(s.row);
  assert.deepEqual(JSON.parse(JSON.stringify(await lib.validateDisplayToken(s.token, 'workshop_wip', null))), { ok: true, id: 1 });
  assert.equal(log.updates.length, 0);
});

test('last_used_at is stamped when stale or never used', async () => {
  const { lib, log, rows } = loadLib([]);
  const s = seed(lib); rows.push(s.row);
  assert.equal((await lib.validateDisplayToken(s.token, 'workshop_wip', null)).ok, true);
  assert.equal(log.updates.length, 1);
});

test('rejects malformed tokens WITHOUT touching the database', async () => {
  const { lib, log } = loadLib([]);
  for (const bad of [undefined, null, '', 'abc', 'a'.repeat(42), 'a'.repeat(44), ['x'], 123, '!'.repeat(43), 'a'.repeat(42) + '=']) {
    assert.equal((await lib.validateDisplayToken(bad, 'workshop_wip', '1.2.3.4')).ok, false);
  }
  assert.equal(log.lookups, 0);
});

test('rejects unknown, revoked, expired and wrong-scope tokens', async () => {
  const { lib, rows } = loadLib([]);
  const revoked = seed(lib, { id: 2, revokedAt: new Date() });
  const expired = seed(lib, { id: 3, expiresAt: new Date(NOW - 1) });
  const scoped = seed(lib, { id: 4, scope: 'something_else' });
  rows.push(revoked.row, expired.row, scoped.row);
  for (const t of [lib.generateDisplayToken(), revoked.token, expired.token, scoped.token]) {
    assert.equal((await lib.validateDisplayToken(t, 'workshop_wip', null)).ok, false);
  }
});

test('a future expiry is still valid', async () => {
  const { lib, rows } = loadLib([]);
  const s = seed(lib, { expiresAt: new Date(NOW + 60_000) }); rows.push(s.row);
  assert.equal((await lib.validateDisplayToken(s.token, 'workshop_wip', null)).ok, true);
});

test('IP allowlist: disabled by default; enforced and fail-closed when set', async () => {
  const { lib, rows } = loadLib([]);
  const open = seed(lib, { id: 1 });
  const locked = seed(lib, { id: 2, allowedIps: '203.0.113.7,2001:db8::1' });
  const corrupt = seed(lib, { id: 3, allowedIps: 'garbage' });
  rows.push(open.row, locked.row, corrupt.row);
  assert.equal((await lib.validateDisplayToken(open.token, 'workshop_wip', null)).ok, true);
  assert.equal((await lib.validateDisplayToken(locked.token, 'workshop_wip', '203.0.113.7')).ok, true);
  assert.equal((await lib.validateDisplayToken(locked.token, 'workshop_wip', '2001:db8::1')).ok, true);
  assert.equal((await lib.validateDisplayToken(locked.token, 'workshop_wip', '203.0.113.8')).ok, false);
  assert.equal((await lib.validateDisplayToken(locked.token, 'workshop_wip', null)).ok, false);
  assert.equal((await lib.validateDisplayToken(corrupt.token, 'workshop_wip', '1.1.1.1')).ok, false);
});

test('client IP uses the proxy-appended (last) X-Forwarded-For entry, not client-supplied ones', () => {
  const { lib } = loadLib([]);
  const h = o => ({ get: k => o[k] ?? null });
  assert.equal(lib.clientIpFromHeaders(h({ 'x-forwarded-for': '6.6.6.6, 203.0.113.7' })), '203.0.113.7');
  assert.equal(lib.clientIpFromHeaders(h({ 'x-forwarded-for': '::ffff:203.0.113.7' })), '203.0.113.7');
  assert.equal(lib.clientIpFromHeaders(h({ 'x-real-ip': '198.51.100.2' })), '198.51.100.2');
  assert.equal(lib.clientIpFromHeaders(h({ 'x-forwarded-for': 'evil' })), null);
  assert.equal(lib.clientIpFromHeaders(h({})), null);
});

test('database fault THROWS (never reported as an invalid token) with no token material in the error', async () => {
  const { lib } = loadLib([], { throwOnRead: true });
  const t = lib.generateDisplayToken();
  await assert.rejects(lib.validateDisplayToken(t, 'workshop_wip', null), e => {
    assert.equal(e.message, 'Display token store unavailable');
    assert.equal(e.message.includes(t), false);
    return true;
  });
});

test('no in-app IP rate limiting: shared/unknown IPs can never lock live tokens out', async () => {
  const { lib, rows } = loadLib([]);
  const live = seed(lib, { id: 1 }); rows.push(live.row);
  for (let i = 0; i < 200; i++) await lib.validateDisplayToken(lib.generateDisplayToken(), 'workshop_wip', null);
  for (let i = 0; i < 200; i++) await lib.validateDisplayToken('bad', 'workshop_wip', '8.8.8.8');
  assert.equal((await lib.validateDisplayToken(live.token, 'workshop_wip', null)).ok, true);
  assert.equal((await lib.validateDisplayToken(live.token, 'workshop_wip', '8.8.8.8')).ok, true);
});

test('list never selects the token hash', async () => {
  const { lib, log } = loadLib([]);
  await lib.listDisplayTokenRecords();
  assert.ok(!log.selectedColumns.includes('tokenHash'));
  assert.ok(!log.selectedColumns.includes('token'));
});

// ---- admin actions ---------------------------------------------------------
function loadActions(sessionObj) {
  const calls = [];
  const actions = compile('src/app/actions/display-tokens.ts', {
    'next/cache': { revalidatePath: p => calls.push(['revalidate', p]) },
    '@/lib/auth-helpers': {
      validateSession: async () => sessionObj,
      hasRole: (s, r) => !!s?.user?.roles?.includes(r),
    },
    '@/lib/display-token': {
      createDisplayTokenRecord: async a => { calls.push(['create', a]); return { id: 1, token: 'T' }; },
      listDisplayTokenRecords: async () => { calls.push(['list']); return []; },
      revokeDisplayTokenRecord: async id => { calls.push(['revoke', id]); },
    },
  });
  return { actions, calls };
}
const sess = roles => ({ user: { id: '7', roles } });

for (const who of [null, sess([]), sess(['viewer']), sess(['scheduler']), sess(['finance'])]) {
  test(`admin actions deny ${who ? who.user.roles.join(',') || 'no-role' : 'anonymous'} before any IO`, async () => {
    const { actions, calls } = loadActions(who);
    await assert.rejects(actions.listDisplayTokens(), /Unauthorized/);
    await assert.rejects(actions.createDisplayToken({ name: 'x' }), /Unauthorized/);
    await assert.rejects(actions.revokeDisplayToken(1), /Unauthorized/);
    assert.deepEqual(calls, []);
  });
}

test('admin can create (with expiry), list and revoke; bad input rejected', async () => {
  const { actions, calls } = loadActions(sess(['admin']));
  const r = await actions.createDisplayToken({ name: 'TV', allowedIps: '1.2.3.4', expiresInDays: 30 });
  assert.equal(r.token, 'T');
  const created = calls.find(c => c[0] === 'create')[1];
  assert.equal(created.createdBy, 7);
  assert.ok(created.expiresAt instanceof Date && created.expiresAt > new Date());
  await actions.listDisplayTokens();
  await actions.revokeDisplayToken(3);
  assert.ok(calls.some(c => c[0] === 'revoke' && c[1] === 3));
  await assert.rejects(actions.createDisplayToken({ name: 'x', expiresInDays: 0 }));
  await assert.rejects(actions.createDisplayToken({ name: 'x', expiresInDays: 99999 }));
  await assert.rejects(actions.revokeDisplayToken(-1));
  await assert.rejects(actions.revokeDisplayToken(1.5));
});

// ---- display page --------------------------------------------------------
function loadPage(validate) {
  const calls = [];
  const page = compile('src/app/display/workshop/page.tsx', {
    'react/jsx-runtime': { jsx: (t, p) => ({ t, p }), jsxs: (t, p) => ({ t, p }) },
    'next/headers': { headers: async () => ({ get: () => '203.0.113.7' }) },
    'next/navigation': { notFound: () => { throw new Error('NEXT_NOT_FOUND'); } },
    '@/app/workshop/_components/WorkshopBoard': { __esModule: true, default: 'Board' },
    '@/lib/workshop-queries': new Proxy({}, { get: (_, n) => async () => { calls.push(n); return []; } }),
    '@/lib/display-token': { clientIpFromHeaders: () => '203.0.113.7', DISPLAY_SCOPE_WORKSHOP: 'workshop_wip',
      validateDisplayToken: async (...a) => { calls.push(['validate', ...a]); return validate; } },
  });
  return { page, calls };
}

test('display page: invalid token => notFound before ANY data is queried', async () => {
  const { page, calls } = loadPage({ ok: false });
  await assert.rejects(page.default({ searchParams: Promise.resolve({ token: 'x' }) }), /NEXT_NOT_FOUND/);
  assert.deepEqual(calls.map(c => c[0]), ['validate']);
  assert.equal(calls[0][2], 'workshop_wip');
});

test('display page: store fault propagates to the error boundary (not notFound) and queries nothing', async () => {
  const calls = [];
  const page = compile('src/app/display/workshop/page.tsx', {
    'react/jsx-runtime': { jsx: () => null, jsxs: () => null },
    'next/headers': { headers: async () => ({ get: () => null }) },
    'next/navigation': { notFound: () => { throw new Error('NEXT_NOT_FOUND'); } },
    '@/app/workshop/_components/WorkshopBoard': { __esModule: true, default: 'Board' },
    '@/lib/workshop-queries': new Proxy({}, { get: (_, n) => async () => { calls.push(n); return []; } }),
    '@/lib/display-token': { clientIpFromHeaders: () => null, DISPLAY_SCOPE_WORKSHOP: 'workshop_wip',
      validateDisplayToken: async () => { throw new Error('Display token store unavailable'); } },
  });
  await assert.rejects(page.default({ searchParams: Promise.resolve({ token: 'x' }) }), /store unavailable/);
  assert.deepEqual(calls, []);
});

test('display route self-heals: not-found and error boundaries reload the unattended screen', () => {
  const dir = 'src/app/display/workshop';
  assert.match(fs.readFileSync(`${dir}/_components/AutoReload.tsx`, 'utf8'), /window\.location\.reload\(\)/);
  assert.match(fs.readFileSync(`${dir}/not-found.tsx`, 'utf8'), /AutoReload/);
  const err = fs.readFileSync(`${dir}/error.tsx`, 'utf8');
  assert.match(err, /^"use client";/);
  assert.match(err, /AutoReload/);
  for (const f of ['not-found.tsx', 'error.tsx', '_components/AutoReload.tsx']) {
    assert.doesNotMatch(fs.readFileSync(`${dir}/${f}`, 'utf8'), /workshop-queries|display-token|searchParams/);
  }
});

test('display page: valid token renders the existing WorkshopBoard with the same data shape', async () => {
  const { page, calls } = loadPage({ ok: true, id: 1 });
  const out = await page.default({ searchParams: Promise.resolve({ token: 'x' }) });
  assert.equal(out.p.children.t, 'Board');
  assert.deepEqual(Object.keys(out.p.children.p).sort(), ['arrivals', 'departures', 'inProgress', 'lastUpdatedText', 'testing']);
  assert.ok(calls.some(c => c === 'getWorkshopArrivals'));
});

// ---- structure / regression guards -----------------------------------------
test('shared query module is server-only and contains no auth or token logic', () => {
  const src = fs.readFileSync('src/lib/workshop-queries.ts', 'utf8');
  assert.match(src, /^import 'server-only';/);
  assert.doesNotMatch(src, /'use server'/);
  assert.doesNotMatch(src, /requireSession|token/i);
});

test('display-token lib is server-only', () => {
  assert.match(fs.readFileSync('src/lib/display-token.ts', 'utf8'), /^import 'server-only';/);
});

test('workshop server actions still require a session before querying', async () => {
  const calls = [];
  const m = compile('src/app/actions/workshop.ts', {
    '@/lib/auth-helpers': { requireSession: async () => { throw new Error('Unauthorized'); } },
    '@/lib/workshop-queries': new Proxy({}, { get: (_, n) => async () => { calls.push(n); return []; } }),
  });
  for (const n of ['getWorkshopArrivals', 'getWorkshopInProgress', 'getWorkshopDepartures', 'getWorkshopTesting']) {
    await assert.rejects(m[n](), /Unauthorized/);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(Object.keys(m).sort(), ['getWorkshopArrivals', 'getWorkshopDepartures', 'getWorkshopInProgress', 'getWorkshopTesting']);
});

test('existing /workshop page and board are unchanged and display-token free', () => {
  for (const f of ['src/app/workshop/page.tsx', 'src/app/workshop/_components/WorkshopBoard.tsx']) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /display-token|workshop-queries/);
  }
});

// ---- proxy: exact-route bypass only ----------------------------------------
function loadProxy() {
  const authCalls = [];
  const headers = new Map();
  const mod = compile('src/proxy.ts', {
    'next/server': { NextResponse: { next: () => ({ headers: { set: (k, v) => headers.set(k, v) } }) } },
    '@/auth': { auth: (req) => { authCalls.push(req.nextUrl.pathname); return 'AUTH'; } },
  });
  return { mod, authCalls, headers };
}
const req = p => ({ nextUrl: { pathname: p } });

test('proxy bypasses session auth ONLY for the exact display route', () => {
  const { mod, authCalls, headers } = loadProxy();
  assert.notEqual(mod.proxy(req('/display/workshop')), 'AUTH');
  assert.equal(headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate');
  assert.equal(headers.get('Referrer-Policy'), 'no-referrer');
  assert.deepEqual(authCalls, []);
  for (const p of ['/display/workshop/', '/display/workshop/x', '/display/workshop2', '/display', '/display/', '/display/other',
    '/Display/workshop', '/display//workshop', '/display/workshop%2f', '/workshop', '/', '/admin', '/admin/display-tokens', '/procurement']) {
    assert.equal(mod.proxy(req(p)), 'AUTH', p);
  }
});

test('proxy matcher is unchanged (still protects every non-api page)', () => {
  const src = fs.readFileSync('src/proxy.ts', 'utf8');
  assert.match(src, /matcher: \["\/\(\(\?!api\|_next\/static\|_next\/image\|favicon\.ico\|login\)\.\*\)"\]/);
});

async function loadHeaderRules() {
  const cfg = compile('next.config.ts', {});
  return cfg.default.headers();
}
const hv = (rule, key) => Array.from(rule.headers).filter(h => h.key === key);

test('framing: ONLY the exact display route may be embedded, and only by https://player.ablesign.tv', async () => {
  const rules = await loadHeaderRules();
  assert.equal(rules.length, 2);
  const [generic, display] = rules;
  assert.equal(display.source, '/display/workshop');
  assert.deepEqual(Array.from(hv(display, 'Content-Security-Policy')).map(h => /frame-ancestors ([^;]+);/.exec(h.value)[1]), ['https://player.ablesign.tv']);
  assert.equal(hv(display, 'X-Frame-Options').length, 0);
  // generic rule keeps both protections
  assert.deepEqual(hv(generic, 'X-Frame-Options').map(h => h.value), ['DENY']);
  assert.match(hv(generic, 'Content-Security-Policy')[0].value, /frame-ancestors 'none';/);
  // generic rule excludes exactly the display path and nothing else
  assert.equal(generic.source, '/:path((?!display/workshop$).*)');
  const re = new RegExp('^/(?!display/workshop$).*$');
  for (const p of ['/', '/workshop', '/login', '/display', '/display/', '/display/workshop/', '/display/workshop/x', '/display/workshop2', '/admin', '/api/x']) assert.ok(re.test(p), p);
  assert.ok(!re.test('/display/workshop'));
});

test('framing: no duplicate header keys within either rule; every header on generic is also on display (except XFO)', async () => {
  const [generic, display] = await loadHeaderRules();
  for (const rule of [generic, display]) {
    const keys = rule.headers.map(h => h.key);
    assert.equal(new Set(keys).size, keys.length);
  }
  const genKeys = generic.headers.map(h => h.key).filter(k => k !== 'X-Frame-Options').sort();
  const dispKeys = display.headers.map(h => h.key).filter(k => k !== 'Cache-Control').sort();
  assert.deepEqual(dispKeys, genKeys);
});

test('framing: display CSP differs from the global CSP ONLY in frame-ancestors; other protections identical', async () => {
  const [generic, display] = await loadHeaderRules();
  const strip = r => hv(r, 'Content-Security-Policy')[0].value.replace(/frame-ancestors [^;]+;/, 'frame-ancestors X;');
  assert.equal(strip(display), strip(generic));
  assert.match(strip(generic), /default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors X; object-src 'none'; base-uri 'self';/);
  for (const k of ['X-Content-Type-Options', 'Strict-Transport-Security', 'Permissions-Policy']) {
    assert.equal(hv(display, k)[0].value, hv(generic, k)[0].value);
  }
  assert.equal(hv(generic, 'Referrer-Policy')[0].value, 'strict-origin-when-cross-origin');
});

test('display route: no-store, no-referrer, hidden from dev request logs', async () => {
  const [, display] = await loadHeaderRules();
  assert.equal(hv(display, 'Cache-Control')[0].value, 'no-store, no-cache, must-revalidate');
  assert.equal(hv(display, 'Referrer-Policy')[0].value, 'no-referrer');
  assert.match(fs.readFileSync('next.config.ts', 'utf8'), /incomingRequests/);
});

test('no console logging of tokens anywhere in display code', () => {
  for (const f of ['src/lib/display-token.ts', 'src/app/display/workshop/page.tsx', 'src/app/actions/display-tokens.ts']) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/console\.\w+\(([^)]*)\)/g)) if (!/^'[^'+$]*'$/.test(m[1].trim())) assert.doesNotMatch(m[1], /token|req|url|search/i, `${f}: ${m[0]}`);
  }
});
