const form = document.querySelector('#lookup-form');
const quiz = document.querySelector('#quiz');
const nameInput = document.querySelector('#student-name');
const idInput = document.querySelector('#student-id');
const codeInput = document.querySelector('#access-code');
const submit = document.querySelector('#submit');
const error = document.querySelector('#error');
const status = document.querySelector('#status');
const demo = document.querySelector('#fill-demo');
const lookupView = document.querySelector('#lookup-view');
const resultView = document.querySelector('#result-view');
const resultTitle = document.querySelector('#result-title');
const studentSummary = document.querySelector('#student-summary');
const scores = document.querySelector('#scores');
const quizListUrl = new URL('quizzes', form.action);
const fields = [
  { input: nameInput, errorMessage: document.querySelector('#name-error') },
  { input: idInput, errorMessage: document.querySelector('#id-error') },
  { input: codeInput, errorMessage: document.querySelector('#code-error') },
];
let activeRequest = null;
let quizListRequest = 0;

function setFieldInvalid({ input, errorMessage }, invalid) {
  errorMessage.hidden = !invalid;
  if (invalid) {
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', errorMessage.id);
  } else {
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }
}

function setError(message = '') {
  error.hidden = !message;
  error.textContent = message;
}

function setLoading(loading) {
  submit.disabled = loading || !quiz.value;
  submit.textContent = loading ? '查询中…' : '查询成绩';
  form.setAttribute('aria-busy', String(loading));
  status.textContent = loading ? '正在查询成绩。' : '';
}

function clearPendingLookup() {
  activeRequest?.abort();
  activeRequest = null;
  setLoading(false);
  setError();
}

function updateQuizControls() {
  demo.hidden = quiz.value !== '1';
  setLoading(false);
}

async function loadQuizzes() {
  const requestId = ++quizListRequest;
  const selectedId = quiz.value;
  quiz.disabled = true;
  submit.disabled = true;
  demo.hidden = true;
  try {
    const response = await fetch(quizListUrl, { cache: 'no-store', credentials: 'omit' });
    if (!response.ok) throw new Error('Quiz list unavailable');
    const { quizzes } = await response.json();
    if (requestId !== quizListRequest) return;
    const options = quizzes.map(({ id, title }) => new Option(title, String(id)));
    quiz.replaceChildren(...(options.length ? options : [new Option('当前没有开放的测验', '')]));
    if (options.some((option) => option.value === selectedId)) quiz.value = selectedId;
    quiz.disabled = options.length === 0;
  } catch {
    if (requestId !== quizListRequest) return;
    quiz.replaceChildren(new Option('暂时无法加载测验', ''));
  }
  updateQuizControls();
}

function clearIdentity() {
  for (const field of fields) {
    field.input.value = '';
    setFieldInvalid(field, false);
  }
}

function showResult(record, demonstration) {
  studentSummary.textContent = record.name + ' · 学号 ' + record.maskedId + (demonstration ? ' · 虚构成绩' : '');
  scores.replaceChildren(...record.quizzes.map(({ title, score }) => {
    const item = document.createElement('li');
    item.className = 'score';
    const label = document.createElement('span');
    label.className = 'score-name';
    label.textContent = title;
    const value = document.createElement('strong');
    value.className = 'score-value';
    value.textContent = score;
    item.append(label, value);
    return item;
  }));
  clearIdentity();
  lookupView.hidden = true;
  resultView.hidden = false;
  resultTitle.focus();
}

for (const field of fields) {
  field.input.addEventListener('input', () => {
    setFieldInvalid(field, false);
    clearPendingLookup();
  });
}

quiz.addEventListener('change', () => {
  clearPendingLookup();
  updateQuizControls();
});

demo.addEventListener('click', () => {
  clearPendingLookup();
  for (const field of fields) setFieldInvalid(field, false);
  nameInput.value = '演示同学';
  idInput.value = '00010001';
  codeInput.value = 'QUIZ-DEMO-2026';
  submit.focus();
});

document.querySelector('#reset').addEventListener('click', () => {
  resultView.hidden = true;
  studentSummary.textContent = '';
  scores.replaceChildren();
  lookupView.hidden = false;
  nameInput.focus();
  loadQuizzes();
});

window.addEventListener('pagehide', () => {
  clearPendingLookup();
  clearIdentity();
  studentSummary.textContent = '';
  scores.replaceChildren();
  resultView.hidden = true;
  lookupView.hidden = false;
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) loadQuizzes();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearPendingLookup();
  const quizId = quiz.value;
  if (!quizId) return;
  const name = nameInput.value.trim();
  const studentId = idInput.value.trim();
  const accessCode = codeInput.value.trim();
  const missing = fields.find(({ input }) => !input.value.trim());
  for (const field of fields) setFieldInvalid(field, !field.input.value.trim());
  if (missing) {
    missing.input.focus();
    return;
  }

  const request = new AbortController();
  activeRequest = request;
  setLoading(true);

  try {
    const response = await fetch(form.action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quizId, name, studentId, accessCode }),
      signal: request.signal,
      cache: 'no-store',
      credentials: 'omit',
    });
    if (activeRequest !== request) return;
    if (response.status === 410) {
      setError('该测验已结束查询。');
      await loadQuizzes();
      return;
    }
    if (response.status === 404) {
      setError('未查询到匹配的成绩，请核对测验、姓名、学号和查询码。');
      await loadQuizzes();
      return;
    }
    if (!response.ok) throw new Error('Lookup failed');
    const record = await response.json();
    if (activeRequest === request) showResult(record, quizId === '1' && accessCode === 'QUIZ-DEMO-2026');
  } catch {
    if (activeRequest === request) setError('暂时无法查询，请稍后重试。');
  } finally {
    if (activeRequest === request) {
      activeRequest = null;
      setLoading(false);
    }
  }
});

loadQuizzes();
