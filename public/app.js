const MAX_NOTE_LENGTH = 1000;

const subjectEl = document.getElementById('subject');
const noteEl = document.getElementById('note');
const countEl = document.getElementById('count');
const makeBtn = document.getElementById('make-btn');
const subjectError = document.getElementById('subject-error');
const noteError = document.getElementById('note-error');
const noteCounter = document.getElementById('note-counter');
const statusEl = document.getElementById('status');
const resultEl = document.getElementById('result');
const saveBtn = document.getElementById('save-btn');
const saveStatus = document.getElementById('save-status');
let currentQuiz = null;

const CIRCLED_NUMBERS = ['①', '②', '③', '④'];

function updateCounter() {
  noteCounter.textContent = `${noteEl.value.length.toLocaleString()} / ${MAX_NOTE_LENGTH.toLocaleString()}자`;
}

function validate() {
  const subject = subjectEl.value;
  const note = noteEl.value.trim();

  subjectError.textContent = subject ? '' : '과목을 선택해 주세요.';
  noteError.textContent = note ? '' : '공부한 내용을 입력해 주세요.';

  if (!subject || !note) {
    return null;
  }
  return { subject, note, count: Number(countEl.value) };
}

function getWarnings(question) {
  const warnings = [];
  if (question.options.length !== 4) {
    warnings.push(`보기가 4개가 아닙니다 (현재 ${question.options.length}개).`);
  }
  if (!question.options.includes(question.answer)) {
    warnings.push('정답이 보기에 없습니다.');
  }
  return warnings;
}

function createCard(question, index) {
  const card = document.createElement('article');
  card.className = 'card';

  const title = document.createElement('h3');
  title.textContent = `${index + 1}번`;

  const questionText = document.createElement('p');
  questionText.className = 'question';
  questionText.textContent = question.question;

  const optionList = document.createElement('ul');
  optionList.className = 'options';
  question.options.forEach((option, i) => {
    const item = document.createElement('li');
    const label = CIRCLED_NUMBERS[i] || `${i + 1}`;
    item.textContent = `${label} ${option}`;
    optionList.appendChild(item);
  });

  card.append(title, questionText, optionList);

  const warnings = getWarnings(question);
  if (warnings.length > 0) {
    const warning = document.createElement('p');
    warning.className = 'warning';
    warning.textContent = `⚠ ${warnings.join(' ')}`;
    card.appendChild(warning);
  }

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'toggle';
  toggle.textContent = '정답·해설 보기';

  const answerBox = document.createElement('div');
  answerBox.className = 'answer';
  answerBox.hidden = true;

  const answerIndex = question.options.indexOf(question.answer);
  const answerLabel = answerIndex >= 0 ? `${CIRCLED_NUMBERS[answerIndex] || answerIndex + 1} ` : '';
  const answerText = document.createElement('p');
  answerText.textContent = `정답: ${answerLabel}${question.answer}`;
  const explanationText = document.createElement('p');
  explanationText.textContent = `해설: ${question.explanation}`;
  answerBox.append(answerText, explanationText);
  answerBox.appendChild(createWrongExplanations(question.options, question.answer, question.wrongExplanations));

  toggle.addEventListener('click', () => {
    answerBox.hidden = !answerBox.hidden;
    toggle.textContent = answerBox.hidden ? '정답·해설 보기' : '정답·해설 숨기기';
  });

  card.append(toggle, answerBox);
  return card;
}

function renderQuiz(questions) {
  resultEl.textContent = '';
  resultEl.classList.remove('empty');
  questions.forEach((question, index) => {
    resultEl.appendChild(createCard(question, index));
  });
}

function showLoading() {
  makeBtn.disabled = true;
  statusEl.textContent = '문항 생성 중...';
}

makeBtn.addEventListener('click', async () => {
  if (makeBtn.disabled) {
    return;
  }
  const input = validate();
  if (!input) {
    statusEl.textContent = '';
    return;
  }
  const wasSaveDisabled = saveBtn.disabled;
  let generated = false;
  saveBtn.disabled = true;
  showLoading();
  try {
    const response = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data?.error === 'string' && data.error.trim()
        ? data.error
        : '퀴즈를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
    if (!Array.isArray(data?.questions) || data.questions.length !== input.count ||
        !data.questions.every((question) =>
          typeof question?.question === 'string' && question.question.trim() &&
          typeof question.explanation === 'string' && question.explanation.trim() &&
          typeof question.answer === 'string' &&
          Array.isArray(question.choices) && question.choices.length === 4 &&
          question.choices.every((choice) => typeof choice === 'string' && choice.trim()) &&
          hasWrongExplanations(question.choices, question.answer, question.wrongExplanations))) {
      throw new Error('서버에서 올바르지 않은 문항을 받았습니다. 다시 시도해 주세요.');
    }
    const questions = data.questions.map(({ question, choices, answer, explanation, wrongExplanations }) => ({
      question, options: choices, answer, explanation, wrongExplanations,
    }));
    renderQuiz(questions);
    currentQuiz = { subject: input.subject, questions };
    generated = true;
    saveBtn.hidden = false;
    saveBtn.disabled = false;
    saveStatus.textContent = '';
    statusEl.textContent = '문항을 만들었습니다.';
  } catch (error) {
    console.error('퀴즈 생성 실패:', error);
    statusEl.textContent = error instanceof TypeError || error instanceof SyntaxError
      ? '퀴즈를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.'
      : error.message;
  } finally {
    makeBtn.disabled = false;
    if (!generated) saveBtn.disabled = wasSaveDisabled;
  }
});

saveBtn.addEventListener('click', async () => {
  if (!currentQuiz || saveBtn.disabled) return;
  saveBtn.disabled = true;
  makeBtn.disabled = true;
  saveStatus.textContent = '기록을 저장하고 있어요...';
  try {
    await migrateLegacyRecords();
    const records = currentQuiz.questions.map((question) => ({ ...question, subject: currentQuiz.subject }));
    await recordsRequest('POST', { records });
    saveStatus.textContent = `${records.length}개 문항을 저장했습니다.`;
  } catch (error) {
    console.error('퀴즈 저장 실패:', error);
    saveStatus.textContent = '저장하지 못했습니다. 입력 내용과 문항은 그대로 유지됩니다. 다시 시도해 주세요.';
    saveBtn.disabled = false;
  } finally {
    makeBtn.disabled = false;
  }
});

subjectEl.addEventListener('change', () => {
  subjectError.textContent = '';
});

noteEl.addEventListener('input', () => {
  noteError.textContent = '';
  updateCounter();
  migrateLegacyRecords().catch((error) => {
    console.error('기존 기록 이관 실패:', error);
    saveStatus.textContent = '기존 기록을 옮기지 못했습니다. 저장을 다시 시도해 주세요.';
  });
});

updateCounter();
