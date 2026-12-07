# Campus Assistant

Telegram bot (and, from Phase 4, an Alexa skill) for the Principal's office. It replaces the PA's paper notes: assigns tasks to employees by emp ID, records meetings and minutes, tracks follow-ups and sends reminders.

**What it does:** task assignment by text or voice with a confirm card, staff acknowledgements and reminders, meeting minutes, Principal and PA dashboards, Google sign-in for @klh.edu.in / @kluniversity.in accounts, staff access managed through an Excel sheet, Telegram linking by employee ID plus a code emailed to the college address, quick calls and messages to people, departments or all HoDs (with keyboard shortcuts), an AI command box (dashboard Ctrl+K and `/ai` in Telegram, always confirmed before anything runs), AI follow-ups on overdue tasks, and an audit log on every write.

## Stack

Node.js 20 · TypeScript (strict, ESM) · Express · grammY · PostgreSQL 16+ + Prisma · BullMQ + Redis · Claude Haiku 5.5 (Anthropic SDK, structured outputs, zod-validated) · Groq Whisper · pino · vitest. Runs natively with Node; no Docker.

## Layout

```
prisma/            schema.prisma, migrations/, seed.ts, data/{employees,holidays}.csv
src/server.ts      Express app: /healthz, /telegram/webhook, /alexa (stub)
src/worker.ts      BullMQ worker (scheduled jobs; Phase 2 enables them)
src/config/        env (zod), constants, timezone
src/db/            Prisma client + transactions, Redis
src/auth/rbac.ts   permission matrix + guards
src/channels/      telegram/{bot, commands/, callbacks/, keyboards, views, sender}, alexa/ (stub)
src/ai/            llm.ts (Claude), stt.ts (Groq), intent.ts, prompts/
src/modules/       employees, tasks, meetings, followups, notifications, audit
src/jobs/          queues + digest/escalation/follow-up job handlers (Phase 2)
tests/             vitest unit tests
```

Handlers in `channels/` only parse input and render output. Rules live in `modules/*/service.ts`; database access lives in `modules/*/repository.ts`.

## 1. What you need

