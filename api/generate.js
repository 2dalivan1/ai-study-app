const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const SYSTEM_PROMPT = '너는 한국어 시험 문제를 만드는 학생 학습 보조야. 공부 내용에서만 문항을 만들고, 반드시 JSON만 출력해.';
const MIN_COUNT = 3;
const MAX_COUNT = 10;
const MAX_AVOID = 30;
const MAX_AVOID_LENGTH = 300;
const MAX_NOTE_LENGTH = 1000;
const CHOICE_COUNT = 4;
const MAX_ATTEMPTS = 2;
const MAX_COMPLETION_TOKENS = 8192;
const LOW_REASONING_MODELS = new Set(['openai/gpt-oss-20b', 'openai/gpt-oss-120b']);
const STRICT_SCHEMA_MODELS = new Set(['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'meta-models/muse-spark-open']);
const QUIZ_SCHEMA = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          choices: { type: 'array', items: { type: 'string' } },
          answer: { type: 'string' },
          explanation: { type: 'string' },
          wrongExplanations: {
            type: 'array',
            items: {
              type: 'object',
              properties: { choice: { type: 'string' }, reason: { type: 'string' } },
              required: ['choice', 'reason'],
              additionalProperties: false,
            },
          },
        },
        required: ['question', 'choices', 'answer', 'explanation', 'wrongExplanations'],
        additionalProperties: false,
      },
    },
  },
  required: ['questions'],
  additionalProperties: false,
};

function responseFormat(model) {
  return STRICT_SCHEMA_MODELS.has(model)
    ? { type: 'json_schema', json_schema: { name: 'quiz', strict: true, schema: QUIZ_SCHEMA } }
    : { type: 'json_object' };
}
const FAILURE_MESSAGE = '퀴즈를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.';

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  if (req.body !== undefined) {
    return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  }
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function validateInput(body) {
  const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  const count = Number(body.count);

  if (!subject) {
    return { error: '입력을 확인해 주세요: 과목을 선택해 주세요.' };
  }
  if (!note) {
    return { error: '입력을 확인해 주세요: 공부한 내용을 입력해 주세요.' };
  }
  if (note.length > MAX_NOTE_LENGTH) {
    return { error: `입력을 확인해 주세요: 공부한 내용은 ${MAX_NOTE_LENGTH}자 이내여야 합니다.` };
  }
  if (!Number.isInteger(count) || count < MIN_COUNT || count > MAX_COUNT) {
    return { error: `입력을 확인해 주세요: 문항 수는 ${MIN_COUNT}~${MAX_COUNT}개여야 합니다.` };
  }
  const avoid = body.avoid === undefined ? [] : body.avoid;
  if (!Array.isArray(avoid) || avoid.length > MAX_AVOID ||
      !avoid.every((q) => typeof q === 'string' && q.trim() && q.length <= MAX_AVOID_LENGTH)) {
    return { error: '입력을 확인해 주세요: 이전 문항 목록 형식이 올바르지 않습니다.' };
  }
  return { input: { subject, note, count, avoid: avoid.map((q) => q.trim()) } };
}

function buildUserPrompt({ subject, note, count, avoid = [] }) {
  const avoidLines = avoid.length
    ? ['', '이미 만든 문제입니다. 아래 문제와 같거나 비슷한 문제는 만들지 마세요:', ...avoid.map((q) => `- ${q}`)]
    : [];
  return [
    `과목: ${subject}`,
    `문항 수: ${count}`,
    '',
    '공부 내용:',
    note,
    '',
    '아래 형식의 JSON 객체 하나만 출력하세요.',
    '{"questions":[{"question":"문제","choices":["보기1","보기2","보기3","보기4"],"answer":"보기2","explanation":"정답 해설","wrongExplanations":[{"choice":"보기1","reason":"보기1이 오답인 이유"},{"choice":"보기3","reason":"보기3이 오답인 이유"},{"choice":"보기4","reason":"보기4가 오답인 이유"}]}]}',
    `- questions는 정확히 ${count}개입니다.`,
    `- 각 choices는 중복 없이 정확히 ${CHOICE_COUNT}개입니다.`,
    '- answer는 choices 중 하나와 똑같은 문자열입니다.',
    `- wrongExplanations는 정답을 뺀 나머지 보기 ${CHOICE_COUNT - 1}개 각각에 대해 {"choice": 보기 문자열 그대로, "reason": 오답인 구체적인 이유}를 넣습니다.`,
    '- 오답의 이유는 공부 내용을 근거로 설명하고, 근거가 부족하면 그 사실을 명시하세요.',
    '- 공부 내용에 없는 내용으로 문항을 만들지 마세요.',
    ...avoidLines,
  ].join('\n');
}

