# Status, test results, security and limitations

Status as of 3 December 2026. ✅ = working and tested · 🟡 = partial (details given) · ⛔ = not implemented (not shown as working in the UI).

## Feature checklist

### Foundation
| Feature | Status |
| --- | --- |
| D1 schema (communities, users, identities, players, games, factions, heroes, maps, templates, tournaments, stages, participants, teams, matches, individual games, results history, adjustments, rule versions, availability, readiness, media, attachments, notes, reactions, posts, activity, achievements, notification rules/templates/preferences/outbox/deliveries, push subscriptions, invitations, audit, snapshots, site config) | ✅ |
| Password sign-in (PBKDF2 via Web Crypto), HTTP-only `__Host-` cookies, session rotation, sign out everywhere | ✅ |
| Owner bootstrap via `BOOTSTRAP_TOKEN` secret | ✅ |
| Invitations: expiring, revocable, single/multi-use, email-restricted, tournament join, claim a pre-created player | ✅ |
| Email magic links & email verification | 🟡 code complete and safe (POST-to-consume, hashed single-use tokens); needs an email provider before use in production |
| Discord OAuth sign-in & account linking (state + cookie nonce, proof of both identities, no merging on unverified email) | 🟡 implemented, needs `DISCORD_CLIENT_ID/SECRET` |
| Roles (owner/admin/moderator/player/spectator) enforced server-side on every endpoint | ✅ |
| Access modes: private (default), public viewing, open; per-tournament and per-profile visibility, inherited by media | ✅ (open self-registration has no sign-up form yet; use multi-use invitations) |

### Tournament engine
| Feature | Status |
| --- | --- |
| Single/double/N-times round robin, odd counts (byes), concurrency-capped rounds | ✅ tested |
| Scoring incl. forfeits, abandoned matches, point adjustments with reasons | ✅ tested |
| Ordered tiebreakers (head-to-head mini-table, wins, score difference, admin determination) with documented subset re-application; ties never resolved alphabetically | ✅ tested |
| Six-player wildcard playoffs (1v6/2v5/3v4, best-ranked loser / highest score / random / admin wildcard; top-v-wildcard / reseed / random / manual semis; avoid-rematch; rematch warnings) | ✅ tested |
| Top-two-bye six-player format; single elimination of any size with byes; third-place match | ✅ tested |
| Best-of-N series (games stored individually) | ✅ |
| Knockout draw policy (rematch / score / moderator), never auto-advancing | ✅ tested |
| Bracket placeholders before qualification, automatic progression, conflict detection after amendments, cascading reset | ✅ tested |
| 2v2 team events: partner picking, staff pairing, team portraits, member result reporting | ✅ smoke-tested against the local API |
| Open-pool league (no rounds), switchable without touching results | ✅ |
| Swiss system, double elimination, persistent challenge ladders, multiple groups | ⛔ not implemented, not offered in the UI |
| Late entry: adds only the newcomer's fixtures into free slots or catch-up rounds without moving booked matches; % played cut-off; optional self-join; invitations honour the cut-off | ✅ tested (engine) |
| Rule versioning with impact warnings | ✅ |
| Tournament wizard (simple/advanced, drafts, preview & match counts), duplication, lifecycle states with validated transitions | ✅ |
| Sandbox/simulation copies (no notifications) + public what-if calculator | ✅ tested |

