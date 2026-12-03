import { describe, expect, it } from 'vitest';
import { classify, sniff } from '../src/worker/routes/media';
import { isDiscordWebhook } from '../src/worker/services/notify';
import { renderTemplate, unknownVariables } from '../src/shared/templates';
import { inWindow } from '../src/shared/engine/time';
import { tournamentConfigSchema, themeSchema } from '../src/shared/schemas';
import { defaultTournamentConfig } from '../src/shared/defaults';

const LIM = { imageMaxBytes: 25e6, attachmentMaxBytes: 50e6, videoMaxBytes: 95e6, videoEnabled: false, playerQuotaBytes: 2e9, storageWarnBytes: 8e9 };

describe('upload validation', () => {
  it('rejects executable, html and svg files', () => {
    for (const f of ['x.exe', 'x.html', 'evil.svg', 'a.js', 'run.bat', 'x.ps1']) expect(() => classify(f, 'image/png', LIM)).toThrow();
  });
  it('accepts images and whitelisted attachments, serving the latter as opaque downloads', () => {
    expect(classify('a.png', 'image/png', LIM).category).toBe('image');
    expect(classify('army.json', 'application/json', LIM)).toMatchObject({ category: 'config', mime: 'application/octet-stream' });
    expect(classify('game.rec', 'application/octet-stream', LIM).category).toBe('replay');
    expect(() => classify('thing.xyz', 'application/octet-stream', LIM)).toThrow();
  });
  it('blocks video unless enabled', () => {
    expect(() => classify('v.mp4', 'video/mp4', LIM)).toThrow(/turned off/);
    expect(classify('v.mp4', 'video/mp4', { ...LIM, videoEnabled: true }).category).toBe('video');
  });
  it('sniffs real content types (MIME confusion)', () => {
    expect(sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))).toBe('image/png');
    expect(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniff(new Uint8Array([0x4d, 0x5a, 0, 0]))).toBe('application/x-msdownload');
    expect(sniff(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeNull();
  });
});

describe('notification safety', () => {
  it('only accepts genuine Discord webhook URLs (SSRF guard)', () => {
    expect(isDiscordWebhook('https://discord.com/api/webhooks/123/abc-DEF_1')).toBe(true);
    expect(isDiscordWebhook('http://discord.com/api/webhooks/123/abc')).toBe(false);
    expect(isDiscordWebhook('https://discord.com.evil.test/api/webhooks/1/a')).toBe(false);
    expect(isDiscordWebhook('https://169.254.169.254/latest')).toBe(false);
  });
  it('escapes variables and neutralises mass mentions', () => {
    expect(renderTemplate('Hi {{playerName}}', { playerName: '<b>x</b>' }, 'html')).toBe('Hi &lt;b&gt;x&lt;/b&gt;');
    expect(renderTemplate('{{opponentName}}', { opponentName: '@everyone <@123>' }, 'discord')).not.toMatch(/@everyone|<@123>/);
    expect(renderTemplate('{{secret}} {{playerName}}', { playerName: 'A' }, 'text')).toBe(' A');
    expect(unknownVariables('{{nope}} {{matchUrl}}')).toEqual(['nope']);
  });
  it('quiet hours wrap past midnight and follow the player time zone', () => {
    // 23:30 London in winter = 23:30 UTC
    expect(inWindow(new Date('2026-12-01T23:30:00Z'), 'Europe/London', '22:00', '07:00')).toBe(true);
    expect(inWindow(new Date('2026-12-01T12:00:00Z'), 'Europe/London', '22:00', '07:00')).toBe(false);
    // 21:30 UTC in summer = 22:30 BST -> quiet
    expect(inWindow(new Date('2026-07-01T21:30:00Z'), 'Europe/London', '22:00', '07:00')).toBe(true);
    // same instant is 17:30 in New York -> not quiet
    expect(inWindow(new Date('2026-07-01T21:30:00Z'), 'America/New_York', '22:00', '07:00')).toBe(false);
  });
});

describe('validation schemas', () => {
  it('accepts the default tournament template', () => {
    expect(tournamentConfigSchema.safeParse(defaultTournamentConfig()).success).toBe(true);
  });
  it('rejects even series lengths and arbitrary CSS in themes', () => {
    const c = defaultTournamentConfig();
    (c.stages[1] as { finalBestOf: number }).finalBestOf = 2;
    expect(tournamentConfigSchema.safeParse(c).success).toBe(false);
    expect(themeSchema.safeParse({ primary: 'red; background:url(x)' }).success).toBe(false);
    expect(themeSchema.safeParse({ headingFont: 'Comic Sans' }).success).toBe(false);
  });
});
