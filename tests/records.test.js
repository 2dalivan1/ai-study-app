const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const handler = require('../api/records');

const record = {
  id: 'legacy-id', subject: 'Science', question: 'Question',
  options: ['A', 'B', 'C', 'D'], answer: 'B', explanation: 'Explanation',
  wrongExplanations: ['A reason', null, 'C reason', 'D reason'],
  createdAt: '2025-01-01T00:00:00.000Z',
};

async function call(method, body, query = '', overrides = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.url = `/api/records${query}`;
  req.headers = { host: '127.0.0.1:3001', 'content-type': 'application/json', ...overrides };
  const res = {
    setHeader() {},
    end(data) { this.body = JSON.parse(data); },
  };
  await handler(req, res);
  return res;
}

test('records API filters and orders queries and preserves stored explanations', async () => {
  const previousFetch = global.fetch;
  const previousUrl = process.env.SUPABASE_URL;
  const previousKey = process.env.SUPABASE_KEY;
  process.env.SUPABASE_URL = 'https://example.test';
  process.env.SUPABASE_KEY = 'sb_secret_test';
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    if (options.method === 'GET') return {
      ok: true, json: async () => [{
        id: 1, subject: record.subject, question: record.question, choices: record.options,
        answer: record.answer, explanation: record.explanation,
        wrong_explanations: record.wrongExplanations, created_at: record.createdAt,
      }],
    };
    if (options.method === 'DELETE') return { ok: true, json: async () => [{ id: 1 }] };
    return { ok: true, json: async () => JSON.parse(options.body) };
  };
  try {
    const saved = await call('POST', { records: [record] });
    assert.equal(saved.statusCode, 200);
    assert.deepEqual(JSON.parse(calls[0].options.body)[0].wrong_explanations, record.wrongExplanations);
    const result = await call('GET', undefined, '?subject=Science');
    assert.equal(result.statusCode, 200);
    assert.equal(calls[1].url.searchParams.get('subject'), 'eq.Science');
    assert.equal(calls[1].url.searchParams.get('order'), 'created_at.desc,id.desc');
    assert.deepEqual(result.body.records[0].wrongExplanations, record.wrongExplanations);
    const deleted = await call('DELETE', { id: 1 });
    assert.equal(deleted.statusCode, 200);
    assert.equal(calls[2].url.searchParams.get('id'), 'eq.1');
    const migrated = await call('POST', { records: [record], legacy: true });
    assert.equal(migrated.statusCode, 200);
    assert.equal(calls[3].url.searchParams.get('on_conflict'), 'legacy_id');
    assert.match(calls[3].options.headers.Prefer, /ignore-duplicates/);
    assert.equal(JSON.parse(calls[3].options.body)[0].created_at, record.createdAt);
    assert.equal((await call('POST', { records: [{ ...record, options: ['A'] }] })).statusCode, 400);
    assert.equal((await call('DELETE', { id: '1,2' })).statusCode, 400);
    assert.equal((await call('POST', { records: [record] }, '', { origin: 'https://evil.example' })).statusCode, 403);
    assert.equal(calls.length, 4);
  } finally {
    global.fetch = previousFetch;
    if (previousUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.SUPABASE_KEY;
    else process.env.SUPABASE_KEY = previousKey;
  }
});

test('records API rejects malformed JSON with 400 instead of crashing', async () => {
  const previous = [process.env.SUPABASE_URL, process.env.SUPABASE_KEY];
  process.env.SUPABASE_URL = 'https://example.test';
  process.env.SUPABASE_KEY = 'sb_secret_test';
  try {
    const req = Readable.from([Buffer.from('{not json')]);
    req.method = 'POST';
    req.url = '/api/records';
    req.headers = { host: '127.0.0.1:3001', 'content-type': 'application/json' };
    const res = { setHeader() {}, end(data) { this.body = JSON.parse(data); } };
    await handler(req, res);
    assert.equal(res.statusCode, 400);
  } finally {
    [process.env.SUPABASE_URL, process.env.SUPABASE_KEY] = previous;
    if (previous[0] === undefined) delete process.env.SUPABASE_URL;
    if (previous[1] === undefined) delete process.env.SUPABASE_KEY;
  }
});

test('records API on Vercel accepts pre-parsed bodies from its own https origin only', async () => {
  const previous = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_KEY, vercel: process.env.VERCEL, fetch: global.fetch };
  process.env.SUPABASE_URL = 'https://example.test';
  process.env.SUPABASE_KEY = 'sb_secret_test';
  process.env.VERCEL = '1';
  global.fetch = async (url, options) => ({ ok: true, json: async () => JSON.parse(options.body) });
  const send = async (origin) => {
    const req = Readable.from([]);
    Object.assign(req, {
      method: 'POST', url: '/api/records', body: { records: [record] },
      headers: { host: 'app.vercel.app', origin, 'content-type': 'application/json' },
    });
    const res = { setHeader() {}, end(data) { this.body = JSON.parse(data); } };
    await handler(req, res);
    return res.statusCode;
  };
  try {
    assert.equal(await send('https://app.vercel.app'), 200);
    assert.equal(await send('https://evil.example'), 403);
  } finally {
    global.fetch = previous.fetch;
    for (const [name, value] of [['SUPABASE_URL', previous.url], ['SUPABASE_KEY', previous.key], ['VERCEL', previous.vercel]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('legacy migration preserves data and retries after a failed request', async () => {
  const values = { studyRecords: JSON.stringify([record]) };
  let attempts = 0;
  const context = vm.createContext({
    URL,
    location: { origin: 'http://localhost:3001' },
    localStorage: {
      getItem: (key) => values[key] ?? null,
      setItem: (key, value) => { values[key] = value; },
    },
    fetch: async (url, options) => {
      attempts += 1;
      assert.equal(JSON.parse(options.body).records[0].id, record.id);
      return attempts === 1
        ? { ok: false, json: async () => ({ error: 'failed' }) }
        : { ok: true, json: async () => ({ saved: 1 }) };
    },
  });
  vm.runInContext(fs.readFileSync('public/storage.js', 'utf8'), context);
  const migrate = () => vm.runInContext('migrateLegacyRecords()', context);
  await assert.rejects(migrate());
  assert.equal(values.studyRecordsMigratedToSupabase, undefined);
  await migrate();
  await migrate();
  assert.equal(attempts, 2);
  assert.equal(values.studyRecords, JSON.stringify([record]));
  assert.equal(values.studyRecordsMigratedToSupabase, 'done');
});
