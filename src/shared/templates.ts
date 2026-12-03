/** Notification templates: only whitelisted {{variables}} are substituted, always escaped. */

export const TEMPLATE_VARIABLES = [
  'siteName',
  'appUrl',
  'playerName',
  'opponentName',
  'faction',
  'hero',
  'map',
  'tournamentName',
  'tournamentUrl',
  'gameName',
  'matchTitle',
  'matchDate',
  'matchTime',
  'timeUntil',
  'round',
  'result',
  'leaguePosition',
  'matchUrl',
  'discordUrl',
  'room',
] as const;

export type TemplateVars = Partial<Record<(typeof TEMPLATE_VARIABLES)[number], string>>;

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
// Neutralise Discord mass mentions and markdown injection in user-provided values.
const escDiscord = (s: string) => s.replace(/@(everyone|here)/gi, '@​$1').replace(/<@[!&]?\d+>/g, '').replace(/([*_~`|>\\])/g, '\\$1');

export function renderTemplate(tpl: string, vars: TemplateVars, mode: 'text' | 'html' | 'discord'): string {
  const out = tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => {
    if (!(TEMPLATE_VARIABLES as readonly string[]).includes(k)) return '';
    const v = vars[k as keyof TemplateVars] ?? '';
    return mode === 'html' ? escHtml(v) : mode === 'discord' ? escDiscord(v) : v;
  });
  return mode === 'html' ? out : out;
}

export function unknownVariables(tpl: string): string[] {
  return [...tpl.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).filter((k) => !(TEMPLATE_VARIABLES as readonly string[]).includes(k));
}

interface Tpl {
  subject: string;
  body: string;
  discord: string;
  pushTitle: string;
  pushBody: string;
}

const t = (subject: string, body: string, discord = body): Tpl => ({ subject, body, discord, pushTitle: subject, pushBody: body });

export const DEFAULT_TEMPLATES: Record<string, Tpl> = {
  generic: t('{{siteName}} update', 'There is an update in {{tournamentName}}.'),
  match_scheduled: t('Match scheduled: {{matchTitle}}', 'Your {{round}} match against {{opponentName}} is set for {{matchDate}} at {{matchTime}}.'),
  match_upcoming: t('{{matchTitle}} starts in {{timeUntil}}', 'Your match against {{opponentName}} starts in {{timeUntil}} ({{matchTime}}). Room: {{room}}.', '⚔️ **{{matchTitle}}** starts in {{timeUntil}} — {{room}}'),
  grand_final_upcoming: t('The Grand Final starts in {{timeUntil}}', '{{matchTitle}} — the Grand Final of {{tournamentName}} — begins at {{matchTime}}.'),
  match_rescheduled: t('Rescheduled: {{matchTitle}}', 'Your match against {{opponentName}} has moved to {{matchDate}} at {{matchTime}}.', '🗓️ **{{matchTitle}}** moved to {{matchDate}} {{matchTime}}'),
  match_cancelled: t('Cancelled: {{matchTitle}}', 'Your match against {{opponentName}} has been cancelled.'),
  match_completed: t('Result: {{matchTitle}}', '{{matchTitle}} — {{result}}.', '🏁 **{{matchTitle}}** — {{result}}'),
  result_amended: t('Result amended: {{matchTitle}}', 'The result of {{matchTitle}} was changed to: {{result}}.'),
  playoffs_generated: t('The playoffs of {{tournamentName}} are set', 'The league is over and the playoff bracket for {{tournamentName}} is ready.', '🏆 The playoff bracket for **{{tournamentName}}** is ready!'),
  champion_crowned: t('A champion is crowned in {{tournamentName}}', '{{tournamentName}} has a new champion. See the final standings and battle reports.', '👑 **{{tournamentName}}** has a champion!'),
  opponent_ready: t('{{opponentName}} is ready', '{{opponentName}} has marked themselves ready for {{matchTitle}}.'),
  match_started: t('{{matchTitle}} has started', '{{matchTitle}} is underway.'),
  rules_changed: t('Rules updated in {{tournamentName}}', 'The rules for {{tournamentName}} have been updated.'),
};
