const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const SYSTEM_PROMPT = '너는 한국어 시험 문제를 만드는 학생 학습 보조야. 공부 내용에서만 문항을 만들고, 반드시 JSON만 출력해.';
const MIN_COUNT = 3;
const MAX_COUNT = 5;
const MAX_NOTE_LENGTH = 1000;
const CHOICE_COUNT = 4;
const MAX_ATTEMPTS = 2;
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
  return { input: { subject, note, count } };
}

function buildUserPrompt({ subject, note, count }) {
  return [
    `과목: ${subject}`,
    `문항 수: ${count}`,
    '',
    '공부 내용:',
    note,
    '',
    '아래 형식의 JSON 객체 하나만 출력하세요.',
    '{"questions":[{"question":"문제","choices":["보기1","보기2","보기3","보기4"],"answer":"보기2","explanation":"정답 해설","wrongExplanations":["보기1이 오답인 이유",null,"보기3이 오답인 이유","보기4가 오답인 이유"]}]}',
    `- questions는 정확히 ${count}개입니다.`,
    `- 각 choices는 중복 없이 정확히 ${CHOICE_COUNT}개입니다.`,
    '- answer는 choices 중 하나와 똑같은 문자열입니다.',
    '- wrongExplanations는 choices와 같은 순서의 배열입니다. 정답 위치에는 null을 넣고 나머지 위치에는 각 보기가 오답인 구체적인 이유를 적으세요.',
    '- 오답의 이유는 공부 내용을 근거로 설명하고, 근거가 부족하면 그 사실을 명시하세요.',
    '- 공부 내용에 없는 내용으로 문항을 만들지 마세요.',
  ].join('\n');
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
      response_format: { type: 'json_object' },
    }),
  });
  if (!response.ok) {
    throw new Error(`Groq 요청 실패: ${response.status}`);
  }
  const data = await response.json();
  return data.choices?.[0]?.message?.content ?? '';
}

function parseQuestions(content, count) {
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed?.questions) || parsed.questions.length !== count) {
    return null;
  }

  const questions = [];
  for (const item of parsed.questions) {
    const valid =
      typeof item?.question === 'string' && item.question.trim() &&
      typeof item?.explanation === 'string' && item.explanation.trim() &&
      typeof item?.answer === 'string' &&
      Array.isArray(item?.choices) &&
      item.choices.length === CHOICE_COUNT &&
      item.choices.every((choice) => typeof choice === 'string' && choice.trim()) &&
      new Set(item.choices.map((choice) => choice.trim())).size === CHOICE_COUNT &&
      item.choices.includes(item.answer) &&
      Array.isArray(item.wrongExplanations) &&
      item.wrongExplanations.length === CHOICE_COUNT &&
      item.wrongExplanations.every((reason, index) =>
        item.choices[index] === item.answer
          ? reason === null
          : typeof reason === 'string' && reason.trim());
    if (!valid) {
      return null;
    }
    questions.push({
      question: item.question,
      choices: item.choices,
      answer: item.answer,
      explanation: item.explanation,
      wrongExplanations: item.wrongExplanations,
    });
  }
  return questions;
}

async function generateQuiz(config, input) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: buildUserPrompt(input) },
  ];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const content = await callGroq({ ...config, messages });
      const questions = parseQuestions(content, input.count);
      if (questions) {
        return questions;
      }
    } catch (error) {
      console.error(`quiz generation attempt ${attempt} failed:`, error.message);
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

  const questions = await generateQuiz({ apiKey, model }, input);
  if (!questions) {
    return sendJson(res, 502, { error: FAILURE_MESSAGE });
  }
  return sendJson(res, 200, { questions });
};
