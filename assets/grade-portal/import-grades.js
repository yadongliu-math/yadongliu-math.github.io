const FILE_LIMIT = 10 * 1024 * 1024;
const XML_LIMIT = 16 * 1024 * 1024;
const GRADE_LIMIT = 500;
const SPREADSHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const HEADER_NAMES = {
  studentId: ['学号', '学生学号', '学生编号', '学生id', 'studentid', 'studentnumber', 'id'],
  name: ['姓名', '学生姓名', 'name', 'studentname'],
  className: ['班级', '教学班', '教学班级', '班级名称', 'class', 'classname', 'section', 'group'],
  score: ['总分', '最终分数', '测验成绩', '测验总分', '成绩', '分数', '得分', 'score', 'total', 'totalscore', 'finalscore', 'grade', 'mark', 'points'],
  accessCode: ['查询码', '个人查询码', '查分码', 'accesscode', 'lookupcode', 'querycode', 'code'],
};

function formatError(message) {
  throw new Error(message);
}

function decode(bytes, csv = false) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (!csv) throw error;
    return new TextDecoder('gb18030').decode(bytes);
  }
}

function invalidZip() {
  formatError('Excel 文件结构不完整。请重新保存为 .xlsx 或另存为 CSV。');
}

function readZipDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const first = Math.max(0, end - 65535);
  while (end >= first) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
    end -= 1;
  }
  if (end < first || view.getUint32(end + 4, true) !== 0) invalidZip();

  const count = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  const directoryStart = view.getUint32(end + 16, true);
  const directoryEnd = directoryStart + directorySize;
  if (count === 0 || count > 4096 || view.getUint16(end + 8, true) !== count || directoryEnd > end) invalidZip();

  const entries = new Map();
  let position = directoryStart;
  for (let index = 0; index < count; index += 1) {
    if (position + 46 > directoryEnd || view.getUint32(position, true) !== 0x02014b50) invalidZip();
    const nameLength = view.getUint16(position + 28, true);
    const extraLength = view.getUint16(position + 30, true);
    const commentLength = view.getUint16(position + 32, true);
    const next = position + 46 + nameLength + extraLength + commentLength;
    if (next > directoryEnd) invalidZip();
    const name = decode(bytes.subarray(position + 46, position + 46 + nameLength));
    if (entries.has(name)) invalidZip();
    entries.set(name, {
      flags: view.getUint16(position + 8, true),
      method: view.getUint16(position + 10, true),
      compressedSize: view.getUint32(position + 20, true),
      size: view.getUint32(position + 24, true),
      offset: view.getUint32(position + 42, true),
    });
    position = next;
  }
  return { bytes, view, entries, directoryStart };
}

async function readZipPart(zip, path) {
  const entry = zip.entries.get(path);
  if (!entry) invalidZip();
  const { flags, method, compressedSize, size, offset } = entry;
  if (flags & 1) formatError('无法读取加密 Excel。请用 Excel 解密，另存为 .xlsx 后再导入。');
  if (size > XML_LIMIT) formatError('工作表过大。请删除无关工作表或将成绩分批导入。');
  if (offset + 30 > zip.directoryStart || zip.view.getUint32(offset, true) !== 0x04034b50) invalidZip();
  const start = offset + 30 + zip.view.getUint16(offset + 26, true) + zip.view.getUint16(offset + 28, true);
  if (start + compressedSize > zip.directoryStart) invalidZip();
  const data = zip.bytes.subarray(start, start + compressedSize);
  if (method === 0 && compressedSize === size) return data;
  if (method !== 8) invalidZip();

  let decompressor;
  try {
    decompressor = new DecompressionStream('deflate-raw');
  } catch {
    formatError('当前浏览器无法解压 Excel。请更新浏览器或将成绩另存为 CSV。');
  }
  const reader = new Blob([data]).stream().pipeThrough(decompressor).getReader();
  const result = new Uint8Array(size);
  let written = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (written + value.length > size) {
        await reader.cancel();
        invalidZip();
      }
      result.set(value, written);
      written += value.length;
    }
  } catch {
    invalidZip();
  } finally {
    reader.releaseLock();
  }
  if (written !== size) invalidZip();
  return result;
}

async function readXml(zip, path, rootName) {
  const source = decode(await readZipPart(zip, path));
  if (/<!doctype/i.test(source)) invalidZip();
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.documentElement?.localName !== rootName || doc.getElementsByTagName('parsererror').length) invalidZip();
  return doc.documentElement;
}

function children(node, localName) {
  return Array.from(node?.children || []).filter((child) => child.localName === localName);
}

function child(node, localName) {
  return children(node, localName)[0];
}

