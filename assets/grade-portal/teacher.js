import { classNameFromStudentId, readGradeFile } from '/assets/import-grades.js';

const $ = (id) => document.getElementById(id);
const apiRoot = '/api/teacher';
const timezone = 'Asia/Shanghai';
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

let quizzes = [];
let selectedQuizId = '';
let gradeRows = [];
let gradeColumns = [];
let statistics = null;
let lookupsVisible = false;
let stagedRows = [];
let deleteTarget = null;
let gradeRequest = 0;
let fileRequest = 0;
let sessionVersion = 0;

function make(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function status(id, message = '', tone = '') {
  $(id).textContent = message;
  $(id).dataset.tone = tone;
}

function dateFieldValue(date) {
  const parts = Object.fromEntries(dateFormat.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function number(value, exact = false) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return exact ? String(value) : numberFormat.format(value);
}

function currentQuiz() {
  return quizzes.find((quiz) => String(quiz.id) === selectedQuizId);
}

function quizPath(quizId = selectedQuizId) {
  return `/quizzes/${encodeURIComponent(quizId)}`;
}

function setBusy(element, busy) {
  element.disabled = busy;
  (element.form ?? element).setAttribute('aria-busy', String(busy));
}

function showLogin(message = '', tone = 'error') {
  sessionVersion++;
  gradeRequest++;
  quizzes = [];
  gradeRows = [];
  gradeColumns = [];
  statistics = null;
  lookupsVisible = false;
  stagedRows = [];
  deleteTarget = null;
  selectedQuizId = '';
  fileRequest++;
  $('grade-search').value = '';
  renderFilters();
  renderGrades();
  renderStatistics();
  renderQuizOptions();
  renderQuizSettings();
  $('dashboard').hidden = true;
  $('logout').hidden = true;
  $('start-status').hidden = true;
  $('login-panel').hidden = false;
  for (const id of ['grade-dialog', 'import-dialog', 'delete-dialog']) if ($(id).open) $(id).close();
  $('grade-form').reset();
  $('import-form').reset();
  $('delete-description').textContent = '';
  status('delete-status');
  renderImportPreview();
  $('login-form').reset();
  status('login-status', message, tone);
}

function showDashboard() {
  $('start-status').hidden = true;
  $('login-panel').hidden = true;
  $('dashboard').hidden = false;
  $('logout').hidden = false;
  status('dashboard-status');
}

async function api(path, { method = 'GET', body } = {}) {
  const options = { method, cache: 'no-store', credentials: 'same-origin' };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(`${apiRoot}${path}`, options);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const fallback = response.status === 429 ? '尝试次数过多，请稍后再试。' : '操作未完成，请稍后重试。';
    const error = new Error(typeof result.message === 'string' ? result.message : fallback);
    error.status = response.status;
    throw error;
  }
  return result;
}

function reportError(id, error, fallback = '暂时无法完成操作，请稍后重试。') {
  if (error.status === 401 && id !== 'login-status') {
    showLogin('登录已过期，请重新登录。');
    return;
  }
  status(id, error.status ? error.message : fallback, 'error');
}

function renderQuizOptions() {
  $('quiz-select').replaceChildren(new Option('新建测验', ''), ...quizzes.map((quiz) => (
    new Option(quiz.title, String(quiz.id))
  )));
  $('quiz-select').value = selectedQuizId;
}

function renderQuizSettings(quiz) {
  $('quiz-heading').textContent = quiz ? '查询设置' : '新建测验';
  $('quiz-title').value = quiz?.title ?? '';
  $('quiz-expires').value = dateFieldValue(quiz ? new Date(quiz.expiresAt) : new Date(Date.now() + 7 * 86400000));
  $('quiz-active').checked = quiz?.active ?? true;
  $('quiz-max').value = quiz?.maxScore ?? 100;
  $('quiz-save').textContent = quiz ? '保存设置' : '创建测验';
  $('delete-quiz').hidden = !quiz;
  let label = '';
  if (quiz) {
    const open = quiz.active && new Date(quiz.expiresAt) > new Date();
    const state = open ? '查询开放中' : quiz.active ? '查询已到期' : '查询已关闭';
    label = `${state} · 截止 ${dateFormat.format(new Date(quiz.expiresAt))}`;
  }
  $('quiz-state').textContent = label;
}

async function refreshQuizList(quizId) {
  const version = sessionVersion;
  const result = await api('/quizzes');
  if (version !== sessionVersion) return;
  quizzes = result.quizzes ?? [];
  await selectQuiz(quizId ?? String(quizzes[0]?.id ?? ''));
}

async function selectQuiz(quizId) {
  gradeRequest++;
  selectedQuizId = String(quizId ?? '');
  const quiz = currentQuiz();
  if (!quiz) selectedQuizId = '';
  gradeRows = [];
  gradeColumns = [];
  statistics = null;
  $('grade-search').value = '';
  $('class-filter').replaceChildren(new Option('全部班级', ''));
  $('quiz-content').hidden = !quiz;
  renderQuizOptions();
  renderQuizSettings(quiz);
  renderGrades(Boolean(quiz));
  renderStatistics();
  if (quiz) await refreshGrades();
}

async function refreshGrades() {
  const query = ++gradeRequest;
  const quizId = selectedQuizId;
  if (!quizId) return;
  try {
    const data = await api(`${quizPath(quizId)}/grades`);
    if (query !== gradeRequest) return;
    gradeRows = data.rows ?? [];
    gradeColumns = questionColumns(gradeRows, data.questionColumns);
    statistics = data.statistics ?? null;
    renderFilters();
    renderGrades();
    renderStatistics();
  } catch (error) {
    if (query !== gradeRequest) return;
    renderGrades();
    reportError('dashboard-status', error, '暂时无法读取成绩，请刷新页面重试。');
  }
}

function renderFilters() {
  const select = $('class-filter');
  const previous = select.value;
  const classes = [...new Set(gradeRows.map(({ className }) => className || ''))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
  select.replaceChildren(new Option('全部班级', ''), ...classes.map((name) => new Option(name || '未分班', `class:${name}`)));
  if ([...select.options].some(({ value }) => value === previous)) select.value = previous;
}

function emptyRow(label, columns) {
  const row = make('tr');
  const cell = make('td', label, 'empty-cell');
  cell.colSpan = columns;
  row.append(cell);
  return row;
}

function questionColumns(rows, columns) {
  return columns ?? [...new Set(rows.flatMap(({ questionScores }) => Object.keys(questionScores ?? {})))];
}

function heading(label, className) {
  const cell = make('th', label, className);
  cell.scope = 'col';
  return cell;
}

function renderRecordColumns(id, columns, editable = false) {
  const cells = [
    ...['学号', '姓名', '班级'].map((label) => heading(label, 'identity-column')),
    heading('成绩', 'number'),
    ...columns.map((label) => heading(label, 'number question-column')),
  ];
  if (editable) {
    if (lookupsVisible) cells.push(heading('查询次数', 'number lookup-column'));
    cells.push(heading('操作', 'edit-column'));
  }
  $(id).replaceChildren(...cells);
}

function recordRow(record, columns, editable = false) {
  const row = make('tr');
  row.append(make('td', record.studentId), make('td', record.name), make('td', record.className || '未分班'),
    make('td', number(record.score, true), 'number'),
    ...columns.map((column) => make('td', number(record.questionScores?.[column], true), 'number')));
  if (editable) {
    if (lookupsVisible) row.append(make('td', number(record.lookupCount ?? 0), 'number'));
    const cell = make('td', undefined, 'edit-column');
    const edit = make('button', '修改', 'button button-quiet');
    edit.type = 'button';
    edit.setAttribute('aria-label', `修改 ${record.name} 的成绩`);
    edit.addEventListener('click', () => openGradeEditor(record));
    const remove = make('button', '删除', 'button button-quiet button-quiet-danger');
    remove.type = 'button';
    remove.setAttribute('aria-label', `删除 ${record.name} 的成绩`);
    remove.addEventListener('click', () => openDeleteDialog(record));
    cell.append(edit, remove);
    row.append(cell);
  }
  return row;
}

function renderGrades(loading = false) {
  $('lookup-note').hidden = !lookupsVisible;
  $('lookup-data').setAttribute('aria-expanded', String(lookupsVisible));
  $('lookup-data').textContent = lookupsVisible ? '隐藏查询数据' : '查询数据';
  renderRecordColumns('grade-columns', gradeColumns, true);
  const columnCount = 5 + gradeColumns.length + Number(lookupsVisible);
  if (loading) {
    $('grades-summary').textContent = '';
    $('grade-rows').replaceChildren(emptyRow('正在读取成绩…', columnCount));
    return;
  }
  const search = $('grade-search').value.trim().normalize('NFC').toLocaleLowerCase('zh-CN');
  const classFilter = $('class-filter').value;
  const shown = gradeRows.filter(({ name, studentId, className }) => {
    const sameClass = !classFilter || `class:${className || ''}` === classFilter;
    const matchesSearch = !search || `${name} ${studentId}`.toLocaleLowerCase('zh-CN').includes(search);
    return sameClass && matchesSearch;
  });
  $('grades-summary').textContent = shown.length === gradeRows.length ? `共 ${gradeRows.length} 条成绩` : `显示 ${shown.length} 条，共 ${gradeRows.length} 条成绩`;
  $('grade-rows').replaceChildren(...(shown.length ? shown.map((record) => recordRow(record, gradeColumns, true)) :
    [emptyRow(gradeRows.length ? '没有符合筛选条件的成绩。' : '暂无成绩，可以添加或导入。', columnCount)]));
}

function renderStatistics() {
  const metrics = [
    ['人数', statistics?.count ?? 0], ['平均分', statistics?.average],
    ['最高分', statistics?.max], ['最低分', statistics?.min],
  ];
  $('stats').replaceChildren(...metrics.map(([label, value]) => {
    const item = make('dl', undefined, 'metric');
    item.append(make('dt', label), make('dd', number(value)));
    return item;
  }));
  const bands = statistics?.bands ?? [];
  $('band-basis').textContent = bands.length ? `满分 ${number(currentQuiz()?.maxScore ?? 100, true)}` : '暂无分数段统计。';
  $('score-bands').replaceChildren(...bands.map(({ label, count }) => {
    const item = make('li');
    const bar = make('meter');
    bar.max = Math.max(1, statistics.count);
    bar.value = count;
    bar.setAttribute('aria-hidden', 'true');
    item.append(make('span', label), bar, make('span', `${number(count)} 人`, 'band-count'));
    return item;
  }));
  $('class-columns').replaceChildren(heading('班级'), ...['人数', '平均分', '最高分', '最低分']
    .map((label) => heading(label, 'number')), ...bands.map(({ label }) => heading(`${label} 人数`, 'number question-column')));
  const classes = statistics?.classes ?? [];
  $('class-rows').replaceChildren(...(classes.length ? classes.map(({ className, count, average, min, max, bands: classBands }) => {
    const row = make('tr');
    row.append(make('td', className || '未分班'),
      ...[count, average, max, min].map((value) => make('td', number(value), 'number')),
      ...bands.map(({ label }) => make('td', number(classBands?.find((band) => band.label === label)?.count), 'number')));
    return row;
  }) : [emptyRow('暂无分班统计。', 5 + bands.length)]));
}

function openGradeEditor(record) {
  $('grade-form').reset();
  $('grade-dialog-title').textContent = record ? '修改成绩' : '添加成绩';
  $('student-id').value = record?.studentId ?? '';
  $('student-id').readOnly = Boolean(record);
  $('student-name').value = record?.name ?? '';
  showGradeClass();
  $('score').value = record?.score ?? '';
  status('grade-status');
  $('grade-dialog').showModal();
}

function showGradeClass() {
  const studentId = $('student-id').value.trim();
  $('class-name').value = studentId ? classNameFromStudentId(studentId) || '未分班' : '';
}

function renderImportPreview() {
  const count = stagedRows.length;
  $('import-details').hidden = count === 0;
  $('import-save').disabled = count === 0;
  const columns = questionColumns(stagedRows, stagedRows.questionColumns);
  renderRecordColumns('import-columns', columns);
  const preview = stagedRows.slice(0, 8).map((row) => recordRow(row, columns));
  $('import-rows').replaceChildren(...preview);
  $('import-summary').textContent = `共 ${count} 条，预览 ${preview.length} 条。已有学号的成绩将更新。`;
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = $('password').value;
  if (!password) return;
  setBusy($('login-button'), true);
  status('login-status', '正在登录…');
  try {
    await api('/login', { method: 'POST', body: { password } });
    $('login-form').reset();
    showDashboard();
    await refreshQuizList();
  } catch (error) {
    reportError($('dashboard').hidden ? 'login-status' : 'dashboard-status', error);
  } finally {
    setBusy($('login-button'), false);
  }
});

$('logout').addEventListener('click', async () => {
  setBusy($('logout'), true);
  try {
    await api('/logout', { method: 'POST' });
    showLogin('已退出登录。', 'success');
  } catch (error) {
    reportError('dashboard-status', error, '暂时无法退出，请稍后重试。');
  } finally {
    setBusy($('logout'), false);
  }
});

$('quiz-select').addEventListener('change', (event) => {
  status('dashboard-status');
  selectQuiz(event.target.value);
});
$('new-quiz').addEventListener('click', () => {
  status('dashboard-status');
  selectQuiz('');
  $('quiz-title').focus();
});

$('quiz-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const title = $('quiz-title').value.trim();
  const expiration = new Date(`${$('quiz-expires').value}+08:00`);
  const maxScore = $('quiz-max').valueAsNumber;
  if (!title || Number.isNaN(expiration.getTime())) {
    status('dashboard-status', '请填写测验名称和有效的截止时间。', 'error');
    return;
  }
  if (!Number.isFinite(maxScore) || maxScore <= 0) {
    status('dashboard-status', '请填写大于 0 的满分。', 'error');
    $('quiz-max').focus();
    return;
  }
  const quiz = currentQuiz();
  const version = sessionVersion;
  setBusy($('quiz-save'), true);
  $('quiz-select').disabled = true;
  $('new-quiz').disabled = true;
  $('delete-quiz').disabled = true;
  status('dashboard-status', '正在保存测验…');
  try {
    const result = await api(quiz ? quizPath() : '/quizzes', {
      method: quiz ? 'PATCH' : 'POST',
      body: { title, expiresAt: expiration.toISOString(), active: $('quiz-active').checked, maxScore },
    });
    if (version !== sessionVersion) return;
    status('dashboard-status', '测验设置已保存。', 'success');
    await refreshQuizList(String(result.quiz?.id ?? result.id ?? quiz?.id ?? ''));
  } catch (error) {
    if (version === sessionVersion) reportError('dashboard-status', error);
  } finally {
    setBusy($('quiz-save'), false);
    $('quiz-select').disabled = false;
    $('new-quiz').disabled = false;
    $('delete-quiz').disabled = false;
  }
});

