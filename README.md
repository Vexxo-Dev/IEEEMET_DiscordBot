# Tech camp bot

Node.js bot for the IEEE MET SB tech camp. Phase 2 `/apply_template` remains available. Phase 4 adds secure bot-to-backend infrastructure, runtime reliability, health checks, and persistent event logging.

The bot has no database access. It only reads the template and talks to Discord. From Phase 3 on it will also call the website over HTTPS. It never receives incoming requests.

## What the command does

1. Reads `template.json` and fetches the server's roles and channels.
2. Replies privately with the full deletion and recreation plan.
3. Changes nothing until you press **Delete & recreate**.
4. Deletes every channel and every non-managed role except `@everyone`, then creates the template.
5. Ends with a summary: deleted, created, failed.

**This is destructive.** Existing channels, messages, and non-managed roles are permanently deleted. Discord-managed roles and `@everyone` cannot be deleted and are preserved. If any deletion fails, creation stops; already completed deletions cannot be rolled back.

Who can run it: a member with the **Administrator** permission whose Discord user ID is listed in `ADMIN_USER_IDS`.

## 1. Create the Discord application

1. Open <https://discord.com/developers/applications> and press **New Application**.
2. Open **Bot**. Press **Reset Token** and copy the token. This is `DISCORD_TOKEN`. Keep it secret.
3. You do **not** need a privileged intent. The bot asks for Guilds and Voice States only. Voice States is used from Phase 3 on and needs no toggle.
4. Open **OAuth2** and copy the **Client ID**. It is `CLIENT_ID` below.

## 2. Invite the bot

Open this link, with `CLIENT_ID` replaced:

```
https://discord.com/api/oauth2/authorize?client_id=CLIENT_ID&permissions=268454928&scope=bot%20applications.commands
```

`268454928` is the sum of these permissions:

| Permission | Why |
|---|---|
| View Channels | Read the server |
| Send Messages | Reply to the command |
| Embed Links | Show the plan as an embed |
| Manage Roles | Create the camp roles |
| Manage Channels | Create the categories and channels |

`applications.commands` is the scope that lets the bot register slash commands.

## 3. Role position

**The bot's own role must be ABOVE every role it will delete.** Discord will refuse to delete roles at or above the bot's highest role. The plan is blocked before confirmation if any target role is too high.

New roles are always created at the **bottom** of the role list. If you want Organizer to rank above Mentor, drag it up by hand once. The bot will not move it.

Steps: **Server Settings → Roles**, then drag the bot's role above Camper.

Also give the bot role **Manage Roles** and **Manage Channels** in that list.

## 4. Environment variables

Copy the values you need into `bot/.env`:

| Name | Required | Meaning |
|---|---|---|
| `DISCORD_TOKEN` | yes | Bot token from the Developer Portal. |
| `DISCORD_GUILD_ID` | yes | The camp server ID. Right-click the server with Developer Mode on, then **Copy Server ID**. |
| `ADMIN_USER_IDS` | yes | Comma-separated Discord user IDs allowed to use the command. Users must also have Administrator permission. |
| `TEMPLATE_PATH` | no | Path to the template. Default: `template.json` next to `src/`. |
| `BOT_DRY_RUN` | no | `true` makes Confirm create nothing. Default: `false`. |
| `CREATE_DELAY_MS` | no | Pause between two creates. Default: `400`. |
| `PLAN_TTL_MS` | no | How long a plan stays valid. Default: `900000` (15 minutes). |
| `DATA_DIR` | no | Persistent folder for the event outbox, used from Phase 3 on. |
| `SITE_URL`, `BOT_API_KEY` | later | Used from Phase 3 on. Phase 2 does not call the site. |

To enter or update these values interactively and start the bot, run `bash setup-env.sh` from this directory. Secret inputs are hidden. Leaving a prompt blank keeps its existing value, or skips adding that variable if it is not already set.

## 5. template.json

The file has four parts. Every `/apply_template` run deletes the current channels and removable roles, then recreates the roles, categories and channels described here.

- `roles` — the roles to create: `key` (name inside the file), `name` (Discord name), `color`, `hoist`, `mentionable`, `permissions` (Discord permission names such as `ManageMessages`).
- `categories` — each with `key`, `name` and `channels`.
- `tracks` — one entry per camp track, with an explicit `registrantTrack` (the exact `track` value in the registration table) and the channels for that track. The track channels go inside the category named by `category`.
- Channel fields: `key`, `name`, `type` (`text` or `voice`), `topic`, `readOnlyRoles` (these roles can read but not post), `privateRoles` (only these roles can see the channel).

Tracks use explicit keys. Nothing matches a track to a channel by name.

Campers get the **Camper** role only. The bot does not give track roles.

The template's role and channel names are recreated as written on every run.

## 6. Run it

```bash
cd bot
npm install
npm start
```

The bot registers `/apply_template` in `DISCORD_GUILD_ID` on every start. Registration is idempotent.

## 7. Dry run

Two dry-run levels:

1. **Plan only.** `/apply_template` shows all deletions and creations before changing anything.
2. **No writes at all.** Set `BOT_DRY_RUN=true`. Confirm then returns "Dry run finished" and changes nothing.

You can also print the plan without Discord, from a saved snapshot:

```bash
node src/cli-plan.js --guild-json guild-snapshot.example.json
node src/cli-plan.js --template other-template.json
```

