import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personStatus, statusLabel, rolesAbsentOn, roleAlerts } from '../public/team-core.js';

// Fri 18/12 to Thu 31/12/2026, without the weekends nor 25/12
const DAYS = ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-28', '2026-12-29', '2026-12-30'];
const days = (...values) => Object.fromEntries(values.map((v, i) => [DAYS[i], v]));
const label = (...args) => { const l = statusLabel(...args); return [l.state, l.detail]; };

test('absent: back on the next worked day, across weekends and holidays', () => {
  const s = personStatus(days(0, 0, 0, 0, 0, 0, 0, 1), {}, '2026-12-18');
  assert.equal(s.back, '2026-12-30');
  assert.deepEqual(label(s, '2026-12-18'), ['Absent', 'retour le 30/12']);
});

test('absent until the end of the data', () => {
  assert.deepEqual(label(personStatus(days(0, 0), {}, '2026-12-18')), ['Absent', 'retour non connu']);
});

test('present: next absence with its length, half days included', () => {
  const s = personStatus(days(1, 1, 0.5, 0, 0, 1), { '2026-12-24': 1 }, '2026-12-18');
  assert.deepEqual(s.next_absence, { start: '2026-12-22', end: '2026-12-24', days: 2.5, provisional: true });
  assert.deepEqual(label(s, '2026-12-18'), ['Présent', 'prochaine absence le 22/12']);
});

test('day off: status of the next working day, with its date', () => {
  const s = personStatus(days(0, 1, 1), {}, '2026-12-19');
  assert.equal(s.date, '2026-12-21');
  assert.deepEqual(label(s, '2026-12-19'), ['Présent le 21/12', '']);
});

test('no data', () => {
  assert.equal(personStatus({}, {}, '2026-12-18'), null);
  assert.deepEqual(label(null), ['Pas de données', '']);
});

const MEMBERS = [{ person: 'A', role: 'DEV' }, { person: 'B', role: 'DEV' }, { person: 'C', role: 'CP' }, { person: 'D', role: null }];

test('role absent only when nobody of the role works', () => {
  const data = { A: days(0, 0, 0), B: days(1, 0, 0.5), C: days(1, 1, 0), D: days(0, 0, 0) };
  assert.deepEqual(DAYS.slice(0, 3).map(d => rolesAbsentOn(MEMBERS, data, d)), [[], ['DEV'], ['CP']]);
});

test('alerts group consecutive working days', () => {
  const data = { A: days(0, 0, 1, 0), B: days(0, 0, 0, 0), C: days(1, 1, 1, 1) };
  assert.deepEqual(roleAlerts(MEMBERS, data, '2026-12-01', '2026-12-31').map(a => [a.role, a.start, a.end, a.days]), [
    ['DEV', '2026-12-18', '2026-12-21', 2],
    ['DEV', '2026-12-23', '2026-12-23', 1],
  ]);
});
