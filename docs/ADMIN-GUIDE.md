# Administrator guide

The site is built so you can play in the tournament instead of running it. Day-to-day, Administration → **Overview** lists only what needs a human: blockers (red) and warnings (amber), each with a **Resolve** link.

## Inviting your friends
Administration → **Players & access** → *Invite someone*. Choose a role (Player by default), and optionally a tournament to join or an existing player record to claim. Without a tournament the link is a general sign-up. Set days or uses to 0 for no limit (player and spectator links only). Copy the link: it's shown once and can be revoked. New members join with Discord and choose the games they compete in.

To invite people who are already registered, select them on the last step of the tournament wizard, or on the tournament's **Participants** tab while registration is open. Discord gets one post mentioning them, each gets an inbox message, and they accept or decline on the tournament page. This is a channel post, not a private message: private messages would need a Discord bot. If you add players before they've signed up (to seed a tournament), invite them with "Claims player record" so their history attaches to their new account.

## Running a tournament
1. **Create**: Tournaments → *Create tournament*. Pick the game and a template (six-player league + wildcard playoffs is the default; the alternative gives the top two semi-final byes), name it, choose players in seed order and their factions, tweak format/scoring (Simple or Advanced), pick hero art, preview the match counts and **Launch**. Launching generates the 15 league fixtures (5 rounds × 3 simultaneous matches). The wizard autosaves; you can also *Save as draft*.
2. **Schedule** (optional): the tournament's admin page → *Fixtures & results* → *Suggest a schedule* fits fixtures into your evening window (default 21:00–23:00 UK) without double-booking. Apply as *suggestions* or *confirmed*. Drag fixtures between days on the calendar. Players can also set or change their own match times; unscheduled matches can be played any time.
3. **Play**: players report their own results in two clicks (no opponent confirmation). Standings update instantly. Use the **Live Centre** on tournament nights.
4. **Playoffs**: once the league ends, *Control → Generate playoffs*. Seeds come from the table; if a tie affects seeding you'll be asked to resolve it (Standings tools → Administrator determination, or add a tiebreak match). The bracket fills itself as results come in; the wildcard and semi-final draw are fixed once decided.
5. **Knockout draws** never advance anyone automatically. The match shows "needs resolving" until the players replay it (default), scores decide it, or a moderator reports the winner.
6. The champion is crowned automatically when the final is reported. Archive the tournament when you're done; it stays in the Hall of Fame and archive.

## Fixing mistakes
- **Wrong result**: open the match → *Amend result* (moderators/admins can edit any match). Result history is kept.
- **Changing an earlier result after later playoff rounds were played**: the admin overview flags the conflicting matches. Open the earlier match → *Reset result*: it resets every dependent playoff match too (after taking a snapshot).
- **Undo anything big**: *Data & recovery → Snapshots → Restore*. Snapshots are automatic before resets, withdrawals and restores. Restores never re-send old notifications.
- **Players joining late**: *Participants → Add*. Once fixtures exist, this creates only the newcomer's matches (one against each current player). They go into upcoming rounds where both players are free, or into catch-up rounds at the end. Played and booked matches, times and reminders aren't touched. Late entry closes when the league reaches the cut-off set in *Rules* (default 50% played). Admins can still add someone past the cut-off after a warning, but nobody can be added once the league is finished or the playoffs have started. If *Max players* is too low, it's raised automatically. A tournament invitation does the same, up to the cut-off. To let members join late themselves, tick *Members can join late themselves* in *Rules*. Don't use *Regenerate unplayed fixtures* for this: it rebuilds all unplayed matches and loses their booked times.
- **Players leaving**: *Participants → Withdraw*. You decide whether their results stand or are voided; unplayed matches are cancelled. Then *Control → Regenerate unplayed fixtures* if needed (played matches are always kept).
- **Point penalties or bonuses**: *Standings → Award or remove points* (a reason is required and shown publicly).

## Rules
*Rules* tab: every value is editable. Saving creates a new rules version (players see the history). If the change re-ranks completed matches (e.g. scoring), you'll see the impact and must confirm. Stages can't be restructured once matches are played; duplicate the tournament instead.

## Trying things safely
*Data & recovery → Copy into sandbox* makes an isolated copy (marked "Sandbox") where you can enter fake results, test tiebreakers and wildcards, and preview the bracket. Sandboxes never send notifications and never appear in history. Discard it when finished. The public Standings page also has a **What-if calculator** for everyone.

## Look & feel
- **Branding**: colours, fonts, sizes, corner radius, panel style, overlay darkness, light/dark mode, logo, banner, victory/defeat/trophy art and the default avatar, with live preview and contrast warnings. Presets give quick starting points.
- Games and individual tournaments can override any of these (their own admin pages). Unset values inherit.
- **Media library**: upload your own screenshots or artwork you have the right to use, organise by collection/tag, see where each file is used before deleting, and replace a file everywhere at once.

## Notifications
Administration → **Notifications**. Default rules: when scheduled (inbox), 24 h before (inbox + Discord), 1 h before (Discord), 10 min before (Discord + push), rescheduled, cancelled, results (inbox + Discord), playoffs and champion. Edit, pause, duplicate (copies start paused) or create rules. Templates support only whitelisted `{{variables}}` with preview. *Delivery history* shows every send, skip and failure with a retry button. Players choose their own channels, categories, quiet hours and mute periods, which can only remove notifications, never duplicate them.

## Roles
Owner (everything, incl. administrators, settings and backups) › Administrator (tournaments, games, branding, media, notifications) › Moderator (results, fixtures, content moderation) › Player › Spectator (view, comment, react). All checks happen on the server.

### Picture posts to Discord

Admin → tournament → **Discord** tab → **Post a picture to Discord**. Choose **Fixtures**, **Results**, **Standings** or **Playoffs**, then pick the rounds. You can turn the player line-up, the standings table and booked times on or off, and edit the title, subtitle, an optional "stamp" (e.g. *Roster full*), the footer lines and a message. The preview updates as you go. **Post to Discord** sends the picture to the announcements or results channel, and **Download PNG** saves it. The picture is drawn in your browser, using the tournament's theme, colours and art. @everyone and @here are always switched off. Moderators can post too.

### Open pool vs rounds

*Rules → League → Fixture order*. **Open pool** (the default) lists every fixture as available at once: players play whoever they can, whenever both are free, and the fixtures page splits into *Open* and *Played*. **Rounds** groups fixtures into rounds. Switching between them only relabels fixtures. Results, times and standings are never changed.

### 2v2 team events

*Rules → Match type → 2v2*. While registration is open, each player picks a partner (and optionally a team name) on the tournament page. Organisers can pair any two players under *Participants → Add team*. Either partner can leave the team until it has played. Fixtures, results and standings then work exactly as in 1v1, with teams in place of players. Either partner can report results.

### Moderators

Moderators see *Administration → Tournaments*, with the **Participants** and **Discord** (picture posts) tabs. They can add existing players, create new players, pair teams, and change any player's portrait from that player's page.


### Live team draw (2v2)

*Tournament → Team draw* (or *Participants → Live team draw*). Share the page link first; press **Start the draw** and everyone with the page open watches the cards shuffle and the pairs being dealt into teams, in sync. **Re-draw teams** breaks up every team and draws again (only while no match has been played) and rebuilds the fixtures. Each partner picks their own faction on the tournament page and can **lock it in**; organisers can change or unlock factions on the Participants tab.
