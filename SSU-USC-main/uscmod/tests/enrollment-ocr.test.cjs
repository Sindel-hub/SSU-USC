
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareEnrollment, inspectEnrollmentImage } = require('../server/enrollment-ocr.cjs');

const identity = {
  studentId: '001231', fullName: 'Ana Mariá Sample', college: 'College of Engineering',
  yearLevel: '3rd Year', section: 'A-2'
};
const term = { semester: '1', academicYear: '2026-2027' };
const expected = [
  'SAMAR STATE UNIVERSITY', 'Student ID: 001-231', 'Student Name: Sample, Ana Maria',
  'Academic year: 2026-27', 'First Semester', 'College: College of Engineering', 'Year Level: 3', 'Section: A-2'
];
const recognized = strings => strings.map(text => ({ text, reliable: true }));

test('normalizes name order, leading zero ID, college, and term format', () => {
  const result = compareEnrollment(recognized(expected), identity, term);
  assert.equal(result.outcome, 'match');
  assert.equal(result.fields.studentId, 'match');
  assert.equal(result.fields.fullName, 'match');
  assert.equal(result.fields.yearLevel, 'match');
  assert.equal(result.fields.program, 'not-applicable');
});
test('inconsistent account data and uncertain required readings go to review', () => {
  const lines = recognized(expected);
  lines[1].text = 'Student ID: 001239';
  lines[2].reliable = false;
  lines[7].text = 'Section: B-2';
  const result = compareEnrollment(lines, identity, term);
  assert.equal(result.outcome, 'review');
  assert.equal(result.fields.studentId, 'mismatch');
  assert.equal(result.fields.fullName, 'uncertain');
  assert.equal(result.fields.section, 'mismatch');
});
test('outdated or unreadable forms call for resubmission', () => {
  const old = recognized(expected.map(value => value.replace('2026-27', '2025-26')));
  assert.equal(compareEnrollment(old, identity, term).outcome, 'outdated');
  assert.equal(compareEnrollment([], identity, term).outcome, 'unreadable');
});

test('packaged OCR opens a valid PNG and recognizes a blank form as unreadable', async () => {
  const blank = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAABeSURBVGhD7c+xDQAwCMAw/n+63XnAQorHbJl33OxwTQNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgPaB8pT0sJ143N+AAAAAElFTkSuQmCC',
    'base64'
  );
  assert.equal((await inspectEnrollmentImage(blank, identity, term)).outcome, 'unreadable');
});
