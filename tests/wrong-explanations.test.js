const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const handler = require('../api/generate');

const root = path.join(__dirname, '..');

function question() {
  return {
    question: 'Question',
    choices: ['A', 'B', 'C', 'D'],
    answer: 'B',
    explanation: 'Correct explanation',
    wrongExplanations: ['Reason A', null, 'Reason C', 'Reason D'],
  };
}

async function callHandler(responses) {
  const oldFetch = global.fetch;
  const oldKey = process.env.GROQ_API_KEY;
  const oldModel = process.env.GROQ_MODEL;
  const prompts = [];
  process.env.GROQ_API_KEY = 'test-key';
  process.env.GROQ_MODEL = 'test-model';
  global.fetch = async (url, options) => {
    prompts.push(JSON.parse(options.body));
    const questions = responses.shift();
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify({ questions }) } }] }),
    };
  };
  const res = {
    setHeader() {},
    end(body) { this.body = JSON.parse(body); },
  };
  try {
    await handler({ method: 'POST', body: { subject: 'Science', note: 'Notes', count: 3 } }, res);
    return { res, prompts };
  } finally {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.GROQ_MODEL;
    else process.env.GROQ_MODEL = oldModel;
  }
}

test('API returns explanations aligned with each wrong choice', async () => {
  const { res, prompts } = await callHandler([Array.from({ length: 3 }, question)]);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.questions[0].wrongExplanations, ['Reason A', null, 'Reason C', 'Reason D']);
  assert.match(prompts[0].messages[1].content, /wrongExplanations/);
});

test('API maps per-choice wrong explanations from the model onto choice positions', async () => {
  const items = Array.from({ length: 3 }, () => ({
    ...question(),
    wrongExplanations: [
      { choice: 'D', reason: 'Reason D' },
      { choice: 'A', reason: 'Reason A' },
      { choice: 'C', reason: 'Reason C' },
    ],
  }));
  const { res, prompts } = await callHandler([items]);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.questions[0].wrongExplanations, ['Reason A', null, 'Reason C', 'Reason D']);
  assert.equal(prompts[0].max_completion_tokens, 8192);
  assert.equal(prompts[0].response_format.type, 'json_object');
});

test('API keeps the requested number of valid questions when the model returns extras', async () => {
  const items = Array.from({ length: 4 }, (_, i) => ({ ...question(), question: `Q${i + 1}` }));
  items[0].choices = ['A', 'A', 'C', 'D'];
  const { res, prompts } = await callHandler([items]);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.questions.map((q) => q.question), ['Q2', 'Q3', 'Q4']);
  assert.equal(prompts.length, 1);
});

test('API rejects per-choice explanations that name the answer or repeat a choice', async () => {
  const namesAnswer = Array.from({ length: 3 }, () => ({
    ...question(),
    wrongExplanations: [{ choice: 'A', reason: 'x' }, { choice: 'B', reason: 'y' }, { choice: 'C', reason: 'z' }],
  }));
  const repeats = Array.from({ length: 3 }, () => ({
    ...question(),
    wrongExplanations: [{ choice: 'A', reason: 'x' }, { choice: 'A', reason: 'y' }, { choice: 'C', reason: 'z' }],
  }));
  const { res } = await callHandler([namesAnswer, repeats]);
  assert.equal(res.statusCode, 502);
});

test('API retries invalid explanations and rejects invalid second response', async () => {
  const invalid = Array.from({ length: 3 }, question);
  invalid[0].wrongExplanations = ['Reason A', null, '', 'Reason D'];
  const duplicate = Array.from({ length: 3 }, question);
  duplicate[0].choices = ['A', 'B', 'A', 'D'];
  const { res, prompts } = await callHandler([invalid, duplicate]);
  assert.equal(prompts.length, 2);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.questions, undefined);
});

