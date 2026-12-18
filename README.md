# helper-absences

Application web de suivi des présences/absences d'une équipe, sur une ou plusieurs années, avec un serveur MCP et une CLI pour que des agents puissent consulter et modifier les congés (aide aux plannings).

## Architecture

Tout tourne sur Cloudflare :

- **Deux Workers, même code** (`src/`) et même base :
  - `helper-absences` (`wrangler.jsonc`) : l'interface (`public/`) et l'API `/api/*` ;
  - `helper-absences-mcp` (`wrangler.mcp.jsonc`) : le serveur MCP `/mcp`.

  Sur une adresse `*.workers.dev`, Cloudflare Access protège tout le Worker : le MCP a donc sa propre adresse, hors Access.
- **D1** (base SQLite de Cloudflare, liaison `DB`) : tables `members`, `roles`, `attendance`, `periods`, plus `attendance_archive` (lignes purgées) et `changes` (journal des modifications). Schéma dans `migrations/`.
- **Sécurité** :
  - l'interface et `/api/*` sont protégées par **Cloudflare Access** (le Worker vérifie aussi le jeton Access) ;
  - le Worker MCP n'est pas derrière Access et est protégé par un **jeton** (`Authorization: Bearer <MCP_TOKEN>`).

## Prérequis

- Node.js v18 ou supérieur
- Un compte Cloudflare

```bash
npm install
```

## Développement local

1. Créer `.dev.vars` (ignoré par git) :

   ```
   MCP_TOKEN=<jeton aléatoire>
   DEV_SKIP_ACCESS=1
   ```

   `DEV_SKIP_ACCESS=1` saute la vérification Cloudflare Access, et uniquement sur `localhost`.

2. Créer la base locale et (optionnel) importer l'ancienne base SQLite :

   ```bash
   npm run db:migrate:local
   node scripts/sqlite-to-d1.mjs conges.db import.sql
   npx wrangler d1 execute helper-absences --local --file import.sql
   ```

3. Lancer :

   ```bash
   npm run dev
   npm run dev:mcp
   ```

   Interface sur http://localhost:8787, MCP sur http://localhost:8788/mcp (même base locale).

4. Tests des règles partagées (statut du jour, alertes) : `npm test`.

## Mise en production

```bash
npx wrangler login
npx wrangler d1 create helper-absences      # reporter le database_id dans wrangler.jsonc
npm run db:migrate:remote
npx wrangler d1 execute helper-absences --remote --file import.sql   # import initial, une seule fois
npx wrangler secret put MCP_TOKEN -c wrangler.mcp.jsonc
npm run deploy                               # déploie les deux Workers
```

Renseigner ensuite `ACCESS_TEAM_DOMAIN` et `ACCESS_AUD` dans `wrangler.jsonc` (section `vars`) et redéployer. Tant qu'ils sont vides, l'API répond 503.

### Cloudflare Access

1. **Workers & Pages → helper-absences → Settings → Domains & Routes** : activer Cloudflare Access sur `workers.dev` (uniquement pour ce Worker, pas pour `helper-absences-mcp`).
2. Dans **Zero Trust → Access → Applications**, régler la policy **Allow** de l'application créée (par exemple *Include → Emails* avec la connexion *One-time PIN*, qui accepte toute adresse).
3. Copier l'**Application Audience (AUD) Tag** dans `ACCESS_AUD`, et `https://<équipe>.cloudflareaccess.com` dans `ACCESS_TEAM_DOMAIN`, puis `npm run deploy`.

## Serveur MCP

Endpoint : `https://helper-absences-mcp.<compte>.workers.dev/mcp` (Streamable HTTP, sans session), en-tête `Authorization: Bearer <MCP_TOKEN>`.

Ajout dans Claude Code :

```bash
claude mcp add --transport http absences https://helper-absences-mcp.<compte>.workers.dev/mcp --header "Authorization: Bearer <MCP_TOKEN>"
```

| Outil | Rôle |
|---|---|
| `get_calendar` | Date du jour, plage de données, années couvertes |
| `list_members` | Équipe et rôles |
| `list_holidays` | Jours fériés d'une année |
| `get_attendance` | Absences, demi-journées et provisoires par personne sur une période |
| `get_stats` | Présents / absents / taux par personne et pour l'équipe |
| `get_status` | Qui est là aujourd'hui (ou à une date), date de retour, prochaine absence |
| `list_alerts` | Jours où toutes les personnes d'un rôle sont absentes |
| `team_availability` | Qui est présent chaque jour, périodes et rôles entièrement absents (93 jours max) |
| `find_common_availability` | Jours où un groupe de personnes est entièrement présent |
| `list_recent_changes` | Journal des modifications |
| `list_periods` | Périodes de l'équipe (ex. PFA : pas de livraison) sur une plage |
| `set_attendance` | Fixe présent / demi-journée / absent (éventuellement provisoire) pour une ou plusieurs personnes, sur des dates ou une période |
| `undo_change` | Annule une modification de présences (`change_id`) |
| `save_period` / `delete_period` | Crée, modifie ou supprime une période |

