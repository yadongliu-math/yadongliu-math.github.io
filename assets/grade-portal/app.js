const form = document.querySelector('#lookup-form');
const quiz = document.querySelector('#quiz');
const quizRecovery = document.querySelector('#quiz-recovery');
const quizLoadStatus = document.querySelector('#quiz-load-status');
const quizFallback = document.querySelector('#quiz-fallback');
const nameInput = document.querySelector('#student-name');
const idInput = document.querySelector('#student-id');
const emailVerification = document.querySelector('#email-verification');
const emailDestination = document.querySelector('#email-destination');
const emailStatus = document.querySelector('#email-status');
const codeInput = document.querySelector('#email-code');
const sendCode = document.querySelector('#send-code');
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
const sendCodeUrl = new URL('verification/send', form.action);
const nameField = { input: nameInput, errorMessage: document.querySelector('#name-error') };
const idField = { input: idInput, errorMessage: document.querySelector('#id-error') };
const codeField = { input: codeInput, errorMessage: document.querySelector('#code-error'), descriptionId: emailDestination.id };
const schoolStudentId = /^(?:[0-9]{5}|[0-9]{8,40})$/;
const verificationErrors = new Set(['verification_required', 'invalid_email_code', 'email_throttled']);
let activeRequest = null;
let quizListRequest = null;
let quizzesRequiringVerification = new Set();
let emailRequest = null;
let resendAt = 0;
let resendTimer = null;

if (quizListUrl.origin !== window.location.origin) {
  quizFallback.href = new URL('/', quizListUrl).href;
  quizFallback.hidden = false;
}

function setFieldInvalid({ input, errorMessage, descriptionId }, invalid) {
  errorMessage.hidden = !invalid;
  if (invalid) {
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', descriptionId ? `${descriptionId} ${errorMessage.id}` : errorMessage.id);
  } else {
    input.removeAttribute('aria-invalid');
    if (descriptionId) input.setAttribute('aria-describedby', descriptionId);
    else input.removeAttribute('aria-describedby');
  }
}

function setError(message = '') {
  error.hidden = !message;
  error.textContent = message;
}

function setLoading(loading) {
  submit.disabled = loading || quiz.disabled || !quiz.value;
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

function verificationRequired() {
  return quizzesRequiringVerification.has(quiz.value);
}

function updateEmailDestination() {
  const studentId = idInput.value.trim();
  emailDestination.textContent = schoolStudentId.test(studentId)
    ? `验证码将发送至 ${studentId}@njnu.edu.cn。` : '验证码将发送至学号@njnu.edu.cn。';
}

function setEmailStatus(message = '') {
  emailStatus.hidden = !message;
  emailStatus.textContent = message;
}

function renderSendButton() {
  const seconds = Math.ceil((resendAt - Date.now()) / 1000);
  sendCode.disabled = !verificationRequired() || quiz.disabled || Boolean(emailRequest) || seconds > 0;
  sendCode.textContent = '发送验证码';
  if (emailRequest) sendCode.textContent = '发送中…';
  else if (seconds > 0) sendCode.textContent = `${seconds} 秒后重发`;
  if (seconds <= 0) {
    clearInterval(resendTimer);
    resendTimer = null;
  }
}

function setResendDelay(response, data) {
  const seconds = Number(response.headers.get('Retry-After') || data.retryAfter);
  resendAt = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000;
  clearInterval(resendTimer);
  resendTimer = setInterval(renderSendButton, 1000);
}

function clearVerification() {
  emailRequest?.abort();
  emailRequest = null;
  resendAt = 0;
  codeInput.value = '';
  setFieldInvalid(codeField, false);
  setEmailStatus();
  updateEmailDestination();
  renderSendButton();
}

function validateIdentity() {
  const identity = { quizId: quiz.value, name: nameInput.value.trim(), studentId: idInput.value.trim() };
  const invalidId = verificationRequired() && !schoolStudentId.test(identity.studentId);
  idField.errorMessage.textContent = invalidId && identity.studentId ? '请输入完整的数字学号或工号。' : '请输入学号。';
  setFieldInvalid(nameField, !identity.name);
  setFieldInvalid(idField, !identity.studentId || invalidId);
  if (!identity.name) nameInput.focus();
  else if (!identity.studentId || invalidId) idInput.focus();
  else return identity;
  return null;
}

function post(url, body, signal) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
    cache: 'no-store',
    credentials: 'omit',
  });
}

async function readResponse(response) {
  try {
    return await response.json() || {};
  } catch {
    return {};
  }
}

function updateQuizControls() {
  demo.hidden = quiz.value !== '1';
  const required = verificationRequired();
  emailVerification.hidden = !required;
  codeInput.disabled = !required;
  codeInput.required = required;
  renderSendButton();
  setLoading(false);
}

async function fetchQuizList(signal) {
  const response = await fetch(quizListUrl, { cache: 'no-store', credentials: 'omit', signal });
  if (!response.ok) throw new Error('Quiz list unavailable');
  return (await response.json()).quizzes;
}