test('API passes earlier questions to avoid and reports Groq rate limits as 429 with a wait time', async () => {
  const previous = { fetch: global.fetch, key: process.env.GROQ_API_KEY, model: process.env.GROQ_MODEL };
  process.env.GROQ_API_KEY = 'test-key';
  process.env.GROQ_MODEL = 'test-model';
  const prompts = [];
  global.fetch = async (url, options) => {
    prompts.push(JSON.parse(options.body).messages[1].content);
    return { ok: false, status: 429, headers: new Headers({ 'x-ratelimit-reset-tokens': '7.66s' }), json: async () => ({ error: { code: 'rate_limit_exceeded' } }) };
  };
  const send = async (body) => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(data) { this.body = JSON.parse(data); } };
    await handler({ method: 'POST', body }, res);
    return res;
  };
  try {
    const res = await send({ subject: 'Science', note: 'Notes', count: 10, avoid: ['Earlier question'] });
    assert.equal(res.statusCode, 429);
    assert.equal(res.body.retryAfter, 8);
    assert.equal(res.headers['Retry-After'], '8');
    assert.equal(prompts.length, 1, 'no immediate retry after a rate limit');
    assert.match(prompts[0], /Earlier question/);
    assert.equal((await send({ subject: 'Science', note: 'Notes', count: 11 })).statusCode, 400);
    assert.equal((await send({ subject: 'Science', note: 'Notes', count: 3, avoid: 'x' })).statusCode, 400);
  } finally {
    global.fetch = previous.fetch;
    for (const [name, value] of [['GROQ_API_KEY', previous.key], ['GROQ_MODEL', previous.model]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

class Element {
  constructor() {
    this.value = '';
    this.textContent = '';
    this.children = [];
    this.events = {};
    const classes = new Set();
    this.classList = {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      toggle: (name, force) => (force ?? !classes.has(name) ? classes.add(name) : classes.delete(name)),
      contains: (name) => classes.has(name),
    };
  }
  appendChild(child) { this.children.push(child); }
  append(...children) { this.children.push(...children); }
  addEventListener(name, callback) { this.events[name] = callback; }
}

const APP_IDS = ['subject', 'note', 'count', 'mode', 'timer-goal', 'make-btn', 'subject-error', 'note-error',
  'count-error', 'note-counter', 'status', 'result', 'quiz-bar', 'timer-display', 'timer-stop-btn', 'score',
  'submit-btn', 'save-btn', 'save-status'];

function createContext(ids, extras = {}) {
  const elements = Object.fromEntries(ids.map((id) => [id, new Element()]));
  const context = vm.createContext({
    document: {
      getElementById: (id) => elements[id],
      createElement: () => new Element(),
    },
    console,
    ...extras,
  });
  const run = (file) => vm.runInContext(fs.readFileSync(path.join(root, 'public', file), 'utf8'), context);
  run('question-view.js');
  return { elements, run, context };
}

function createApp(fetchImpl, extras = {}) {
  const app = createContext(APP_IDS, {
    fetch: fetchImpl,
    migrateLegacyRecords: async () => {},
    recordsRequest: async () => {},
    setTimeout: (fn) => { fn(); return 0; },
    setInterval: () => 1,
    clearInterval: () => {},
    ...extras,
  });
  app.run('app.js');
  app.elements.subject.value = 'Science';
  app.elements.note.value = 'Notes';
  app.elements.mode.value = 'study';
  app.elements['timer-goal'].value = '0';
  return app;
}

let questionSerial = 0;
const okBatch = (count) => ({
  ok: true,
  status: 200,
  json: async () => ({ questions: Array.from({ length: count }, () => ({ ...question(), question: `Question ${++questionSerial}` })) }),
});

test('duplicate questions across batches are dropped and refilled with extra requests', async () => {
  const requests = [];
  let call = 0;
  const { elements } = createApp(async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body.count);
    call += 1;
    // Second batch repeats three questions from the first batch (case/space differences included).
    if (call === 2) {
      const res = okBatch(body.count);
      const data = await res.json();
      data.questions[0].question = 'Question 1';
      data.questions[1].question = ' question  2 ';
      data.questions[2].question = 'Question 3?';
      return { ok: true, status: 200, json: async () => data };
    }
    return okBatch(body.count);
  });
  questionSerial = 0;
  elements.count.value = '20';
  await elements['make-btn'].events.click();
  const texts = elements.result.children.map((card) => card.children[1].textContent);
  assert.equal(texts.length, 20);
  assert.equal(new Set(texts).size, 20);
  assert.deepEqual(requests, [10, 10, 3]);
});

test('when the model keeps repeating, the quiz shows the unique questions and explains the shortfall', async () => {
  const { elements } = createApp(async (url, options) => ({
    ok: true,
    status: 200,
    json: async () => ({ questions: Array.from({ length: JSON.parse(options.body).count }, (_, i) => ({ ...question(), question: `Same ${i % 4}` })) }),
  }));
  elements.count.value = '12';
  await elements['make-btn'].events.click();
  assert.equal(elements.result.children.length, 4);
  assert.match(elements.status.textContent, /4개만 만들었어요/);
});

test('new quiz displays and stores explanations for all three wrong choices', async () => {
  let saved;
  const { elements } = createApp(async () => okBatch(3), {
    recordsRequest: async (method, { records }) => { saved = records; },
  });
  elements.count.value = '3';
  await elements['make-btn'].events.click();

  const answerBox = elements.result.children[0].children[4];
  assert.equal(answerBox.hidden, true);
  elements.result.children[0].children[3].events.click();
  assert.equal(answerBox.hidden, false);
  assert.equal(answerBox.children[0].children[1].textContent, '2. B');
  assert.equal(answerBox.children[0].children[2].textContent, 'Correct explanation');
  const wrongList = answerBox.children[1].children[1].children;
  assert.deepEqual(wrongList.map((item) => item.children[1].textContent), ['Reason A', 'Reason C', 'Reason D']);
  await elements['save-btn'].events.click();
  assert.deepEqual(Array.from(saved[0].wrongExplanations), ['Reason A', null, 'Reason C', 'Reason D']);
});

test('30 questions are requested in batches of at most 10 with earlier questions to avoid', async () => {
  const requests = [];
  const { elements } = createApp(async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    return okBatch(body.count);
  });
  elements.count.value = '30';
  await elements['make-btn'].events.click();
  assert.deepEqual(requests.map((r) => r.count), [10, 10, 10]);
  assert.equal(requests[0].avoid.length, 0);
  assert.equal(requests[2].avoid.length, 20);
  assert.equal(elements.result.children.length, 30);
});