### Experience
| Feature | Status |
| --- | --- |
| Tournament homepage, dashboard, standings (sortable view, official order kept), fixtures (list + calendar with drag-to-reschedule), bracket (zoom, list view on mobile), Live Centre (10 s polling, server-time match timer), Hall of Fame, archive, community feed, player profiles with stats/Elo/achievements | ✅ |
| Battle reports: versus header, commanders, map, timings, gallery, files, author-attributed notes (safe Markdown, YouTube embeds), comments, reactions, head-to-head history | ✅ |
| Two-click result reporting with optional details; idempotent; stale-write warning | ✅ tested |
| Screenshot uploads: multi-select, drag & drop, Ctrl+V paste, per-file progress/cancel/retry, client-side thumbnails, masonry gallery, lightbox with zoom/pan/keyboard/swipe/slideshow, captions/alt text, cover image, download original | ✅ |
| Avatars/banners with crop, zoom and reposition; Discord avatar import | ✅ |
| Attachments (replays, configs, PDFs, video when enabled) served as safe downloads | ✅ |
| Media library: search, filters, collections, tags, bulk edit, usage references, delete warnings, restore, replace-everywhere, storage dashboard, inventory export | ✅ (no image cropping inside the library) |
| Theme editor: tokens at global → game → tournament levels, live preview, presets, contrast checks, restore defaults | ✅ |
| Game editor: terminology, feature toggles, factions/heroes/maps with icons/images, reorder, disable/archive, custom field definitions | ✅ (custom field *values* aren't collected on forms yet) |
| Availability grid + exceptions; schedule suggestions; ICS downloads and private subscribable feed (stable UID + SEQUENCE) | 🟡 suggestions use the evening window and concurrency, but don't yet read players' availability |
| Responsive (desktop/tablet/mobile with bottom tab bar), keyboard navigation, reduced motion, alt text, non-colour status cues | ✅ visually checked |
| PWA manifest, service worker (no API caching), offline banner | ✅ (PNG app icons not yet generated; SVG icon used) |

### Communications
| Channel | Status |
| --- | --- |
| Rules engine, templates (whitelisted variables, escaping, preview), outbox, claims, retries with backoff, expiry, duplicate suppression, quiet hours, muting, delivery history | ✅ |
| Website inbox | ✅ |
| Discord webhooks with restricted @mentions | ✅ (needs a webhook URL per tournament) |
| One-click picture posts to Discord (fixtures / results / standings / playoffs, themed, with preview and controls) | ✅ |
| Email | 🟡 provider code ready; needs Cloudflare Email Sending binding + sender domain |
| Web Push | ⛔ subscription and VAPID sending not implemented; the channel reports "not available" |
| Discord bot slash commands / DMs | ⛔ |
| Weekly digest | ⛔ |

## Test results (3 Dec 2026)

```
npm run typecheck                  → 0 errors (strict)
API_BASE=… npx vitest run          → 3 files, 58 tests passed (incl. 3 late-entry engine tests)
  tests/engine.test.ts             29  round robin (15 matches/5 each/3 concurrent), odd counts, double RR, scoring, forfeits,
                                       multi-way ties & subset re-ranking, flagged unresolved ties, wildcard criteria, reseeding,
                                       rematch avoidance, frozen random draws, progression, amendments/conflicts, top-two-bye,
                                       single elimination with byes, cycle detection, draw policies, Bo3, BST/DST scheduling, Elo
  tests/security.test.ts            9  dangerous file types, MIME sniffing, Discord SSRF guard, template escaping & mention
                                       neutralising, quiet hours across time zones, schema rejection of bad configs/CSS
  tests/api.integration.test.ts    17  401s in private mode, CSRF origin check, no account enumeration, role boundaries,
                                       cross-match tampering, email privacy, result idempotency & stale writes, invalid tokens,
                                       single-use invites, spectator limits, upload size/type/content checks, private media,
                                       reminder creation & cancellation, double-booking prevention, sandbox isolation,
                                       export contents, calendar token, security headers
node scripts/screenshots.mjs       → 25 pages captured, no script errors, no horizontal overflow
wrangler deploy --dry-run          → builds from a clean checkout, D1 + R2 + assets bound
```

Not automated yet: Playwright end-to-end flows (the screenshot script only captures pages), and the cron dispatcher itself (its building blocks are tested; delivery runs in production every minute).

## Security summary

- Parameterised D1 queries only; Zod validation on every input; JSON-only APIs.
- Sessions: random 256-bit tokens, stored as SHA-256 hashes, `HttpOnly; Secure; SameSite=Lax; __Host-` cookie, 30-day expiry, rotated daily on writes, revoked on password change/suspension.
- CSRF: every non-GET API call must carry our own `Origin`.
- Rate limits (D1-backed) on login, setup, magic links, invitations, results, notes, uploads, reactions and test notifications.
- No account enumeration (same response and timing for unknown emails).
- Uploads: allow-list of types, blocked executable/HTML/SVG extensions, size limits and per-player quotas, magic-byte checks after streaming to R2, random storage keys, private delivery through the Worker with `nosniff` and a sandbox CSP, unknown types forced to download.
- XSS: React escaping, no `dangerouslySetInnerHTML`, Markdown rendered by a minimal parser that never interprets HTML; YouTube is the only iframe (sandboxed, `youtube-nocookie`).
- CSP, HSTS, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`.
- SSRF: the server only fetches Discord's API/CDN and validated Discord webhook URLs.
- Secrets live in Worker secrets; the repo is public and contains none. Exports exclude credentials, sessions, emails and webhook URLs.
- Audit log of administrative and result changes; snapshots before destructive operations.

**Known limitations:** Turnstile isn't added (registration is invitation-only). Rate limits are per Worker/IP in D1, not Cloudflare WAF rules. Video uploads are limited to ~95 MB because there's no multipart upload yet. Image derivatives are made in the uploader's browser and checked on the server (Cloudflare Images isn't used, to avoid cost). Statistics are computed on request, which is fine for a small group.

## Costs

All on Cloudflare's free tier for a small group: Workers (100k requests/day; the per-minute cron uses about 1.4k), D1 (5 GB, 5M reads/day), R2 (10 GB storage, no egress fees), Workers Builds. The storage warning in Media library is a reminder, not a billing cap. If you add a payment method and go past the R2 free tier, storage costs about $0.015/GB-month. Nothing paid has been enabled.

## What you still need to provide

| Item | Needed for | How |
| --- | --- | --- |
| Discord webhook URLs, voice room links | Discord announcements/reminders, "Join room" buttons | Admin → tournament → Discord |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | "Continue with Discord" sign-in/linking | README → Discord |
| A domain with Cloudflare Email Sending, `send_email` binding, `EMAIL_FROM` | Email reminders, magic links, email verification | README → Email |
| Official game artwork you're permitted to use | Replacing the original placeholder art | Admin → Media library / Branding |
| Real map names | The three maps are labelled placeholders | Admin → Games → Dawn of War IV |

The Dawn of War IV factions (Space Marines, Orks, Necrons, Adeptus Mechanicus) and commanders (Captain, Chief Librarian, Chaplain, Company Master; Warboss, Beastboss; Chronomancer, Skorpekh Lord; Technoarcheologist, Skitarii Marshal) come from public launch coverage. Space Marine commanders aren't yet split by chapter. All of them are editable.
