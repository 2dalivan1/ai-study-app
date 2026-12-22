const MAX_NOTE_LENGTH = 1000;
const MIN_COUNT = 3;
const MAX_COUNT = 30;
const BATCH_MAX = 10;
const EXTRA_ROUNDS_FOR_DUPLICATES = 3;
const MAX_RATE_LIMIT_WAITS = 12;
const MAX_WAIT_SECONDS = 60;
const GENERATE_FAILURE = '퀴즈를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.';

const subjectEl = document.getElementById('subject');
const noteEl = document.getElementById('note');
const countEl = document.getElementById('count');
const modeEl = document.getElementById('mode');
const timerGoalEl = document.getElementById('timer-goal');
const makeBtn = document.getElementById('make-btn');
const subjectError = document.getElementById('subject-error');
const noteError = document.getElementById('note-error');
const countError = document.getElementById('count-error');
const noteCounter = document.getElementById('note-counter');
const statusEl = document.getElementById('status');
const resultEl = document.getElementById('result');
const quizBar = document.getElementById('quiz-bar');
const timerDisplay = document.getElementById('timer-display');
const timerStopBtn = document.getElementById('timer-stop-btn');
const scoreEl = document.getElementById('score');
const submitBtn = document.getElementById('submit-btn');
const saveBtn = document.getElementById('save-btn');
const saveStatus = document.getElementById('save-status');

const CIRCLED_NUMBERS = ['①', '②', '③', '④'];

let currentQuiz = null;
let quizSerial = 0;
const timer = { start: 0, goalSeconds: 0, intervalId: null, running: false };

function updateCounter() {
  noteCounter.textContent = `${noteEl.value.length.toLocaleString()} / ${MAX_NOTE_LENGTH.toLocaleString()}자`;
}

function validate() {
  const subject = subjectEl.value;
  const note = noteEl.value.trim();
  const count = Number(countEl.value);
  const countValid = Number.isInteger(count) && count >= MIN_COUNT && count <= MAX_COUNT;

  subjectError.textContent = subject ? '' : '과목을 선택해 주세요.';
  noteError.textContent = note ? '' : '공부한 내용을 입력해 주세요.';
  countError.textContent = countValid ? '' : `문항 수는 ${MIN_COUNT}~${MAX_COUNT} 사이의 정수로 입력해 주세요.`;

  if (!subject || !note || !countValid) {
    return null;
  }
  return {
    subject,
    note,
    count,
    mode: modeEl.value === 'exam' ? 'exam' : 'study',
    timerGoal: Number(timerGoalEl.value) || 0,
  };
}

// Size of the next request: spread what is left evenly over batches of at most BATCH_MAX (e.g. 11 -> 6, then 5).
function nextBatchSize(remaining) {
  const batches = Math.ceil(remaining / BATCH_MAX);
  return Math.max(MIN_COUNT, Math.ceil(remaining / batches));
}

function normalizeQuestion(text) {
  return text.replace(/[\s.,!?·~"'“”‘’()[\]{}:;-]/g, '').toLowerCase();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isValidQuestion(question) {
  return typeof question?.question === 'string' && question.question.trim() &&
    typeof question.explanation === 'string' && question.explanation.trim() &&
    typeof question.answer === 'string' &&
    Array.isArray(question.choices) && question.choices.length === 4 &&
    question.choices.every((choice) => typeof choice === 'string' && choice.trim()) &&
    hasWrongExplanations(question.choices, question.answer, question.wrongExplanations);
}

async function requestBatch({ subject, note }, size, avoid, onWait) {
  for (let waits = 0; ; waits += 1) {
    const response = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject, note, count: size, avoid }),
    });
    const data = await response.json();
    if (response.status === 429 && waits < MAX_RATE_LIMIT_WAITS) {
      const seconds = Math.min(Math.max(Number(data?.retryAfter) || 10, 1), MAX_WAIT_SECONDS);
      onWait(seconds);
      await sleep(seconds * 1000);
      continue;
    }
    if (!response.ok) {
      throw new Error(typeof data?.error === 'string' && data.error.trim() ? data.error : GENERATE_FAILURE);
    }
    if (!Array.isArray(data?.questions) || data.questions.length !== size || !data.questions.every(isValidQuestion)) {
      throw new Error('서버에서 올바르지 않은 문항을 받았습니다. 다시 시도해 주세요.');
    }
    return data.questions.map(({ question, choices, answer, explanation, wrongExplanations }) => ({
      question, options: choices, answer, explanation, wrongExplanations,
    }));
  }
}