// Groq reports waits like "697ms", "7.66s" or "1m2.5s".
function parseWaitSeconds(response) {
  const retryAfter = Number(response.headers.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.ceil(retryAfter);
  const reset = response.headers.get('x-ratelimit-reset-tokens') || '';
  const m = reset.match(/^(?:(\d+)m)?(?:([\d.]+)s)?(?:([\d.]+)ms)?$/);
  if (!m || !reset) return 10;
  const seconds = Number(m[1] || 0) * 60 + Number(m[2] || 0) + Number(m[3] || 0) / 1000;
  return Math.max(1, Math.ceil(seconds));
}

async function callGroq({ apiKey, model, messages }) {
  const response = await fetch(GROQ_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.4,
      max_completion_tokens: MAX_COMPLETION_TOKENS,
      response_format: responseFormat(model),
      ...(LOW_REASONING_MODELS.has(model) ? { reasoning_effort: 'low' } : {}),
    }),
  });
  if (!response.ok) {
    let code = '';
    try {
      code = (await response.json())?.error?.code || '';
    } catch {}
    const error = new Error(`Groq 요청 실패: ${response.status}${code ? ` (${code})` : ''}`);
    error.status = response.status;
    if (response.status === 429) error.retryAfter = parseWaitSeconds(response);
    throw error;
  }
  const data = await response.json();
  const choice = data.choices?.[0];
  if (choice?.finish_reason && choice.finish_reason !== 'stop') {
    console.error(`Groq finish_reason: ${choice.finish_reason}`);
  }
  return choice?.message?.content ?? '';
}

// Returns reasons aligned with choices (null at the answer index), or null if invalid.
function alignWrongExplanations(item) {
  const raw = item.wrongExplanations;
  if (!Array.isArray(raw)) return null;
  const aligned = item.choices.map((choice) => (choice === item.answer ? null : undefined));

  if (raw.length === CHOICE_COUNT && raw.every((r) => r === null || typeof r === 'string')) {
    const ok = raw.every((reason, index) => item.choices[index] === item.answer
      ? reason === null
      : typeof reason === 'string' && reason.trim());
    return ok ? raw : null;
  }

  if (raw.length !== CHOICE_COUNT - 1) return null;
  for (const entry of raw) {
    const choice = typeof entry?.choice === 'string' ? entry.choice.trim() : '';
    const reason = typeof entry?.reason === 'string' ? entry.reason.trim() : '';
    const index = item.choices.findIndex((c) => c.trim() === choice);
    if (!reason || index < 0 || aligned[index] !== undefined) return null;
    aligned[index] = reason;
  }
  return aligned.every((r) => r !== undefined) ? aligned : null;
}

function validateItem(item) {
  if (typeof item?.question !== 'string' || !item.question.trim()) return 'question text';
  if (typeof item.explanation !== 'string' || !item.explanation.trim()) return 'explanation';
  if (!Array.isArray(item.choices) || item.choices.length !== CHOICE_COUNT ||
      !item.choices.every((c) => typeof c === 'string' && c.trim())) return 'choices count';
  if (new Set(item.choices.map((c) => c.trim())).size !== CHOICE_COUNT) return 'duplicate choices';
  if (typeof item.answer !== 'string' || !item.choices.includes(item.answer)) return 'answer not in choices';
  if (!alignWrongExplanations(item)) return 'wrongExplanations';
  return '';
}

function readQuestions(content, count) {
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { error: 'invalid JSON' };
  }
  if (!Array.isArray(parsed?.questions)) return { error: 'missing questions array' };
  if (parsed.questions.length < count) {
    return { error: `expected ${count} questions, got ${parsed.questions.length}` };
  }
  // The model sometimes returns extra questions; keep the first `count` valid ones.
  const questions = [];
  const problems = [];
  for (const [i, item] of parsed.questions.entries()) {
    if (questions.length === count) break;
    const problem = validateItem(item);
    if (problem) {
      problems.push(`question ${i + 1}: ${problem}`);
      continue;
    }
    questions.push({
      question: item.question,
      choices: item.choices,
      answer: item.answer,
      explanation: item.explanation,
      wrongExplanations: alignWrongExplanations(item),
    });
  }
  if (questions.length < count) return { error: problems.join('; ') };
  return { questions };
}

async function generateQuiz(config, input) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: buildUserPrompt(input) },
  ];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const content = await callGroq({ ...config, messages });
      const { questions, error } = readQuestions(content, input.count);
      if (questions) {
        return questions;
      }
      console.error(`quiz generation attempt ${attempt} failed: ${error}`);
    } catch (error) {
      console.error(`quiz generation attempt ${attempt} failed:`, error.message);
      if (error.status === 429) {
        return { retryAfter: error.retryAfter };
      }
    }
  }
  return null;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { error: '허용되지 않는 요청입니다.' });
  }

  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_MODEL;
  if (!apiKey || !model) {
    console.error('GROQ_API_KEY 또는 GROQ_MODEL 환경변수가 없습니다.');
    return sendJson(res, 500, { error: '서버 설정을 확인해 주세요.' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: '요청 형식이 올바르지 않습니다.' });
  }

  const { input, error } = validateInput(body ?? {});
  if (error) {
    return sendJson(res, 400, { error });
  }

  const result = await generateQuiz({ apiKey, model }, input);
  if (result?.retryAfter) {
    res.setHeader('Retry-After', String(result.retryAfter));
    return sendJson(res, 429, { error: '요청이 많아 잠시 기다려야 합니다.', retryAfter: result.retryAfter });
  }
  if (!result) {
    return sendJson(res, 502, { error: FAILURE_MESSAGE });
  }
  return sendJson(res, 200, { questions: result });
};