function openDeleteDialog(grade) {
  const quiz = currentQuiz();
  if (!quiz) return;
  deleteTarget = { quiz, grade };
  $('delete-heading').textContent = grade ? '删除成绩' : '删除测验';
  $('delete-description').textContent = grade
    ? `确认删除「${quiz.title}」中 ${grade.name}（学号 ${grade.studentId}）的这条成绩？删除后无法查询这条成绩。`
    : `删除「${quiz.title}」后，学生将无法查询该测验，该测验的所有成绩也会一并删除。此操作无法撤销。`;
  status('delete-status');
  $('delete-dialog').showModal();
}

$('delete-quiz').addEventListener('click', () => openDeleteDialog());
$('delete-cancel').addEventListener('click', () => $('delete-dialog').close());
$('delete-dialog').addEventListener('cancel', (event) => {
  if ($('delete-confirm').disabled) event.preventDefault();
});
$('delete-dialog').addEventListener('close', () => {
  deleteTarget = null;
  $('delete-description').textContent = '';
  status('delete-status');
});
$('delete-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!deleteTarget || $('delete-confirm').disabled) return;
  const { quiz, grade } = deleteTarget;
  const id = String(quiz.id);
  const path = grade ? `${quizPath(id)}/grades/${encodeURIComponent(grade.studentId)}` : quizPath(id);
  const version = sessionVersion;
  setBusy($('delete-confirm'), true);
  $('delete-cancel').disabled = true;
  status('delete-status', grade ? '正在删除成绩…' : '正在删除测验…');
  try {
    await api(path, { method: 'DELETE' });
    if (version !== sessionVersion) return;
    $('delete-dialog').close();
    if (grade) {
      status('dashboard-status', '成绩已删除。', 'success');
      if (selectedQuizId === id) {
        await refreshGrades();
        $('grade-search').focus();
      }
      return;
    }
    quizzes = quizzes.filter((quiz) => String(quiz.id) !== id);
    status('dashboard-status', '测验及其成绩已删除。', 'success');
    const next = String(quizzes[0]?.id ?? '');
    const selection = selectQuiz(next);
    $(next ? 'quiz-select' : 'quiz-title').focus();
    await selection;
  } catch (error) {
    if (version === sessionVersion) reportError('delete-status', error);
  } finally {
    setBusy($('delete-confirm'), false);
    $('delete-cancel').disabled = false;
  }
});