function relationshipPath(relation) {
  const target = relation?.getAttribute('Target');
  if (!target || relation.getAttribute('TargetMode')?.toLowerCase() === 'external' || /[\\?#:]/.test(target)) invalidZip();
  const parts = target.startsWith('/') ? [] : ['xl'];
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) invalidZip();
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join('/');
}

function richText(container) {
  return Array.from(container?.children || []).map((item) => {
    if (item.localName === 't') return item.textContent;
    if (item.localName === 'r') return child(item, 't')?.textContent || '';
    return '';
  }).join('');
}

function numberFormats(styles) {
  const formats = new Map([[0, 'General'], [1, '0'], [49, '@']]);
  for (const item of children(child(styles, 'numFmts'), 'numFmt')) {
    formats.set(Number(item.getAttribute('numFmtId')), item.getAttribute('formatCode'));
  }
  return children(child(styles, 'cellXfs'), 'xf').map((item) => formats.get(Number(item.getAttribute('numFmtId'))));
}

function worksheetRows(worksheet, strings, formats) {
  return children(child(worksheet, 'sheetData'), 'row').map((row, index) => {
    const cells = [];
    let column = 0;
    for (const cell of children(row, 'c')) {
      const reference = cell.getAttribute('r');
      if (reference) {
        const letters = /^([A-Z]{1,3})\d+$/.exec(reference)?.[1];
        if (!letters) invalidZip();
        column = Array.from(letters).reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
      }
      if (column >= 16384) invalidZip();
      const type = cell.getAttribute('t') || 'n';
      const raw = child(cell, 'v')?.textContent || '';
      if (type === 's') {
        const text = /^\d+$/.test(raw) ? strings[Number(raw)] : undefined;
        if (text === undefined) invalidZip();
        cells[column] = text;
      } else if (type === 'inlineStr') {
        cells[column] = richText(child(cell, 'is'));
      } else if (type === 'str') {
        cells[column] = raw;
      } else if (type === 'n') {
        const style = Number(cell.getAttribute('s') || 0);
        cells[column] = { raw, number: true, format: formats.length ? formats[style] : 'General' };
      } else {
        cells[column] = { raw, invalid: !!raw };
      }
      column += 1;
    }
    return { number: Number(row.getAttribute('r')) || index + 1, cells };
  });
}

function cellValue(cell) {
  return typeof cell === 'string' ? cell : cell?.raw || '';
}

function headerKey(cell) {
  return cellValue(cell).normalize('NFKC').toLowerCase().replace(/[\s_\-–—()（）]+/g, '');
}

function headerIn(rows, sheetName = '') {
  for (let index = 0; index < Math.min(rows.length, 30); index += 1) {
    const labels = rows[index].cells.map(headerKey);
    const columns = Object.fromEntries(Object.entries(HEADER_NAMES).map(([key, aliases]) => [key, labels.findIndex((label) => aliases.includes(label))]));
    if (columns.score < 0) {
      const sheetLabel = headerKey(sheetName);
      if (sheetLabel) columns.score = labels.findIndex((label) => label === sheetLabel);
      if (columns.score < 0) columns.score = labels.findIndex((label) => /^quiz(?:[ivxlcdm]+|\d+)$/.test(label || ''));
    }
    if (columns.studentId >= 0 && columns.name >= 0 && columns.score >= 0) return { index, columns };
  }
  return null;
}

function studentIdFrom(cell, rowNumber) {
  const value = cellValue(cell).trim();
  if (cell?.invalid) formatError(`第 ${rowNumber} 行学号包含无效单元格。`);
  if (!value || !cell?.number) return value;
  const number = Number(value);
  const format = cell.format?.split(';')[0];
  if (!Number.isSafeInteger(number) || number < 0 || number >= 1e15 || !format || !/^(?:General|@|0+)$/i.test(format)) {
    formatError(`第 ${rowNumber} 行学号的 Excel 数字格式无法可靠读取，请将正确学号以文本保存。`);
  }
  return /^0+$/.test(format) ? String(number).padStart(format.length, '0') : String(number);
}

function extractGrades(rows, { index, columns }) {
  const matchedIds = new Set();
  const grades = [];
  for (const { number, cells } of rows.slice(index + 1)) {
    const studentId = studentIdFrom(cells[columns.studentId], number).normalize('NFC');
    if (!studentId) continue;
    const name = cellValue(cells[columns.name]).trim().normalize('NFC');
    const className = cellValue(cells[columns.className]).trim().normalize('NFC');
    const accessCode = cellValue(cells[columns.accessCode]).trim();
    const scoreCell = cells[columns.score];
    const scoreText = cellValue(scoreCell).trim();
    const score = Number(scoreText);
    if (studentId.length > 40) formatError(`第 ${number} 行学号超过 40 个字符。`);
    if (!name || name.length > 80 || cells[columns.name]?.invalid) formatError(`第 ${number} 行姓名为空或无效。姓名最多 80 个字符。`);
    if (className.length > 80 || cells[columns.className]?.invalid) formatError(`第 ${number} 行班级格式无效。班级最多 80 个字符。`);
    if (accessCode.length > 128 || /[\u0000-\u001f\u007f]/.test(accessCode) || cells[columns.accessCode]?.invalid) {
      formatError(`第 ${number} 行查询码格式无效。查询码最多 128 个字符。`);
    }
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(scoreText) || !Number.isFinite(score) || score < 0 || scoreCell?.invalid) {
      formatError(`第 ${number} 行总分必须是非负数字。若该单元格使用公式，请先在 Excel 中计算并保存。`);
    }
    if (matchedIds.has(studentId)) formatError(`第 ${number} 行学号重复。请检查成绩表。`);
    matchedIds.add(studentId);
    grades.push({ studentId, name, className, score, ...(accessCode ? { accessCode } : {}) });
    if (grades.length > GRADE_LIMIT) formatError(`每次最多导入 ${GRADE_LIMIT} 条成绩，请分批上传。`);
  }
  if (!grades.length) formatError('找到了表头，但没有可导入的学生成绩。');
  return grades;
}