| Item                          | Where to get it                                                  | Env var              |
| ----------------------------- | ---------------------------------------------------------------- | -------------------- |
| Telegram bot token            | Telegram → [@BotFather](https://t.me/BotFather) → `/newbot`      | `TELEGRAM_BOT_TOKEN` |
| Claude API access             | `ant auth login`, or an API key from https://platform.claude.com | `ANTHROPIC_API_KEY`  |
| Groq API key (Phase 2, voice) | https://console.groq.com → API keys                              | `GROQ_API_KEY`       |
| HTTPS URL (webhook mode only) | Any HTTPS reverse proxy in front of port `PORT`                  | `PUBLIC_BASE_URL`    |

In BotFather, also consider `/setprivacy` → Enable and `/setjoingroups` → Disable; the bot only works in private chats.

The model is set by `LLM_MODEL` (default `claude-haiku-5-5`, the cheapest Claude model at $0.10 / $0.50 per million input/output tokens). Any current Claude model ID works there.

## 2. Configure

```powershell
Copy-Item .env.example .env
```

Fill in at least `TELEGRAM_BOT_TOKEN`, `ANTHROPIC_API_KEY` and `DATABASE_URL` (your local Postgres user and password; Prisma creates the `campus_assistant` database if it does not exist). `REDIS_URL` defaults to `redis://localhost:6379`.

Edit `prisma/data/employees.csv` with real staff. Columns: `emp_id,name,department,designation,role,phone,active`. `role` is `principal`, `pa` or `employee`; exactly one active principal is required. **`phone` must be the number on each person's Telegram account**, because linking verifies it. Edit `prisma/data/holidays.csv` with the college calendar (`YYYY-MM-DD,name`).

The seed is idempotent: run it again after editing the CSVs. It never touches existing Telegram links.

## 3. Run locally (long polling, no public URL needed)

Requires Node 20+, PostgreSQL 16 or newer, and Redis 6.2+ (on Windows: Memurai, or Redis inside WSL).

```powershell
npm install
npx prisma migrate deploy
npm run seed
npm run dev
```

`TELEGRAM_MODE=polling` (the default in `.env.example`) means no webhook or HTTPS is needed. With the defaults the server also runs voice/meeting processing and the daily reminders, so one process is enough. Set `INTAKE_WORKER_INLINE=false` and `JOBS_INLINE=false` to move that work to `npm run dev:worker`.

`npm run seed` only adds employees that are not in the database yet; it does not overwrite names, departments or phone numbers edited on the dashboard. Use `npm run seed -- --update` to force the CSV values back.

### Dashboard

Run `npm run build:web` once (or `npm run dev:web` for live reload on port 5173). The Principal or PA sends `/dashboard` to the bot and gets a one-time sign-in link (valid 10 minutes). For local testing without Telegram: `npm run dashboard:link -- <emp_id>`.

- **Assign tasks** from the dashboard (Principal and PA): *New task*, or *＋ Assign* next to a person in the staff directory.
- **Review inbox** (PA): the Principal's voice notes and messages, split into action items. When a name matches more than one person, every match is shown with department, designation and ID, and nothing is picked until the PA chooses.
- **Staff directory**: add and edit staff (name, department, designation, mobile), deactivate, reset a Telegram link. The PA can edit staff; only the Principal can add or change a PA. Staff link Telegram by sharing the mobile number stored here.
- **Meetings & minutes**: schedule a meeting with attendees and agenda. Record it on Telegram (`/minutes`, pick the meeting, send voice notes or type, then `/done`) or upload audio / type notes on the meeting page. AI drafts the crux, key points, decisions, action items (with owner and deadline), open questions and points for the next meeting. The PA checks and chooses owners, sends it to the Principal, and the Principal approves: action items become tasks and the minutes go to attendees on Telegram. *Schedule next meeting* reuses the attendees and puts unfinished items on the agenda.
- **Requests for more time**: staff tap *Need more time* on a task in Telegram and reply with a date and reason. The PA (Follow-ups page) or the Principal (dashboard) approves or rejects; approving moves the deadline and tells the person.

### Automatic reminders (IST, Monday–Saturday, holidays in the `holidays` table skipped)

| Time  | Who       | What                                                         |
| ----- | --------- | ------------------------------------------------------------ |
| 08:30 | Principal | Morning brief: overdue, needs help, due today, meetings, approvals |
| 09:00 | PA        | Morning to-do: items to verify, overdue to chase, due today   |
| 09:05 | Staff     | Their overdue and due-today tasks with buttons               |
| 17:00 | Staff     | Tasks due tomorrow (can be turned off per person)            |
| 18:00 | PA        | End-of-day summary                                           |

Each is sent at most once per person per day. To send one now for testing: `npm run job -- principal-brief` (also `pa-morning`, `pa-evening`, `staff-morning`, `staff-evening`).

### Logo

The KLH logo is in `web/public/klh-logo.png` (sidebar, sign-in page) and `web/public/klh-emblem.png` (browser tab). Replace both files with the official artwork and run `npm run build:web`.

## 4. Run in production

Full step-by-step hosting guide (Ubuntu, HTTPS, Google sign-in, email, phone calls, backups): see [DEPLOY.md](DEPLOY.md).

Build once, then run the API and the worker as two long-running processes (Windows service, systemd, pm2 or similar):

```powershell
npm ci
npm run build
npx prisma migrate deploy
npm run seed:prod
npm start
npm run start:worker
```

Polling mode works on any machine with outbound internet. For webhook mode, put an HTTPS reverse proxy in front of `PORT` and set:

```
NODE_ENV=production
TELEGRAM_MODE=webhook
PUBLIC_BASE_URL=https://bot.your-college.edu.in
TELEGRAM_WEBHOOK_SECRET=<random string; generate one with the command below>
```

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

The API registers the webhook with Telegram on start. `GET /healthz` checks Postgres and Redis.

## 5. Test it end to end

1. **Link accounts.** Every user (Principal, PA, employees) opens the bot, sends `/start`, sends their emp ID (e.g. `2041`), then taps **Share my phone number**. Telegram sends the verified number of their own account, and it must match `employees.csv`. Five failed attempts lock that chat for an hour. Using someone else's contact card is rejected.
2. **Assign.** As the Principal or PA: `/assign Give 2041 the NAAC report due Friday`. A confirm card shows the assignee, task, due date (resolved in IST, 5 PM default) and priority. If a name matches several people (try `/assign Ask Ravi to update the timetable by tomorrow`), pick the right person from the buttons.
3. **Confirm.** The employee gets a DM with **Acknowledge / Need help / Done**. Tasks assigned by the PA are stored as `assigned_by=<principal>`, `assigned_via=pa`.
4. **Update.** The employee taps a button. The person who issued the task is notified; **Done** and **Need help** also notify the Principal. Tapping the same button twice changes nothing.
5. **Review.** `/mytasks` lists your open tasks with buttons. `/pending` (Principal/PA only) shows all open tasks grouped by person, with overdue items marked.
6. **Audit.** Every write lands in `audit_log`:

   ```powershell
   psql -U postgres -d campus_assistant -c "select actor_emp_id, action, entity, entity_id, created_at from audit_log order by id desc limit 20;"
   ```

### Offline smoke test (no Telegram or Claude keys needed)

With Postgres and Redis running, the database migrated and seeded, this drives the real bot with simulated Telegram updates. Linking, assign, ambiguity pick, confirm idempotency, Ack/Done, RBAC denials, `/mytasks`, `/pending`, audit and notification logs are all checked against the real database, with the Telegram API and the LLM stubbed. It runs in a separate `<your db>_smoke` database (created automatically) and Redis database 15, so your real data and Telegram links are never touched.

```powershell
$env:SMOKE_ALLOW_DB_WRITES='1'; npm run smoke
```

## Commands

| Command          | Who             | What                                |
| ---------------- | --------------- | ----------------------------------- |
| `/start`         | everyone        | Link Telegram to your emp ID        |
| `/help`          | everyone        | Role-aware help                     |
| `/mytasks`       | everyone linked | Your open tasks with action buttons |
| `/assign <text>` | Principal, PA   | Natural-language task assignment    |
| `/pending`       | Principal, PA   | All open tasks grouped by person    |
| `/minutes`       | Principal, PA   | Record a meeting for AI minutes     |
| `/done`          | Principal, PA   | Finish recording; draft the minutes |
| `/cancel`        | everyone        | Stop a recording or request         |
| `/dashboard`     | Principal, PA   | One-time dashboard sign-in link     |

## Development

```powershell
npm test
npm run typecheck
npm run lint
npm run format
npx prisma migrate dev --name <change>
```

The tests cover the RBAC matrix, intent parsing (mocked LLM, IST relative dates), the task service (assignment, PA-on-behalf, ambiguity, idempotent confirm and status changes, permissions, notifications) and account linking. They need no database or network.

## Security notes

- No secrets in code; the environment is validated at boot and the process refuses to start on bad config.
- The webhook is protected by Telegram's `secret_token` header.
- Every command and callback goes through `rbac.ts`; task updates are limited to the assignee (or the Principal).
- Callbacks are idempotent: assignment drafts are claimed atomically in Redis, and status changes use compare-and-set on the current status.
- User text sent to the LLM is treated as data. Its output is schema-validated, and an employee ID the model invents is discarded.
- Keep Postgres and Redis listening on `localhost` only.

## Roadmap

- Done: voice instructions with PA review, dashboard for Principal and PA, staff management, meetings and AI minutes with carry-forward, extension requests, daily briefs and reminders.
- **Next:** escalation of long-overdue work, Alexa skill (Principal only).
