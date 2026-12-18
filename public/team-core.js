// ── Team rules shared by the interface (dynamic import) and the MCP server (src/mcp.js) ──
// data: { person: { 'YYYY-MM-DD': 1 | 0.5 | 0 } }, working days only
// provisional: { person: { 'YYYY-MM-DD': 1 } }
// members: [{ person, role }]

const STATE = { 1: 'present', 0.5: 'half', 0: 'absent' };

// Today in Paris, as 'YYYY-MM-DD'
export function parisToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
}

function frShort(date, ref) {
  const [y, m, d] = date.split('-');
  return y === ref.slice(0, 4) ? `${d}/${m}` : `${d}/${m}/${y}`;
}

// Status of one person on `date`, or on the next working day if `date` is off.
// { date, state, provisional, back, next_absence: { start, end, days, provisional } | null }
// back: next day (partly) worked when absent; null if the data stops before.
// Returns null if there is no data from `date` on.
export function personStatus(days = {}, provisional = {}, date) {
  const keys = Object.keys(days).filter(d => d >= date).sort();
  if (!keys.length) return null;
  const ref = keys[0];
  const status = { date: ref, state: STATE[days[ref]], provisional: !!provisional[ref], back: null, next_absence: null };
  if (status.state === 'absent') {
    status.back = keys.find(d => days[d] > 0) ?? null;
    return status;
  }
  const from = keys.findIndex((d, i) => i > 0 && days[d] < 1);
  if (from > 0) {
    let to = from;
    while (to + 1 < keys.length && days[keys[to + 1]] < 1) to++;
    const run = keys.slice(from, to + 1);
    status.next_absence = {
      start: run[0],
      end: run[run.length - 1],
      days: run.reduce((n, d) => n + 1 - days[d], 0),
      provisional: run.some(d => provisional[d]),
    };
  }
  return status;
}

// { state, detail }, e.g. { state: 'Absent', detail: 'retour le 30/12' }
export function statusLabel(status, asked) {
  if (!status) return { state: 'Pas de données', detail: '' };
  let state = { present: 'Présent', half: 'Demi-journée', absent: 'Absent' }[status.state];
  if (status.provisional) state += ' (provisoire)';
  if (asked && status.date !== asked) state += ` le ${frShort(status.date, asked)}`;
  const next = status.next_absence;
  const detail = status.state === 'absent'
    ? (status.back ? `retour le ${frShort(status.back, status.date)}` : 'retour non connu')
    : next ? `prochaine absence le ${frShort(next.start, status.date)}` : '';
  return { state, detail };
}

// Roles whose members are all absent on a day (a half day counts as presence)
export function rolesAbsentOn(members, data, date) {
  const byRole = new Map();
  for (const { person, role } of members) {
    const v = data[person]?.[date];
    if (!role || v === undefined) continue;
    byRole.set(role, (byRole.get(role) ?? true) && v === 0);
  }
  return [...byRole].filter(([, absent]) => absent).map(([role]) => role);
}

// Runs of consecutive working days where a whole role is absent:
// [{ role, persons, start, end, days }], by date
export function roleAlerts(members, data, start, end) {
  const dates = [...new Set(members.flatMap(m => Object.keys(data[m.person] || {})))]
    .filter(d => d >= start && d <= end).sort();
  const alerts = [], open = new Map();
  for (const date of dates) {
    const roles = rolesAbsentOn(members, data, date);
    for (const role of open.keys()) if (!roles.includes(role)) open.delete(role);
    for (const role of roles) {
      const current = open.get(role);
      if (current) { current.end = date; current.days++; continue; }
      const alert = { role, persons: members.filter(m => m.role === role).map(m => m.person), start: date, end: date, days: 1 };
      open.set(role, alert);
      alerts.push(alert);
    }
  }
  return alerts;
}
