
'use strict';
const { accessSync } = require('node:fs');
const path = require('node:path');
const { canonicalDepartment, canonicalProgram } = require('../functions/student-records-model.js');

const text = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const words = value => (text(value).match(/[\p{L}\p{N}]+/gu) || []);
const sameWords = (a, b) => words(a).sort().join(' ') === words(b).sort().join(' ');
const leadingYear = value => /\b([1-6])(?:st|nd|rd|th)?\b/i.exec(value)?.[1];
const required = ['university', 'studentId', 'fullName', 'academicYear', 'semester'];

function tsvLines(tsv) {
  const grouped = new Map();
  for (const row of String(tsv || '').split(/\r?\n/)) {
    const fields = row.split('\t');
    if (fields[0] !== '5' || !fields[11]?.trim() || Number(fields[10]) < 0) continue;
    const key = fields.slice(1, 5).join(':');
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push({ text: fields[11], confidence: Number(fields[10]) });
  }
  return Array.from(grouped.values(), line => ({
    text: line.map(word => word.text).join(' '),
    reliable: line.every(word => word.confidence >= 70) &&
      line.reduce((sum, word) => sum + word.confidence, 0) / line.length >= 86
  }));
}

function valuesAfterLabel(lines, label) {
  return lines.flatMap((line, index) => {
    const match = label.exec(line.text.trim());
    if (!match) return [];
    const value = line.text.trim().slice(match[0].length).replace(/^[\s:：#.–-]+/u, '').trim();
    if (value) return [{ value, reliable: line.reliable }];
    const below = lines[index + 1];
    return below ? [{ value: below.text, reliable: line.reliable && below.reliable }] : [];
  });
}

function compare(values, expected, normalize = value => value, equals = (a, b) => a === b) {
  if (!expected) return 'not-applicable';
  const parsed = values.map(entry => ({ value: normalize(entry.value), reliable: entry.reliable }));
  const reliable = parsed.filter(entry => entry.reliable && entry.value);
  if (!reliable.length) return values.length ? 'uncertain' : 'missing';
  const matched = reliable.filter(entry => equals(entry.value, expected)).length;
  if (matched && matched !== reliable.length) return 'conflicting';
  return matched ? 'match' : 'mismatch';
}

const academicYears = /\b((?:19|20)\d{2})\s*[-–—/]\s*(\d{2}|\d{4})\b/g;
const semesterPattern = /\b(?:(first|second|1st|2nd|[12])\s*(?:semester|sem\b)|(?:semester|sem)\s*[:#-]?\s*(first|second|1st|2nd|[12])|summer\s*(?:term|semester)?|mid[\s-]?year)\b/gi;

function matches(lines, pattern, normalize) {
  return lines.flatMap(line => Array.from(line.text.matchAll(pattern), match => ({
    value: normalize(match), reliable: line.reliable
  })));
}

function compareEnrollment(lines, identity, term) {
  const university = lines.filter(line => /\bsamar state university\b/.test(words(line.text).join(' ')));
  const otherUniversity = lines.filter(line => /\buniversity\b/i.test(line.text));
  const studentNumbers = valuesAfterLabel(lines, /^(?:student\s*(?:id|number|no\.?)(?:\s*(?:number|no\.?))?|id\s*(?:number|no\.?))(?=\s|:|#|$)/i);
  const studentNames = valuesAfterLabel(lines, /^(?:student(?:'?s)?\s*name|full\s*name|name\s+of\s+student|name)\b/i);
  const years = matches(lines, academicYears, match => match[1] + '-' + (match[2].length === 2 ? match[1].slice(0, 2) + match[2] : match[2]));
  const semesters = matches(lines, semesterPattern, match => {
    const ordinal = text(match[1] || match[2]);
    if (!ordinal) return 'summer';
    return /^(?:first|1)/.test(ordinal) ? '1' : '2';
  });
  const observedCollege = valuesAfterLabel(lines, /^(?:college|department)\s*(?=:|$)/i);
  const observedProgram = valuesAfterLabel(lines, /^(?:degree(?:\s+program)?|program|course)\s*(?=:|$)/i);
  const codeLike = value => words(value).join(' ');
  const fields = {
    university: university.some(line => line.reliable) ? 'match' : university.length ? 'uncertain' : otherUniversity.some(line => line.reliable) ? 'mismatch' : 'missing',
    studentId: compare(studentNumbers, identity.studentId, value => /^\d+(?:\s*-\s*\d+)*$/.test(value) ? value.replace(/[\s-]/g, '') : ''),
    fullName: compare(studentNames, identity.fullName, value => /\p{L}/u.test(value) ? value : '', sameWords),
    academicYear: compare(years, term.academicYear),
    semester: compare(semesters, term.semester),
    college: compare(observedCollege, identity.college, value => canonicalDepartment(value) || codeLike(value), sameWords),
    program: compare(observedProgram, identity.program, value => canonicalProgram(identity.college, value) || codeLike(value), sameWords),
    yearLevel: compare(valuesAfterLabel(lines, /^(?:year\s*level|grade\s*level)\b/i), leadingYear(identity.yearLevel), leadingYear),
    section: compare(valuesAfterLabel(lines, /^section\b/i), identity.section, codeLike, sameWords)
  };
  const termMismatch = fields.academicYear === 'mismatch' || fields.semester === 'mismatch';
  if (termMismatch) return { outcome: 'outdated', fields };
  const missing = required.filter(key => fields[key] === 'missing').length;
  const readableWords = lines.filter(line => line.reliable).flatMap(line => words(line.text)).length;
  if (missing >= 3 && readableWords < 8) return { outcome: 'unreadable', fields };
  const consistent = required.every(key => fields[key] === 'match') &&
    !Object.values(fields).some(value => ['mismatch', 'conflicting', 'uncertain'].includes(value));
  return { outcome: consistent ? 'match' : 'review', fields };
}

let activeWorkers = 0;
async function inspectEnrollmentImage(bytes, identity, term) {
  if (activeWorkers >= 2) return { outcome: 'unavailable', fields: {} };
  activeWorkers++;
  let worker;
  let stage = 'assets';
  try {
    // The OCR worker chooses its WebAssembly variant at runtime. Keep all LSTM
    // variants and their full-core counterparts visible to the deployer's file tracer.
    accessSync(require.resolve('tesseract.js-core/tesseract-core.wasm'));
    accessSync(require.resolve('tesseract.js-core/tesseract-core-simd.wasm'));
    accessSync(require.resolve('tesseract.js-core/tesseract-core-relaxedsimd.wasm'));
    accessSync(require.resolve('tesseract.js-core/tesseract-core-lstm.wasm'));
    accessSync(require.resolve('tesseract.js-core/tesseract-core-simd-lstm.wasm'));
    accessSync(require.resolve('tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm'));
    const workerPath = require.resolve('tesseract.js/src/worker-script/node/index.js');
    const langPath = path.dirname(require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'));
    const { createWorker, OEM, PSM } = require('tesseract.js');
    stage = 'worker';
    worker = await createWorker('eng', OEM.LSTM_ONLY, { workerPath, langPath, cacheMethod: 'none', errorHandler() {} });
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
    stage = 'recognition';
    const { data } = await worker.recognize(bytes, {}, { tsv: true, text: false });
    return compareEnrollment(tsvLines(data.tsv), identity, term);
  } catch (error) {
    if (stage === 'recognition' && /Error attempting to read image\./.test(String(error))) {
      return { outcome: 'unreadable', fields: {} };
    }
    // Runtime logs contain no student details, document text, or original errors.
    console.warn('Enrollment OCR failed at stage: ' + stage);
    return { outcome: 'unavailable', fields: {} };
  } finally {
    try { await worker?.terminate(); }
    catch { console.warn('Enrollment OCR worker could not shut down.'); }
    finally { activeWorkers--; }
  }
}

module.exports = { compareEnrollment, inspectEnrollmentImage };
