const MAX_BODY_BYTES = 5 * 1024 * 1024;
const FAILURE_MESSAGE = '학습 기록을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

function readBody(req) {
  // Vercel pre-parses JSON bodies onto req.body; the local server provides a raw stream.
  if (req.body !== undefined) {
    const body = req.body;
    if (Buffer.isBuffer(body)) return Promise.resolve(JSON.parse(body.toString('utf8')));
    return Promise.resolve(typeof body === 'string' ? JSON.parse(body) : body);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return reject(new Error('Body too large'));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function validQuestion(item, legacy) {
  return item && typeof item.subject === 'string' && item.subject.trim() &&
    typeof item.question === 'string' && item.question.trim() &&
    Array.isArray(item.options) && item.options.length === 4 &&
    item.options.every((option) => typeof option === 'string' && option.trim()) &&
    typeof item.answer === 'string' && item.options.includes(item.answer) &&
    typeof item.explanation === 'string' && item.explanation.trim() &&
    (item.wrongExplanations == null && legacy ||
      Array.isArray(item.wrongExplanations) && item.wrongExplanations.length === 4 &&
      item.wrongExplanations.every((reason, i) => item.options[i] === item.answer
        ? reason === null : typeof reason === 'string' && reason.trim())) &&
    (!legacy || typeof item.id === 'string' && item.id.length > 0 &&
      typeof item.createdAt === 'string' && !Number.isNaN(Date.parse(item.createdAt)));
}

async function requestSupabase(url, key, method, params, body, prefer) {
  const endpoint = new URL('/rest/v1/study_items', url);
  for (const [name, value] of Object.entries(params)) endpoint.searchParams.set(name, value);
  const headers = { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(endpoint, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) {
    console.error('Supabase records request failed:', response.status);
    throw new Error('Supabase request failed');
  }
  return response.json();
}

module.exports = async function recordsHandler(req, res) {
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST, DELETE');
    return sendJson(res, 405, { error: '허용되지 않는 요청입니다.' });
  }
  const host = req.headers.host;
  const local = ['localhost:3001', '127.0.0.1:3001'].includes(host);
  const allowedOrigins = local ? [`http://${host}`] : [`https://${host}`];
  if (!host || (!local && !process.env.VERCEL) ||
      req.headers.origin && !allowedOrigins.includes(req.headers.origin)) {
    return sendJson(res, 403, { error: '허용되지 않는 요청입니다.' });
  }
  if (req.method !== 'GET' && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    return sendJson(res, 415, { error: '요청 형식이 올바르지 않습니다.' });
  }
  const key = process.env.SUPABASE_KEY;
  const url = process.env.SUPABASE_URL;
  if (!url || !key) {
    console.error('SUPABASE_URL 또는 SUPABASE_KEY 환경변수가 없습니다.');
    return sendJson(res, 500, { error: '서버 설정을 확인해 주세요.' });
  }
  let serviceKey = key.startsWith('sb_secret_');
  if (!serviceKey && key.split('.').length === 3) {
    try {
      serviceKey = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8')).role === 'service_role';
    } catch {
      serviceKey = false;
    }
  }
  if (!serviceKey) {
    console.error('SUPABASE_KEY에 서버 전용 서비스 역할 키가 필요합니다.');
    return sendJson(res, 500, { error: '서버 설정을 확인해 주세요.' });
  }
  const query = new URL(req.url, `http://${host}`).searchParams;
  try {
    if (req.method === 'GET') {
      const subject = query.get('subject')?.trim();
      if (!subject) return sendJson(res, 400, { error: '과목을 선택해 주세요.' });
      const rows = await requestSupabase(url, key, 'GET', {
        select: 'id,subject,question,choices,answer,explanation,wrong_explanations,created_at',
        subject: `eq.${subject}`,
        order: 'created_at.desc,id.desc',
      });
      return sendJson(res, 200, { records: rows.map((row) => ({
        id: row.id, subject: row.subject, question: row.question, options: row.choices,
        answer: row.answer, explanation: row.explanation,
        wrongExplanations: row.wrong_explanations, createdAt: row.created_at,
      })) });
    }
    if (req.method === 'DELETE') {
      const body = await readBody(req);
      if (!body || !/^[1-9]\d*$/.test(String(body.id))) {
        return sendJson(res, 400, { error: '삭제할 문항을 확인해 주세요.' });
      }
      const rows = await requestSupabase(url, key, 'DELETE', { id: `eq.${body.id}` }, undefined, 'return=representation');
      if (rows.length !== 1) return sendJson(res, 404, { error: '삭제할 문항을 찾을 수 없습니다.' });
      return sendJson(res, 200, { deleted: true });
    }
    const body = await readBody(req);
    const legacy = body?.legacy === true;
    if (!Array.isArray(body?.records) || body.records.length === 0 ||
        !body.records.every((item) => validQuestion(item, legacy)) ||
        legacy && new Set(body.records.map((item) => item.id)).size !== body.records.length) {
      return sendJson(res, 400, { error: '저장할 문항을 확인해 주세요.' });
    }
    const rows = body.records.map((item) => ({
      subject: item.subject.trim(), question: item.question, choices: item.options,
      answer: item.answer, explanation: item.explanation,
      wrong_explanations: item.wrongExplanations ?? null,
      ...(legacy ? { legacy_id: item.id, created_at: new Date(item.createdAt).toISOString() } : {}),
    }));
    const saved = await requestSupabase(url, key, 'POST', legacy ? { on_conflict: 'legacy_id' } : {},
      rows, legacy ? 'resolution=ignore-duplicates,return=representation' : 'return=representation');
    if (!legacy && saved.length !== rows.length) throw new Error('Unexpected inserted row count');
    return sendJson(res, 200, { saved: body.records.length });
  } catch (error) {
    if (error instanceof SyntaxError || error.statusCode === 400 || error.message === 'Body too large') {
      return sendJson(res, 400, { error: '요청 형식이 올바르지 않습니다.' });
    }
    console.error('/api/records failed:', error.message);
    return sendJson(res, 500, { error: FAILURE_MESSAGE });
  }
};