async function loadQuizzes() {
  quizListRequest?.abort();
  const request = new AbortController();
  quizListRequest = request;
  const timeout = setTimeout(() => request.abort(), 8000);
  const selectedId = quiz.value;
  const wasRequired = verificationRequired();
  quiz.disabled = true;
  submit.disabled = true;
  demo.hidden = true;
  quizRecovery.hidden = true;
  if (!selectedId) quiz.replaceChildren(new Option('正在加载测验…', ''));
  quizLoadStatus.textContent = '正在加载测验。';
  renderSendButton();
  try {
    const quizzes = await fetchQuizList(request.signal).catch(error => {
      if (request.signal.aborted) throw error;
      return fetchQuizList(request.signal);
    });
    if (quizListRequest !== request) return;
    quizzesRequiringVerification = new Set(quizzes.filter(({ requiresEmailVerification }) => requiresEmailVerification === true)
      .map(({ id }) => String(id)));
    const options = quizzes.map(({ id, title }) => new Option(title, String(id)));
    quiz.replaceChildren(...(options.length ? options : [new Option('当前没有开放的测验', '')]));
    if (options.some((option) => option.value === selectedId)) quiz.value = selectedId;
    quiz.disabled = options.length === 0;
    quizLoadStatus.textContent = options.length ? '测验已加载。' : '当前没有开放的测验。';
  } catch {
    if (quizListRequest !== request) return;
    quizzesRequiringVerification.clear();
    quiz.replaceChildren(new Option('暂时无法加载测验', ''));
    quizLoadStatus.textContent = '暂时无法加载测验，请重试。';
    quizRecovery.hidden = false;
  } finally {
    clearTimeout(timeout);
    if (quizListRequest === request) {
      quizListRequest = null;
      if (selectedId !== quiz.value || wasRequired !== verificationRequired()) clearVerification();
      updateQuizControls();
    }
  }
}

function recoverQuizList() {
  if (!quizListRequest && !quizRecovery.hidden && !lookupView.hidden) loadQuizzes();
}

function clearIdentity() {
  for (const field of [nameField, idField]) {
    field.input.value = '';
    setFieldInvalid(field, false);
  }
  clearVerification();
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

for (const field of [nameField, idField]) {
  field.input.addEventListener('input', () => {
    setFieldInvalid(field, false);
    clearPendingLookup();
    clearVerification();
  });
}

codeInput.addEventListener('input', () => {
  setFieldInvalid(codeField, false);
  clearPendingLookup();
});

quiz.addEventListener('change', () => {
  clearPendingLookup();
  clearVerification();
  updateQuizControls();
});

demo.addEventListener('click', () => {
  clearPendingLookup();
  clearIdentity();
  nameInput.value = '演示同学';
  idInput.value = '00010001';
  submit.focus();
});

sendCode.addEventListener('click', async () => {
  if (sendCode.disabled) return;
  clearPendingLookup();
  const identity = validateIdentity();
  if (!identity) return;

  codeInput.value = '';
  setFieldInvalid(codeField, false);
  const request = new AbortController();
  emailRequest = request;
  renderSendButton();
  setEmailStatus('正在请求验证码…');
  try {
    const response = await post(sendCodeUrl, identity, request.signal);
    const data = await readResponse(response);
    if (emailRequest !== request) return;
    if (response.ok || response.status === 429) {
      setResendDelay(response, data);
      setEmailStatus(response.status === 429 ? '发送请求过于频繁，请稍后再试。' : '如资料匹配，请到学校邮箱查收验证码。');
    } else {
      setEmailStatus('暂时无法发送验证码，请稍后重试。');
    }
  } catch {
    if (emailRequest === request) setEmailStatus('暂时无法发送验证码，请稍后重试。');
  } finally {
    if (emailRequest === request) {
      emailRequest = null;
      renderSendButton();
    }
  }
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
  const pendingQuizzes = quizListRequest;
  quizListRequest = null;
  pendingQuizzes?.abort();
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
document.querySelector('#retry-quiz-list').addEventListener('click', recoverQuizList);
window.addEventListener('online', recoverQuizList);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') recoverQuizList();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearPendingLookup();
  if (quiz.disabled || !quiz.value) return;
  const identity = validateIdentity();
  if (!identity) return;
  const required = verificationRequired();
  if (required) {
    identity.code = codeInput.value.trim();
    const invalid = !/^[0-9]{6}$/.test(identity.code);
    setFieldInvalid(codeField, invalid);
    if (invalid) {
      codeInput.focus();
      return;
    }
  }

  const request = new AbortController();
  activeRequest = request;
  setLoading(true);

  try {
    const response = await post(form.action, identity, request.signal);
    const record = await readResponse(response);
    if (activeRequest !== request) return;
    if (verificationErrors.has(record.error)) {
      if (!required) await loadQuizzes();
      if (activeRequest !== request) return;
      setError(record.message || '验证码无效或已过期，请检查后重试。');
      if (verificationRequired()) codeInput.focus();
      return;
    }
    if (response.status === 429) {
      setError('尝试次数过多，请稍后再试。');
      return;
    }
    if (response.status === 410) {
      setError('该测验已结束查询。');
      await loadQuizzes();
      return;
    }
    if (response.status === 404) {
      setError('未查询到匹配的成绩，请核对测验、姓名和学号。');
      await loadQuizzes();
      return;
    }
    if (!response.ok) throw new Error('Lookup failed');
    showResult(record, record.quizzes.every(({ title }) => title.endsWith('（演示）')));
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
