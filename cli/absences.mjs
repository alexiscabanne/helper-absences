#!/usr/bin/env node
/**
 * absences — CLI over the MCP server (same tools, same token, no extra endpoint).
 * JSON output by default, --text for a readable view, explicit exit codes, no dependency (Node 22+).
 */
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const VERSION = '1.0.0';
const EXIT = { OK: 0, USAGE: 1, AUTH: 4, SERVER: 5, CONFIRM: 6 };
const LOCAL_URL = 'http://127.0.0.1:8788/mcp';
const ENV_FILE = process.env.ABSENCES_ENV_FILE || fileURLToPath(new URL('../.absences.env', import.meta.url));
const DEV_VARS = fileURLToPath(new URL('../.dev.vars', import.meta.url));

class CliError extends Error {
  constructor(message, code = EXIT.USAGE) { super(message); this.code = code; }
}

const HELP = `absences ${VERSION} — lecture et modification des congés de l'équipe

Usage : absences <commande> [arguments] [options]

LECTURE
  status [DATE]              Qui est là aujourd'hui (ou à DATE), date de retour, prochaine absence
  alerts [DEBUT [FIN]]       Jours où toutes les personnes d'un rôle sont absentes (dès aujourd'hui)
  team DEBUT FIN             Présents / absents par jour (93 jours max)
  list DEBUT FIN             Absences par personne
  stats DEBUT FIN            Jours présents, absents et taux
  common DEBUT FIN           Jours où toutes les personnes --person sont présentes
      --half                 accepte les demi-journées
      --avoid PERIODE        exclut une période, ex. --avoid PFA (répétable)
  members | calendar         Équipe et rôles | plage de données
  periods [DEBUT FIN]        Périodes (ex. PFA)
  changes [--limit N]        Journal des modifications, avec leur n°

ÉCRITURE
  set ETAT DEBUT [FIN] --person X
                             ETAT : present | half | absent
      --provisional          absence à confirmer
      --dry-run              n'écrit rien : montre l'état actuel des jours visés
  undo N                     Annule la modification de présences n° N
  period-save NOM DEBUT FIN  Crée une période ; --id N remplace la période N
      --description TEXTE  --color #RRGGBB
  period-delete ID --confirm Supprime une période

OPTIONS
  --person X                 filtre ou cible une personne, nom exact (répétable)
  --role R                   filtre un rôle (répétable)
  --text                     sortie lisible au lieu du JSON
  --local                    serveur de développement (npm run dev:mcp, jeton de .dev.vars)
  Dates au format AAAA-MM-JJ.

CONFIGURATION
  .absences.env à la racine du projet (ou ABSENCES_ENV_FILE), ignoré par git :
    ABSENCES_URL=https://helper-absences-mcp.<compte>.workers.dev/mcp
    ABSENCES_TOKEN=<MCP_TOKEN>

CODES DE SORTIE
  0 OK · 1 usage ou donnée invalide · 4 accès refusé · 5 serveur injoignable · 6 confirmation requise
Erreurs : en JSON sur la sortie d'erreur ({"error": "...", "code": n}).`;

const OPTIONS = {
  help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' },
  text: { type: 'boolean' }, local: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, confirm: { type: 'boolean' },
  person: { type: 'string', multiple: true }, role: { type: 'string', multiple: true }, avoid: { type: 'string', multiple: true },
  half: { type: 'boolean' }, provisional: { type: 'boolean' },
  limit: { type: 'string' }, id: { type: 'string' }, description: { type: 'string' }, color: { type: 'string' },
};

// ── Server ──
function connection(local) {
  const file = local ? DEV_VARS : ENV_FILE;
  if (existsSync(file)) process.loadEnvFile(file);
  const url = local ? LOCAL_URL : process.env.ABSENCES_URL;
  const token = local ? process.env.MCP_TOKEN : process.env.ABSENCES_TOKEN;
  if (!url || !token) {
    throw new CliError(`${local ? 'MCP_TOKEN' : 'ABSENCES_URL et ABSENCES_TOKEN'} à renseigner dans ${file}.`, EXIT.AUTH);
  }
  return { url, token };
}