$('lookup-data').addEventListener('click', async () => {
  lookupsVisible = !lookupsVisible;
  renderGrades();
  if (lookupsVisible) await refreshGrades();
});
$('grade-search').addEventListener('input', () => renderGrades());
$('class-filter').addEventListener('change', () => renderGrades());
$('add-grade').addEventListener('click', () => openGradeEditor());
$('student-id').addEventListener('input', showGradeClass);
$('grade-cancel').addEventListener('click', () => { if (!$('grade-save').disabled) $('grade-dialog').close(); });
$('grade-dialog').addEventListener('cancel', (event) => { if ($('grade-save').disabled) event.preventDefault(); });
$('grade-dialog').addEventListener('close', () => { $('grade-form').reset(); });

$('grade-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const studentId = $('student-id').value.trim();
  const name = $('student-name').value.trim();
  const score = $('score').valueAsNumber;
  if (!studentId || !name || !Number.isFinite(score)) {
    status('grade-status', '请填写学号、姓名和数字成绩。', 'error');
    return;
  }
  const version = sessionVersion;
  const row = { studentId, name, score };
  setBusy($('grade-save'), true);
  status('grade-status', '正在保存成绩…');
  try {
    await api(`${quizPath()}/grades`, { method: 'PUT', body: { rows: [row] } });
    if (version !== sessionVersion) return;
    $('grade-dialog').close();
    status('dashboard-status', '成绩已保存。', 'success');
    await refreshGrades();
  } catch (error) {
    if (version === sessionVersion) reportError('grade-status', error);
  } finally {
    setBusy($('grade-save'), false);
  }
});

