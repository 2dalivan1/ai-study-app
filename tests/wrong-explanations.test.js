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

class Element {
  constructor() {
    this.value = '';
    this.textContent = '';
    this.children = [];
    this.events = {};
    this.classList = { remove() {} };
  }
  appendChild(child) { this.children.push(child); }
  append(...children) { this.children.push(...children); }
  addEventListener(name, callback) { this.events[name] = callback; }
}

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
  return { elements, run };
}

test('new quiz displays and stores explanations for all three wrong choices', async () => {
  let saved;
  const { elements, run } = createContext(
    ['subject', 'note', 'count', 'make-btn', 'save-btn', 'save-status', 'subject-error', 'note-error', 'note-counter', 'status', 'result'],
    {
      fetch: async () => ({ ok: true, json: async () => ({ questions: Array.from({ length: 3 }, question) }) }),
      migrateLegacyRecords: async () => {},
      recordsRequest: async (method, { records }) => { saved = records; },
    },
  );
  run('app.js');
  elements.subject.value = 'Science';
  elements.note.value = 'Notes';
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