let conn;
async function call(name, args) {
  let res;
  try {
    res = await fetch(conn.url, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30000),
      headers: {
        'User-Agent': `absences-cli/${VERSION}`, 'X-Absences-Client': 'cli', Authorization: `Bearer ${conn.token}`,
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
  } catch (e) {
    throw new CliError(`Serveur injoignable (${conn.url}) : ${e.cause?.code || e.message}`, EXIT.SERVER);
  }
  if ([301, 302, 401, 403].includes(res.status)) throw new CliError(`Accès refusé (HTTP ${res.status}) : vérifier ABSENCES_URL et ABSENCES_TOKEN.`, EXIT.AUTH);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new CliError(body?.error?.message || body?.error || `Réponse inattendue (HTTP ${res.status})`, EXIT.SERVER);
  if (body.error) throw new CliError(body.error.message);
  const text = body.result.content[0].text;
  if (body.result.isError) throw new CliError(text);
  return JSON.parse(text);
}

// ── Text output ──
const fr = d => d.split('-').reverse().join('/');
const span = (a, b) => a === b ? fr(a) : `${fr(a)} → ${fr(b)}`;
const STATUS_FR = { present: 'présent', half: 'demi-journée', absent: 'absent' };

function table(rows) {
  const widths = [];
  rows.forEach(r => r.forEach((c, i) => { widths[i] = Math.max(widths[i] || 0, String(c ?? '').length); }));
  return rows.map(r => r.map((c, i) => String(c ?? '').padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}
const periodRows = list => list.length ? table(list.map(p => [`n° ${p.id}`, p.name, span(p.start, p.end), p.description])) : 'Aucune période.';

// ── Commands: { args: accepted argument counts, run(pos, filters, options), text(result) } ──
const num = (value, label) => {
  if (!/^\d+$/.test(value ?? '')) throw new CliError(`${label} doit être un nombre.`);
  return Number(value);
};

const COMMANDS = {
  status: {
    args: [0, 1],
    run: ([date], f) => call('get_status', { date, ...f }),
    text: r => table(r.members.map(m => [m.person, m.role, m.label])),
  },
  alerts: {
    args: [0, 1, 2],
    run: ([start, end], f) => call('list_alerts', { start, end, roles: f.roles }),
    text: r => r.count
      ? table(r.alerts.map(a => [`Aucun ${a.role}`, span(a.start, a.end), `${a.days} j`, a.persons.join(', '), (a.periods || []).join(', ')]))
      : `Aucune alerte du ${fr(r.start)} au ${fr(r.end)}.`,
  },
  team: {
    args: [2],
    run: ([start, end], f) => call('team_availability', { start, end, ...f }),
    text: r => table(r.map(d => [fr(d.date), `${d.rate} %`,
      [d.absent.length && `absents : ${d.absent.join(', ')}`, d.half.length && `demi-journée : ${d.half.join(', ')}`].filter(Boolean).join(' ; ') || 'tous présents',
      [...(d.periods || []), ...(d.roles_absent || []).map(x => `aucun ${x}`)].join(', ')])),
  },
  list: {
    args: [2],
    run: ([start, end], f) => call('get_attendance', { start, end, ...f }),
    text: r => table(r.map(m => [m.person, m.role, [...m.absent, ...m.half].sort()
      .map(d => fr(d) + (m.half.includes(d) ? ' (½)' : '') + (m.provisional.includes(d) ? ' (prov.)' : '')).join(', ') || 'aucune absence'])),
  },
  stats: {
    args: [2],
    run: ([start, end], f) => call('get_stats', { start, end, ...f }),
    text: r => table([['Personne', 'Présent', 'Absent', 'Ouvrés', 'Taux'],
      ...r.members.map(m => [m.person, m.present, m.absent, m.working_days, `${m.rate ?? '-'} %`]),
      ['Équipe', r.team.present, r.team.absent, r.team.working_days, `${r.team.rate ?? '-'} %`]]),
  },
  common: {
    args: [2],
    run: ([start, end], f, o) => {
      if (!f.persons) throw new CliError('Indiquer au moins une --person.');
      return call('find_common_availability', { start, end, persons: f.persons, allow_half: o.half, avoid_periods: o.avoid });
    },
    text: r => `${r.count} jour(s) : ${r.dates.map(fr).join(', ')}`,
  },
  members: { args: [0], run: () => call('list_members', {}), text: r => table(r.members.map(m => [m.person, m.role])) },
  calendar: { args: [0], run: () => call('get_calendar', {}), text: r => `Aujourd'hui : ${fr(r.today)}\nDonnées : ${span(r.min, r.max)}` },
  periods: { args: [0, 2], run: ([start, end]) => call('list_periods', { start, end }), text: periodRows },
  changes: {
    args: [0],
    run: (_, f, o) => call('list_recent_changes', { limit: o.limit === undefined ? undefined : num(o.limit, '--limit') }),
    text: r => table(r.map(c => [`n° ${c.id}`, c.at, c.actor || c.source, c.action,
      [c.details.persons?.join(', ') || c.details.person || c.details.name, c.details.dates && `${c.details.dates.length} j`].filter(Boolean).join(' · '),
      c.undoable ? 'annulable' : ''])),
  },
  set: {
    args: [2, 3],
    run: async ([status, start, end = start], f, o) => {
      if (!STATUS_FR[status]) throw new CliError('ETAT doit être present, half ou absent.');
      if (!f.persons) throw new CliError('Indiquer au moins une --person.');
      if (o['dry-run']) return { dry_run: true, status, provisional: !!o.provisional, current: await call('get_attendance', { start, end, persons: f.persons }) };
      return call('set_attendance', { persons: f.persons, status, start, end, provisional: o.provisional });
    },
    text: r => r.dry_run
      ? `Rien n'est écrit. État actuel des jours visés, qui passeraient en « ${STATUS_FR[r.status]}${r.provisional ? ' provisoire' : ''} » :\n${COMMANDS.list.text(r.current)}`
      : `${r.changed} jour(s) modifié(s) en « ${STATUS_FR[r.status]}${r.provisional ? ' provisoire' : ''} ».${r.change_id ? ` Annuler : absences undo ${r.change_id}` : ''}`,
  },
  undo: {
    args: [1],
    run: ([id]) => call('undo_change', { id: num(id, 'N') }),
    text: r => `${r.restored.length} jour(s) remis dans leur état précédent.${r.conflicts ? ` ${r.conflicts} jour(s) modifié(s) depuis, laissé(s) tels quels.` : ''}`,
  },
  'period-save': {
    args: [3],
    run: ([name, start, end], f, o) => call('save_period', {
      id: o.id === undefined ? undefined : num(o.id, '--id'), name, start, end, description: o.description, color: o.color,
    }),
    text: r => periodRows([r]),
  },
  'period-delete': {
    args: [1],
    run: async ([id], f, o) => {
      const n = num(id, 'ID');
      if (!o.confirm) {
        const period = (await call('list_periods', {})).find(p => p.id === n);
        if (!period) throw new CliError(`Période ${n} introuvable.`);
        throw new CliError(`Ajouter --confirm pour supprimer « ${period.name} » (${span(period.start, period.end)}).`, EXIT.CONFIRM);
      }
      return call('delete_period', { id: n });
    },
    text: r => `Période « ${r.deleted.name} » supprimée.`,
  },
};

async function main() {
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true }));
  } catch (e) {
    throw new CliError(`${e.message} Voir « absences help ».`);
  }
  if (values.version) return console.log(VERSION);
  const [name, ...pos] = positionals;
  if (!name || name === 'help' || values.help) return console.log(HELP);
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
  if (!command) throw new CliError(`Commande inconnue : ${name}. Voir « absences help ».`);
  if (!command.args.includes(pos.length)) throw new CliError(`Nombre d'arguments incorrect pour « ${name} ». Voir « absences help ».`);
  conn = connection(values.local);
  const result = await command.run(pos, { persons: values.person, roles: values.role }, values);
  console.log(values.text ? command.text(result) : JSON.stringify(result, null, 2));
}

main().catch(e => {
  const code = e instanceof CliError ? e.code : EXIT.SERVER;
  console.error(JSON.stringify({ error: e.message, code }));
  process.exitCode = code;
});