$('import-button').addEventListener('click', () => {
  stagedRows = [];
  $('import-form').reset();
  status('import-status');
  renderImportPreview();
  $('import-dialog').showModal();
});
$('import-dialog').addEventListener('close', () => {
  fileRequest++;
  stagedRows = [];
  $('import-form').reset();
  renderImportPreview();
});
$('import-dialog').addEventListener('cancel', (event) => {
  if ($('import-form').getAttribute('aria-busy') === 'true' && stagedRows.length) event.preventDefault();
});
$('import-cancel').addEventListener('click', () => {
  if ($('import-form').getAttribute('aria-busy') !== 'true' || !stagedRows.length) $('import-dialog').close();
});
$('grade-file').addEventListener('change', async (event) => {
  const request = ++fileRequest;
  const file = event.target.files[0];
  stagedRows = [];
  renderImportPreview();
  status('import-status', file ? '正在检查文件…' : '');
  if (!file) return;
  try {
    const parsed = await readGradeFile(file);
    if (request !== fileRequest || !$('import-dialog').open) return;
    stagedRows = parsed;
    renderImportPreview();
    status('import-status', parsed.length ? '' : '文件没有可导入的成绩。', 'error');
  } catch (error) {
    if (request === fileRequest) status('import-status', error.message || '无法读取成绩文件。', 'error');
  }
});

$('import-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!stagedRows.length) return;
  const rows = stagedRows;
  const version = sessionVersion;
  setBusy($('import-save'), true);
  $('grade-file').disabled = true;
  status('import-status', '正在导入成绩…');
  try {
    await api(`${quizPath()}/grades`, { method: 'PUT', body: { rows, questionColumns: questionColumns(rows, rows.questionColumns) } });
    if (version !== sessionVersion) return;
    $('import-dialog').close();
    status('dashboard-status', `已导入 ${rows.length} 条成绩。`, 'success');
    await refreshGrades();
  } catch (error) {
    if (version === sessionVersion) reportError('import-status', error);
  } finally {
    setBusy($('import-save'), false);
    $('grade-file').disabled = false;
    renderImportPreview();
  }
});

try {
  await api('/session');
  showDashboard();
  await refreshQuizList();
} catch (error) {
  if (error.status === 401) showLogin();
  else if ($('dashboard').hidden) showLogin('暂时无法检查登录状态，请尝试登录。');
  else reportError('dashboard-status', error);
}
