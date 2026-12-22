const CIRCLED_NUMBERS = ['①', '②', '③', '④'];

const subjectSelect = document.getElementById('subject-select');
const recordsEl = document.getElementById('records');
const recordsStatus = document.getElementById('records-status');
let requestVersion = 0;

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function createCard(record) {
  const card = document.createElement('article');
  card.className = 'card';

  const meta = document.createElement('p');
  meta.className = 'meta';
  meta.textContent = `만든 날짜: ${formatDate(record.createdAt)}`;

  const questionText = document.createElement('p');
  questionText.className = 'question';
  questionText.textContent = record.question;

  const optionList = document.createElement('ul');
  optionList.className = 'options';
  record.options.forEach((option, i) => {
    const item = document.createElement('li');
    item.textContent = `${CIRCLED_NUMBERS[i] || i + 1} ${option}`;
    optionList.appendChild(item);
  });

  const answerText = document.createElement('p');
  answerText.textContent = `정답: ${record.answer}`;

  const explanationText = document.createElement('p');
  explanationText.textContent = `해설: ${record.explanation}`;

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'delete';
  deleteBtn.textContent = '삭제';
  deleteBtn.addEventListener('click', async () => {
    deleteBtn.disabled = true;
    requestVersion += 1;
    recordsStatus.textContent = '문항을 삭제하고 있어요...';
    try {
      await recordsRequest('DELETE', { id: record.id });
      await renderRecords();
    } catch (error) {
      console.error('기록 삭제 실패:', error);
      recordsStatus.textContent = '삭제하지 못했습니다. 다시 시도해 주세요.';
      deleteBtn.disabled = false;
    }
  });

  const wrongExplanations = createWrongExplanations(record.options, record.answer, record.wrongExplanations);

  card.append(meta, questionText, optionList, answerText, explanationText, wrongExplanations, deleteBtn);
  return card;
}

function showMessage(message) {
  recordsEl.className = 'empty';
  recordsEl.textContent = message;
}

async function renderRecords() {
  const version = ++requestVersion;
  const subject = subjectSelect.value;
  recordsStatus.textContent = '';
  if (!subject) {
    showMessage('과목을 선택하면 문항이 표시됩니다.');
    return;
  }
  showMessage('학습 기록을 불러오고 있어요...');
  try {
    await migrateLegacyRecords();
    const { records } = await recordsRequest('GET', { subject });
    if (version !== requestVersion) return;
    if (records.length === 0) {
      showMessage('이 과목의 저장된 문항이 없습니다.');
      return;
    }
    recordsEl.className = '';
    recordsEl.textContent = '';
    records.forEach((record) => {
      recordsEl.appendChild(createCard(record));
    });
  } catch (error) {
    if (version !== requestVersion) return;
    console.error('기록 조회 실패:', error);
    showMessage('학습 기록을 불러오지 못했습니다. 다시 시도해 주세요.');
  }
}

subjectSelect.addEventListener('change', renderRecords);
renderRecords();
migrateLegacyRecords().catch((error) => {
  console.error('기존 기록 이관 실패:', error);
  recordsStatus.textContent = '기존 기록을 옮기지 못했습니다. 과목을 선택해 다시 시도해 주세요.';
});