async function readExcel(bytes) {
  const zip = readZipDirectory(bytes);
  const [workbook, rels] = await Promise.all([
    readXml(zip, 'xl/workbook.xml', 'workbook'),
    readXml(zip, 'xl/_rels/workbook.xml.rels', 'Relationships'),
  ]);
  if (workbook.namespaceURI !== SPREADSHEET_NS && workbook.namespaceURI !== 'http://purl.oclc.org/ooxml/spreadsheetml/main') invalidZip();
  const relationships = children(rels, 'Relationship');
  const byId = new Map(relationships.map((item) => [item.getAttribute('Id'), item]));
  const loadResource = (kind, filename, root) => {
    const item = relationships.find((relation) => relation.getAttribute('Type')?.endsWith(`/${kind}`));
    const path = item ? relationshipPath(item) : filename;
    return zip.entries.has(path) ? readXml(zip, path, root) : null;
  };
  const [shared, styles] = await Promise.all([
    loadResource('sharedStrings', 'xl/sharedStrings.xml', 'sst'),
    loadResource('styles', 'xl/styles.xml', 'styleSheet'),
  ]);
  const strings = children(shared, 'si').map(richText);
  const formats = numberFormats(styles);
  const sheets = children(child(workbook, 'sheets'), 'sheet');
  const preferred = sheets.find((sheet) => /^quiz(?:i|1)$/.test(headerKey(sheet.getAttribute('name') || '')));
  const visible = sheets.filter((sheet) => sheet !== preferred && !['hidden', 'veryHidden'].includes(sheet.getAttribute('state')));
  for (const sheet of preferred ? [preferred, ...visible] : visible) {
    const relationshipId = Array.from(sheet.attributes).find((item) => item.localName === 'id')?.value;
    const relation = byId.get(relationshipId);
    if (!relation?.getAttribute('Type')?.endsWith('/worksheet')) continue;
    const worksheet = await readXml(zip, relationshipPath(relation), 'worksheet');
    const rows = worksheetRows(worksheet, strings, formats);
    const header = headerIn(rows, sheet.getAttribute('name'));
    if (header) return extractGrades(rows, header);
  }
  formatError('工作簿中找不到「学号」「姓名」「总分」列。总分也可以使用 Excel 中的「Quiz I」列。');
}

function readCsvRows(source, delimiter, maxRows = Infinity) {
  const rows = [];
  let fields = [];
  let field = '';
  let quoted = false;
  let closedQuote = false;
  let line = 1;
  let rowStart = 1;
  const finishField = () => {
    fields.push(field);
    field = '';
    closedQuote = false;
  };
  const finishRow = () => {
    finishField();
    rows.push({ number: rowStart, cells: fields });
    fields = [];
    rowStart = line + 1;
  };
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else {
        field += character;
      }
    } else if (character === delimiter) {
      finishField();
    } else if (character === '\n') {
      finishRow();
      if (rows.length >= maxRows) return rows;
    } else if (character === '"' && !field.trim() && !closedQuote) {
      field = '';
      quoted = true;
    } else if (character === '"' || (closedQuote && !/\s/.test(character))) {
      formatError(`CSV 第 ${line} 行的引号格式无效。`);
    } else if (!closedQuote) {
      field += character;
    }
    if (character === '\n') line += 1;
  }
  if (quoted) formatError(`CSV 第 ${rowStart} 行的引号未闭合。`);
  if (field || fields.length || closedQuote) finishRow();
  return rows;
}

function readCsv(bytes) {
  const source = decode(bytes, true).replace(/\r\n?/g, '\n');
  let firstError;
  for (const delimiter of [',', '\t', ';']) {
    let header;
    try {
      header = headerIn(readCsvRows(source, delimiter, 30));
    } catch (error) {
      firstError ||= error;
    }
    if (header) return extractGrades(readCsvRows(source, delimiter), header);
  }
  if (firstError) throw firstError;
  formatError('CSV 表头需要包含「学号」「姓名」「总分」三列。班级和查询码可以留空。');
}

export async function readGradeFile(file) {
  if (!file || !/\.(?:csv|xlsx)$/i.test(file.name || '')) formatError('请选择 .xlsx 或 .csv 成绩文件。');
  if (file.size === 0) formatError('所选文件为空。');
  if (file.size > FILE_LIMIT) formatError('文件不能超过 10 MB，请分批导入。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.csv$/i.test(file.name)) return readCsv(bytes);
  return readExcel(bytes);
}