`team_availability` indique les périodes de chaque jour. `find_common_availability` peut exclure des périodes (`avoid_periods: ["PFA"]`).

Chaque modification (web, MCP ou CLI) est enregistrée dans la table `changes`. Celles des présences gardent l'état précédent de chaque jour, ce qui permet de les annuler. Un jour modifié entre-temps n'est jamais écrasé par une annulation.

## CLI `absences`

La CLI passe par le serveur MCP : mêmes fonctions, même jeton, rien de plus à déployer.

1. Créer `.absences.env` à la racine du projet (ignoré par git) :

   ```
   ABSENCES_URL=https://helper-absences-mcp.<compte>.workers.dev/mcp
   ABSENCES_TOKEN=<MCP_TOKEN>
   ```

2. Installer la commande : `npm link` (sinon `node cli/absences.mjs …`).

```bash
absences status --text
absences alerts --text
absences team 2027-01-04 2027-01-15 --role DEV --text
absences common 2027-01-04 2027-01-29 --person Alexis --person Thierry --avoid PFA
absences set absent 2027-02-08 2027-02-12 --person Alexis --provisional --dry-run
absences undo 42
```

Sortie en JSON, ou lisible avec `--text`. `--local` vise `npm run dev:mcp`. Liste complète : `absences help`.

## Utilisation de l'interface

- **Vue Équipe** : une ligne par personne, une colonne par jour, les périodes hachurées et le nombre de présents en bas. **Vue Cartes** : un calendrier par personne ; glisser une carte par sa poignée change l'ordre.
- **Période affichée** : mois, trimestre, année ou dates libres ; ‹ et › passent à la précédente ou à la suivante.
- **Filtres** : menu des personnes et boutons de rôle. La vue, la période et les filtres sont mémorisés dans le navigateur ; un autre jour, la période se recale sur aujourd'hui.
- **Basculer une présence** : clic sur un jour (Présent → Absent ; tout autre état → Présent)
- **Choisir un état** (demi-journée, absence provisoire…) : clic droit sur un jour
- **Modifier une plage** : glisser sur les jours, y compris sur plusieurs personnes dans la vue Équipe, puis choisir l'état. MAJ+clic sur le premier et le dernier jour, puis clic droit, fonctionne aussi. Échap annule la sélection.
- **Annuler** : bouton « Annuler » du message, ou Ctrl+Z (toutes les modifications de présences faites depuis l'ouverture de la page)
- **Alertes** : « Aucun DEV 28/12 → 29/12 » signale les jours à venir où tout un rôle est absent ; le nombre de présents passe alors en rouge.
- **Modifier un membre** (nom, rôle, suppression) : clic sur son nom dans la vue Équipe, ou ✎ sur sa carte ou dans le menu des personnes
- **Périodes, Rôles, Années, + Personne** : boutons du bandeau. « Années » crée l'année suivante (tout le monde présent sur les jours ouvrés) et supprime l'historique avant une date (les lignes passent dans `attendance_archive`).

Les jours fériés français sont calculés pour chaque année (Pâques, Ascension et Pentecôte comprises). La plage affichée est celle des données présentes en base.

## Structure

```
public/                  — Interface (index.html, styles.css)
public/team-core.js      — Règles partagées avec le MCP (statut du jour, alertes)
cli/absences.mjs         — CLI, cliente du serveur MCP
test/                    — Tests (npm test)
src/worker.js            — Point d'entrée du Worker (routage, authentification)
src/api.js               — Routes /api/*
src/mcp.js               — Serveur MCP
src/auth.js              — Vérification Cloudflare Access et jeton MCP
src/db.js                — Requêtes D1
src/calendar.js          — Jours fériés et jours ouvrés
migrations/              — Schéma D1
scripts/sqlite-to-d1.mjs — Conversion de l'ancienne base conges.db
wrangler.jsonc           — Worker de l'interface et de l'API
wrangler.mcp.jsonc       — Worker du serveur MCP
```
