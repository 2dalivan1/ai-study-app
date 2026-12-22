function createAnswerExplanation(options, answer, explanation) {
  const box = document.createElement('div');
  box.className = 'answer-explanation';

  const title = document.createElement('h4');
  title.textContent = '정답 해설';

  const index = Array.isArray(options) ? options.indexOf(answer) : -1;
  const answerText = document.createElement('strong');
  answerText.textContent = index >= 0 ? `${index + 1}. ${answer}` : answer;

  const detail = document.createElement('p');
  detail.textContent = explanation;

  box.append(title, answerText, detail);
  return box;
}

function hasWrongExplanations(options, answer, reasons) {
  return Array.isArray(options) &&
    options.length === 4 &&
    options.every((option) => typeof option === 'string' && option.trim()) &&
    new Set(options.map((option) => option.trim())).size === 4 &&
    options.includes(answer) &&
    Array.isArray(reasons) &&
    reasons.length === options.length &&
    reasons.every((reason, index) => options[index] === answer
      ? reason === null
      : typeof reason === 'string' && reason.trim());
}

function createWrongExplanations(options, answer, reasons) {
  const box = document.createElement('div');
  box.className = 'wrong-explanations';

  const title = document.createElement('h4');
  title.textContent = '오답 해설';
  box.appendChild(title);

  if (!hasWrongExplanations(options, answer, reasons)) {
    const message = document.createElement('p');
    message.textContent = '이전에 저장한 문항에는 오답 해설이 없습니다.';
    box.appendChild(message);
    return box;
  }

  const list = document.createElement('ul');
  reasons.forEach((reason, index) => {
    if (reason === null) {
      return;
    }
    const item = document.createElement('li');
    const choice = document.createElement('strong');
    choice.textContent = `${index + 1}. ${options[index]}`;
    const detail = document.createElement('p');
    detail.textContent = reason;
    item.append(choice, detail);
    list.appendChild(item);
  });
  box.appendChild(list);
  return box;
}