With no flag, the same command logs in to Discord and prints the plan for the live server.

## 8. Deploy on fps.ms

The bot runs in a container. There is no systemd unit.

1. Push this folder to a Git repository that fps.ms can read.
2. Create a container app with Dockerfile build, from `bot/Dockerfile`.
3. Add the environment variables from section 4.
4. Mount a persistent volume and set `DATA_DIR` to its mount path (for example `/data`). The Phase 3 event outbox lives there, so events survive a restart.
5. Start one instance only. Two bots with the same token both answer the same interaction.

Health check: the log prints `[bot] Signed in as …` and `[bot] Registered /apply_template in "…"`.

## 9. Test checklist on a throwaway server

This command permanently deletes resources. Make a new server and do not test it on the real camp server.

1. Invite the bot with the link from section 2 and move its role above every role you intend it to delete.
2. Set `ADMIN_USER_IDS` to your Discord user ID. Your user must also have Administrator permission. Restart.
3. Run `/apply_template`. Verify the private plan lists all deletions and template creations; `@everyone` and managed roles must be listed as protected.
4. Press **Cancel** and verify nothing changed.
5. Run it again, inspect the deletion list, then press **Delete & recreate**. Verify the summary and the resulting roles, categories, and channels against `template.json`.
6. Set `BOT_DRY_RUN=true`, restart, and confirm a plan. Verify that no resources change.
7. Test a listed user without Administrator and an unlisted Administrator; both must be refused.
8. Remove **Manage Roles** or **Manage Channels** from the bot, or place its role below a role to be deleted. The plan must block confirmation.
9. Break `template.json`, restart, and run the command. It must report the problem without changing the server.
10. Open **Server Settings → Audit Log** and verify the bot's reason on each operation.

## 11. Phase 4 bot-to-backend infrastructure

The bot now calls the Supabase `bot-api` Edge Function over HTTPS. The Edge Function is deployed with `--no-verify-jwt` because the bot authenticates with `BOT_API_KEY`, not a Supabase user session.

### Additional environment variables

| Name | Required | Meaning |
|---|---|---|
| `SITE_URL` | yes | HTTPS website/Supabase base URL, for example `https://your-project.supabase.co`. |
| `BOT_API_KEY` | yes | Shared secret. It must match the Supabase secret `CAMP_BOT_API_KEY` and be at least 32 characters. |
| `BACKEND_TIMEOUT_MS` | no | Request timeout. Default 5000. |
| `BACKEND_MAX_RETRIES` | no | Bounded retries for transient failures. Default 2. |
| `OUTBOX_FLUSH_MS` | no | Event flush interval. Default 15000. |
| `OUTBOX_MAX_BYTES` | no | Maximum outbox size on disk. Default 5242880. |
| `HEALTH_HOST` | no | Health server host. Default `127.0.0.1`. In a container, use `0.0.0.0`. |
| `HEALTH_PORT` | no | Health server port. Default `0` (disabled). |

### Health checks

- `GET /healthz` returns `200` while the process is alive.
- `GET /readyz` returns `200` only after Discord is connected, commands are registered, and shutdown has not started.
- Health responses contain no secrets.

### Runtime behavior

- Gateway disconnects and reconnects are logged and recorded in the event outbox.
- Events are stored in `DATA_DIR/outbox` and flushed only after the backend accepts them.
- Retries happen only for transient failures: network errors, timeouts, HTTP 408, 429, and 5xx.
- Authentication, validation, and permission failures do not retry.
- Shutdown stops the health server, destroys the Discord client, records a shutdown event, flushes the outbox once, and exits.

### Deploy the backend

```bash
supabase functions deploy bot-api --no-verify-jwt
supabase secrets set CAMP_BOT_API_KEY="same-value-as-bot-BOT_API_KEY"
```

### Troubleshooting

- `401 unauthorized`: `BOT_API_KEY` and `CAMP_BOT_API_KEY` do not match, or the key is shorter than 32 characters.
- `429 rate_limited`: the bot exceeded the configured fixed-window limit. Wait one minute or raise `BOT_RATE_LIMIT_PER_MINUTE`.
- `503 not_configured`: one of `CAMP_BOT_API_KEY`, `DISCORD_GUILD_ID`, `SUPABASE_URL`, or `SUPABASE_SERVICE_ROLE_KEY` is missing or invalid.
- Events remain in `DATA_DIR/outbox`: the backend is unavailable or rejected them. Check bot logs and the Supabase function logs.

### Future integration points

The bot API already supports `log_events` and `resolve_camper`. Later phases can add actions for attendance and quizzes without changing the authentication, validation, or outbox pattern. Do not implement attendance, QR, or quizzes in Phase 4.

## 10. Known limitations

- Deletion is permanent. Channel messages and non-managed roles are not recoverable by the bot.
- `@everyone` and Discord-managed roles cannot be deleted. The bot also cannot delete roles at or above its highest role.
- If a deletion fails after earlier deletions succeeded, creation stops. Those earlier deletions cannot be rolled back; fix the permission issue and run the reset again.
- The plan is held in memory. A bot restart cancels open plans.
- Discord rate limits are handled by discord.js, which waits and retries. Operations run one at a time with `CREATE_DELAY_MS` between them.
- A large reset takes time. Discord allows 15 minutes between the plan reply and the final summary.
- `/apply_template` writes to the Discord audit log only. It does not post to a log channel.
