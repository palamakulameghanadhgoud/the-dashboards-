# Hosting guide

How to run Campus Assistant on your own server. The steps use Ubuntu 24.04 LTS. Any Linux server with 2 GB RAM and 20 GB disk is enough for one campus.

You need:

- A server with a public IP address, or a machine on the campus network that the internet can reach.
- A domain name pointing at it, for example `assistant.klh.edu.in` (an `A` record to the server's IP).
- The Telegram bot token from @BotFather.
- A Claude API key (for voice notes, meeting minutes and the AI assistant).
- Optional: a Google OAuth client, an SMTP mailbox and a Vobiz account for phone calls (sections 6–8).

## 1. Install the software

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git curl postgresql redis-server debian-keyring debian-archive-keyring apt-transport-https

# Node.js 20
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# Caddy (HTTPS reverse proxy with automatic certificates)
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy

sudo systemctl enable --now postgresql redis-server
```

Redis must only listen on localhost (the Ubuntu default). Check with `grep ^bind /etc/redis/redis.conf`.

## 2. Create the database

Pick a long random password and keep it out of chat and email:

```bash
openssl rand -base64 24
sudo -u postgres psql -c "CREATE USER campus WITH PASSWORD '<password>';"
sudo -u postgres psql -c "CREATE DATABASE campus_assistant OWNER campus;"
```

## 3. Get the code

```bash
sudo useradd --system --create-home --home-dir /opt/campus campus
sudo -u campus git clone https://github.com/palamakulameghanadhgoud/the-dashboards- /opt/campus/app
cd /opt/campus/app
sudo -u campus cp .env.example .env
sudo chmod 600 .env
```

## 4. Fill in `.env`

Edit `/opt/campus/app/.env`. The minimum for production:

```ini
NODE_ENV=production
DATABASE_URL=postgresql://campus:<password>@localhost:5432/campus_assistant?schema=public
REDIS_URL=redis://localhost:6379

TELEGRAM_BOT_TOKEN=<from BotFather>
TELEGRAM_MODE=webhook
PUBLIC_BASE_URL=https://assistant.klh.edu.in
TELEGRAM_WEBHOOK_SECRET=<openssl rand -hex 32>

ANTHROPIC_API_KEY=<your key>

# The web server does everything; no separate worker process is needed
INTAKE_WORKER_INLINE=true
JOBS_INLINE=true
MEDIA_DIR=/opt/campus/data/media
```

Every other setting is explained in `.env.example`.

```bash
sudo -u campus mkdir -p /opt/campus/data/media
```

## 5. Build and load the staff list

```bash
cd /opt/campus/app
sudo -u campus npm ci
sudo -u campus npm run build
sudo -u campus npx prisma migrate deploy
sudo -u campus npm run seed:prod      # first time only: loads prisma/data/employees.csv
```

Before seeding, put your real staff in `prisma/data/employees.csv` on the server (not in the public repository), or seed only the Principal and PA and upload the rest from the dashboard with **Staff directory → ⬆ Upload Excel**.

## 6. Sign in with Google

1. Open https://console.cloud.google.com → create a project (for example "Campus Assistant").
2. **APIs & Services → OAuth consent screen**: choose **Internal** if klh.edu.in uses Google Workspace (only college accounts can then see it). Otherwise choose External and add the app name and support email.
3. **Credentials → Create credentials → OAuth client ID → Web application**.
   - Authorised JavaScript origin: `https://assistant.klh.edu.in`
   - Authorised redirect URI: `https://assistant.klh.edu.in/api/auth/google/callback`
4. Copy the client ID and secret into `.env`:

```ini
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
ALLOWED_EMAIL_DOMAINS=klh.edu.in,kluniversity.in
```

Only accounts on those domains can sign in, and only if their email is on a Principal or PA record in the staff list. Put the Principal's and the PA's college emails on their records (Staff directory → edit) before you rely on Google sign-in. The Telegram `/dashboard` link keeps working as a fallback.

## 7. Email (bot invites and link codes)

Staff link Telegram by sending their employee ID to the bot. The bot emails a 6-digit code to the college email on their record. Without SMTP, nobody can link in production.

With Google Workspace, create a mailbox such as `noreply@klh.edu.in`, turn on 2-step verification for it, create an **app password**, and set:

```ini
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=noreply@klh.edu.in
SMTP_PASS=<app password>
MAIL_FROM="Principal's Office <noreply@klh.edu.in>"
```

Google limits a Workspace mailbox to about 2,000 emails a day, which is plenty for invites and codes. Any other SMTP service (Zoho, Amazon SES, Brevo) works the same way.

## 8. Phone calls (Vobiz)

Every call plays one fixed message that you record yourself. Nothing is read out by a computer voice and nothing changes per person: the person picks up, hears your recording twice, and the call ends.

Until you add the Vobiz keys, calls stay in **test mode** (`CALL_PROVIDER=test`). In test mode every call is logged on the Call & message page, but no phone rings.

1. In the Vobiz console, rent an Indian number and copy your **Auth ID** and **Auth Token**.
2. In `.env`:

```ini
CALL_PROVIDER=vobiz
VOBIZ_AUTH_ID=...
VOBIZ_AUTH_TOKEN=...
VOBIZ_FROM_NUMBER=+91XXXXXXXXXX
CALLS_PER_SECOND=1
CALLS_DAILY_LIMIT=300
```

3. Restart the service, then open **Call & message → 🎙️ Call recording & log**. Record the message, or upload an MP3/WAV file, for example: "Namaste. This is a call from the Principal's office, KLH Aziznagar. Please come to the Principal's office right now. Thank you." Live calls are refused until a recording exists.
4. Make one test call to your own number from the dashboard before calling staff.

When someone answers, Vobiz fetches `https://<your domain>/voice/answer/...` to get the recording. When the call ends, it reports the result to `/voice/hangup/...`. So `PUBLIC_BASE_URL` must be the public https address, and the recording URL must be reachable from the internet. Each call link contains its own random token.

Indian rules: automated calls to Indian numbers need the caller registered on DLT (TRAI). Ask Vobiz to complete this before calling staff in bulk.

## 9. Run it as a service

`/etc/systemd/system/campus-assistant.service`:

```ini
[Unit]
Description=Campus Assistant
After=network-online.target postgresql.service redis-server.service
Wants=network-online.target

[Service]
User=campus
WorkingDirectory=/opt/campus/app
ExecStart=/usr/bin/node dist/src/server.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now campus-assistant
journalctl -u campus-assistant -f      # live log
```

## 10. HTTPS with Caddy

`/etc/caddy/Caddyfile`:

```
assistant.klh.edu.in {
    encode gzip
    request_body {
        max_size 200MB
    }
    reverse_proxy localhost:3000
}
```

```bash
sudo systemctl reload caddy
sudo ufw allow OpenSSH && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable
```

Caddy gets and renews the certificate itself. Do not open port 3000, 5432 or 6379 to the internet.

Check it:

```bash
curl https://assistant.klh.edu.in/healthz     # {"status":"ok"}
```

Then send `/start` to the bot, and open the dashboard address in a browser.

## 11. Invite everyone

1. **Staff directory → ⬇ Download Excel**. Fill in Title, Name, college Email, Mobile, Department, Designation (write "HoD" or "Head of Department" for HoDs).
2. **⬆ Upload Excel**, check the preview, tick "Email the Telegram bot link to the new people", apply.
3. For people already on the list: **📧 Email bot link to all not linked**.

Each person opens the link, sends their employee ID and types the code from the email. The PA can remove a linked Telegram account from the person's record.

## 12. Backups

Daily database dump, kept for 14 days:

```bash
sudo mkdir -p /opt/campus/backups && sudo chown postgres /opt/campus/backups
sudo crontab -e
```

```
15 2 * * * sudo -u postgres pg_dump -Fc campus_assistant > /opt/campus/backups/db-$(date +\%F).dump && find /opt/campus/backups -name 'db-*.dump' -mtime +14 -delete
```

Also back up `/opt/campus/data/media` (recordings and call clips) and `/opt/campus/app/.env`. Copy both off the server, for example to a college Google Drive, at least weekly.

Restore: `sudo -u postgres pg_restore --clean -d campus_assistant /opt/campus/backups/db-YYYY-MM-DD.dump`

## 13. Updating

```bash
cd /opt/campus/app
sudo -u campus git pull
sudo -u campus npm ci
sudo -u campus npm run build
sudo -u campus npx prisma migrate deploy
sudo systemctl restart campus-assistant
```

## Troubleshooting

| Problem | Check |
| --- | --- |
| Bot does not answer | `journalctl -u campus-assistant -n 100`. Webhook mode needs the https address to work from outside. |
| "Google sign-in is not set up" | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`, then restart. |
| Google says `redirect_uri_mismatch` | The redirect URI in Google Cloud must be exactly `<PUBLIC_BASE_URL>/api/auth/google/callback`. |
| "Your email is not on the staff list" | Add that college email to the Principal or PA record. |
| No link code email | SMTP settings; the log shows the mail error. Check spam. |
| Calls show "test" | `CALL_PROVIDER=vobiz` and its keys, then restart. |
| "Record the call message first" | Record or upload it under Call & message → 🎙️ Call recording & log. |
| Call fails with "vobiz 402" | Top up the Vobiz balance. |
| `/healthz` fails | `systemctl status postgresql redis-server`. |