function formatSeconds(total) {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function elapsedSeconds() {
  return Math.max(0, Math.floor((Date.now() - timer.start) / 1000));
}

function renderTimer() {
  const elapsed = elapsedSeconds();
  const over = elapsed > timer.goalSeconds;
  const parts = [`⏱ ${formatSeconds(elapsed)} / 목표 ${formatSeconds(timer.goalSeconds)}`];
  if (over) parts.push('목표 시간 초과');
  if (!timer.running) parts.push('정지됨');
  timerDisplay.textContent = parts.join(' · ');
  timerDisplay.classList.toggle('over', over);
}

function stopTimer() {
  if (!timer.running) return;
  clearInterval(timer.intervalId);
  timer.running = false;
  timerStopBtn.hidden = true;
  renderTimer();
}

function startTimer(goalMinutes, mode) {
  if (timer.running) {
    clearInterval(timer.intervalId);
    timer.running = false;
  }
  quizBar.hidden = !goalMinutes;
  if (!goalMinutes) return;
  timer.start = Date.now();
  timer.goalSeconds = goalMinutes * 60;
  timer.running = true;
  timer.intervalId = setInterval(renderTimer, 1000);
  timerStopBtn.hidden = mode === 'exam';
  renderTimer();
}

function createOptionList(question, index, mode) {
  const optionList = document.createElement('ul');
  optionList.className = 'options';
  const items = [];
  const inputs = [];
  question.options.forEach((option, i) => {
    const item = document.createElement('li');
    const label = `${CIRCLED_NUMBERS[i] || i + 1} ${option}`;
    if (mode === 'exam') {
      const choiceLabel = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = `quiz-${quizSerial}-q${index}`;
      input.value = String(i);
      const text = document.createElement('span');
      text.textContent = label;
      choiceLabel.append(input, text);
      item.appendChild(choiceLabel);
      inputs.push(input);
    } else {
      item.textContent = label;
    }
    items.push(item);
    optionList.appendChild(item);
  });
  return { optionList, items, inputs };
}

function createCard(question, index, mode) {
  const card = document.createElement('article');
  card.className = 'card';

  const title = document.createElement('h3');
  title.textContent = `${index + 1}번`;

  const questionText = document.createElement('p');
  questionText.className = 'question';
  questionText.textContent = question.question;

  const { optionList, items, inputs } = createOptionList(question, index, mode);

  const answerBox = document.createElement('div');
  answerBox.className = 'answer';
  answerBox.hidden = true;
  answerBox.append(
    createAnswerExplanation(question.options, question.answer, question.explanation),
    createWrongExplanations(question.options, question.answer, question.wrongExplanations),
  );

  card.append(title, questionText, optionList);

  if (mode === 'study') {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'toggle';
    toggle.textContent = '정답·해설 보기';
    toggle.addEventListener('click', () => {
      answerBox.hidden = !answerBox.hidden;
      toggle.textContent = answerBox.hidden ? '정답·해설 보기' : '정답·해설 숨기기';
    });
    card.appendChild(toggle);
  }

  card.appendChild(answerBox);
  return { card, title, items, inputs, answerBox, question };
}

function renderQuiz(questions, mode) {
  quizSerial += 1;
  resultEl.textContent = '';
  resultEl.classList.remove('empty');
  const cards = questions.map((question, index) => {
    const view = createCard(question, index, mode);
    resultEl.appendChild(view.card);
    return view;
  });
  scoreEl.hidden = true;
  scoreEl.textContent = '';
  submitBtn.hidden = mode !== 'exam';
  submitBtn.disabled = false;
  return cards;
}

function gradeQuiz() {
  if (!currentQuiz || currentQuiz.mode !== 'exam' || currentQuiz.submitted) return;
  const unanswered = currentQuiz.cards.filter((view) => !view.inputs.some((input) => input.checked)).length;
  if (unanswered > 0 && !currentQuiz.confirmUnanswered) {
    currentQuiz.confirmUnanswered = true;
    statusEl.textContent = `${unanswered}문항을 풀지 않았어요. 그대로 제출하려면 한 번 더 눌러 주세요.`;
    return;
  }

  let correct = 0;
  for (const view of currentQuiz.cards) {
    const answerIndex = view.question.options.indexOf(view.question.answer);
    const selected = view.inputs.findIndex((input) => input.checked);
    view.items[answerIndex].classList.add('correct');
    if (selected >= 0 && selected !== answerIndex) view.items[selected].classList.add('incorrect');
    view.inputs.forEach((input) => { input.disabled = true; });
    view.answerBox.hidden = false;

    const badge = document.createElement('span');
    const result = selected < 0 ? 'unanswered' : selected === answerIndex ? 'right' : 'wrong';
    badge.className = `result-badge ${result}`;
    badge.textContent = { right: '정답', wrong: '오답', unanswered: '미응답' }[result];
    view.title.appendChild(badge);
    if (result === 'right') correct += 1;
  }

  currentQuiz.submitted = true;
  submitBtn.hidden = true;
  const wasTiming = timer.running;
  stopTimer();
  const total = currentQuiz.cards.length;
  const timeText = wasTiming ? ` · 걸린 시간 ${formatSeconds(elapsedSeconds())}` : '';
  scoreEl.textContent = `점수 ${correct} / ${total} (${Math.round((correct / total) * 100)}점)${timeText}`;
  scoreEl.hidden = false;
  statusEl.textContent = '채점했습니다. 정답과 해설을 확인해 보세요.';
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
  const wasSubmitDisabled = submitBtn.disabled;
  let generated = false;
  saveBtn.disabled = true;
  submitBtn.disabled = true;
  makeBtn.disabled = true;
  const questions = [];
  const seen = new Set();
  const progress = () => (input.count > BATCH_MAX ? ` (${questions.length}/${input.count})` : '');
  const maxRounds = Math.ceil(input.count / BATCH_MAX) + EXTRA_ROUNDS_FOR_DUPLICATES;
  statusEl.textContent = `문항 생성 중...${progress()}`;
  try {
    for (let round = 0; round < maxRounds && questions.length < input.count; round += 1) {
      const remaining = input.count - questions.length;
      const avoid = questions.map((q) => q.question.slice(0, 300)).slice(-30);
      const batch = await requestBatch(input, nextBatchSize(remaining), avoid, (seconds) => {
        statusEl.textContent = `요청이 많아 ${seconds}초 기다린 뒤 이어서 만들어요...${progress()}`;
      });
      for (const item of batch) {
        const key = normalizeQuestion(item.question);
        if (seen.has(key) || questions.length >= input.count) continue;
        seen.add(key);
        questions.push(item);
      }
      statusEl.textContent = `문항 생성 중...${progress()}`;
    }
    const cards = renderQuiz(questions, input.mode);
    currentQuiz = { subject: input.subject, questions, mode: input.mode, cards, submitted: false, confirmUnanswered: false };
    generated = true;
    startTimer(input.timerGoal, input.mode);
    saveBtn.hidden = false;
    saveBtn.disabled = false;
    saveStatus.textContent = '';
    const shortfall = questions.length < input.count
      ? ` 공부 내용이 짧아 겹치지 않는 문항을 ${questions.length}개만 만들었어요.`
      : '';
    statusEl.textContent = (input.mode === 'exam'
      ? `${questions.length}문항을 만들었습니다. 다 풀면 [제출하고 채점하기]를 눌러 주세요.`
      : `${questions.length}문항을 만들었습니다.`) + shortfall;
  } catch (error) {
    console.error('퀴즈 생성 실패:', error);
    statusEl.textContent = error instanceof TypeError || error instanceof SyntaxError
      ? GENERATE_FAILURE
      : error.message;
  } finally {
    makeBtn.disabled = false;
    if (!generated) {
      saveBtn.disabled = wasSaveDisabled;
      submitBtn.disabled = wasSubmitDisabled;
    }
  }
});

submitBtn.addEventListener('click', gradeQuiz);
timerStopBtn.addEventListener('click', stopTimer);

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
});

countEl.addEventListener('input', () => {
  countError.textContent = '';
});

updateCounter();
migrateLegacyRecords().catch((error) => {
  console.error('기존 기록 이관 실패:', error);
  saveStatus.textContent = '기존 기록을 옮기지 못했습니다. 저장을 다시 시도해 주세요.';
});