test('uneven totals are split evenly and out-of-range counts are rejected before any request', async () => {
  const requests = [];
  const { elements } = createApp(async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body.count);
    return okBatch(body.count);
  });
  elements.count.value = '11';
  await elements['make-btn'].events.click();
  assert.deepEqual(requests, [6, 5]);
  for (const bad of ['2', '31', '4.5', '']) {
    elements.count.value = bad;
    await elements['make-btn'].events.click();
    assert.match(elements['count-error'].textContent, /3~30/);
  }
  assert.deepEqual(requests, [6, 5]);
});

test('rate-limited batches wait the server-provided time and then continue', async () => {
  const waits = [];
  let calls = 0;
  const { elements } = createApp(async (url, options) => {
    calls += 1;
    if (calls === 2) return { ok: false, status: 429, json: async () => ({ error: 'busy', retryAfter: 7 }) };
    return okBatch(JSON.parse(options.body).count);
  }, { setTimeout: (fn, ms) => { waits.push(ms); fn(); return 0; } });
  elements.count.value = '20';
  await elements['make-btn'].events.click();
  assert.deepEqual(waits, [7000]);
  assert.equal(calls, 3);
  assert.equal(elements.result.children.length, 20);
});

test('exam mode hides answers, asks to confirm unanswered items, then grades', async () => {
  const { elements } = createApp(async () => okBatch(3));
  elements.mode.value = 'exam';
  elements.count.value = '3';
  await elements['make-btn'].events.click();

  assert.equal(elements['submit-btn'].hidden, false);
  const cards = elements.result.children;
  const radios = (card) => card.children[2].children.map((li) => li.children[0].children[0]);
  assert.equal(cards[0].children.length, 4, 'no study toggle button in exam mode');
  radios(cards[0])[1].checked = true; // correct (B)
  radios(cards[1])[0].checked = true; // wrong (A)

  elements['submit-btn'].events.click();
  assert.match(elements.status.textContent, /1문항을 풀지 않았어요/);
  assert.equal(elements.score.hidden, true);

  elements['submit-btn'].events.click();
  assert.match(elements.score.textContent, /점수 1 \/ 3 \(33점\)/);
  assert.equal(cards[1].children[3].hidden, false, 'answers revealed after grading');
  assert.ok(cards[1].children[2].children[1].classList.contains('correct'));
  assert.ok(cards[1].children[2].children[0].classList.contains('incorrect'));
  assert.equal(radios(cards[2])[0].disabled, true);
  assert.deepEqual(cards.map((c) => c.children[0].children[0].textContent), ['정답', '오답', '미응답']);
});

test('stopwatch shows elapsed time against the goal and stops on submit', async () => {
  let tick;
  const app = createApp(async () => okBatch(3), { setInterval: (fn) => { tick = fn; return 1; } });
  vm.runInContext('globalThis.__now = 0; Date.now = () => globalThis.__now;', app.context);
  const { elements } = app;
  elements.mode.value = 'exam';
  elements['timer-goal'].value = '5';
  elements.count.value = '3';
  await elements['make-btn'].events.click();
  assert.equal(elements['quiz-bar'].hidden, false);
  assert.match(elements['timer-display'].textContent, /00:00 \/ 목표 05:00/);

  vm.runInContext('globalThis.__now = 301000;', app.context);
  tick();
  assert.match(elements['timer-display'].textContent, /05:01 .*목표 시간 초과/);
  assert.ok(elements['timer-display'].classList.contains('over'));

  elements['submit-btn'].events.click();
  elements['submit-btn'].events.click();
  assert.match(elements.score.textContent, /걸린 시간 05:01/);
  assert.match(elements['timer-display'].textContent, /정지됨/);
});

test('records show stored explanations and an explicit message for old records', () => {
  const current = { ...question(), options: question().choices, subject: 'Science', createdAt: '2026-01-01', id: '1' };
  const old = { ...current, id: '2', wrongExplanations: undefined };
  const { elements, run } = createContext(['subject-select', 'records', 'records-status'], {
    migrateLegacyRecords: async () => {},
    recordsRequest: async () => ({ records: [current, old] }),
  });
  run('records.js');
  elements['subject-select'].value = 'Science';
  return elements['subject-select'].events.change().then(() => {
  const [newCard, oldCard] = elements.records.children;
  assert.equal(newCard.children[3].className, 'answer-explanation');
  assert.equal(newCard.children[4].children[1].children.length, 3);
  assert.match(oldCard.children[4].children[1].textContent, /오답 해설이 없습니다/);
  });
});
