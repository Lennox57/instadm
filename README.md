# InstaAutoDM: free, open-source Instagram comment-to-DM automation

**Auto-DM links to people who comment on your Instagram reels.** Someone comments "LINK" on your reel, and they instantly get your GitHub repo, website, course or freebie in their DMs, optionally only if they follow you. It's a self-hosted, open-source **ManyChat alternative** for creators: no monthly fee, no third-party automation service, and your data stays in your own database.

Built on the official **Meta Instagram Graph API** (webhooks plus private replies), with **Next.js**, **Vercel** and **Upstash Redis**. It deploys on free tiers in about 45 minutes.

**Keywords:** Instagram auto DM · comment to DM · Instagram DM automation · auto reply Instagram comments · Instagram bot · ManyChat alternative · LinkDM alternative · Instagram Graph API · Meta webhooks · send link in DM · follow-to-unlock · creator tools

![InstaAutoDM dashboard: stats, comments vs DMs chart, top automations and live activity feed](docs/screenshots/home.jpg)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/editor.jpg" alt="Automation editor with a live phone-style preview of the DM, follow-to-unlock and public reply settings" /></td>
    <td width="50%"><img src="docs/screenshots/new-automation.jpg" alt="Pick a reel to automate from a grid of your Instagram videos" /></td>
  </tr>
  <tr>
    <td align="center"><b>Automation editor</b> with live DM preview</td>
    <td align="center"><b>Pick a reel</b> to automate</td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/automations.jpg" alt="All automations with status, comment, DM and link counts, plus pause, edit and delete" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><b>All automations</b>: pause, resume, edit and delete in one place</td>
  </tr>
</table>


---

## Contents

- [Features](#features)
- [How it works](#how-it-works)
- [What you need](#what-you-need)
- [Setup, step by step](#setup-step-by-step)
  1. [Prepare your Instagram account](#1-prepare-your-instagram-account)
  2. [Link a Facebook Page](#2-link-a-facebook-page)
  3. [Create the Meta app](#3-create-the-meta-app)
  4. [Deploy to Vercel](#4-deploy-to-vercel)
  5. [Connect the webhook](#5-connect-the-webhook)
  6. [Get a never-expiring Page access token](#6-get-a-never-expiring-page-access-token)
  7. [Log in and create your first automation](#7-log-in-and-create-your-first-automation)
- [Do I need Meta App Review?](#do-i-need-meta-app-review)
- [Local development](#local-development)
- [Project structure](#project-structure)
- [Instagram rules and limits](#instagram-rules-and-limits)
- [Sending protections](#sending-protections)
- [Troubleshooting](#troubleshooting)
- [Security and privacy](#security-and-privacy)
- [Limitations and ideas](#limitations-and-ideas)
- [License](#license)

---

## Features

**Automations**
- **Rules for one reel, the next one, or all of them.** A rule covers one reel you pick from a grid, **your next reel** (prepare it before posting, even away from home: it attaches itself to the first reel published after you saved it, on that reel's first comment, and to that reel only), **all your future reels** (every reel published after the rule was created), or **all your reels**, past and future. A reel's own rule always wins; then "next reel" rules; then the oldest global rule whose keyword matches.
- **Trigger keywords.** `link, repo, code` matches whole words, case-insensitive. Leave it empty to reply to every comment.
- **Opt-in before the link:** the first DM only carries your message and an **Envoie-moi le lien 🔗** button. The link goes out in a second DM once they tap it, so nobody who doesn't want it gets it. If Instagram refuses the button, the first DM asks them to reply instead, and any reply gets the link.
- **Followers only (optional):** tapping the button first checks whether they follow you. Followers get the link. Everyone else gets a "follow me first" message with an **I followed ✅** button that checks again.
- **Public reply under the comment** ("Sent you a DM 📩"), so people know to look in their inbox or Message requests. Write several and one is picked at random, so replies don't all look identical.
- **Pause / Resume / Delete** from the list, without editing anything.
- **Live DM preview**, a phone-style mock-up of exactly what commenters will receive, updated as you type.

**Dashboard and analytics**
- **Home:** totals for comments, DMs sent, links delivered and conversion, with **week-over-week change**. Also a 7-day **comments vs DMs** chart, your **top automations**, and a **live activity feed**.
- **Per-reel analytics:** everyone who commented, what they wrote, and what happened. The statuses are *Link sent*, *Asked to follow*, *Waiting for tap*, *No keyword*, *Paused* and *Failed*.
- **CSV export** of a reel's commenters.
- Password-protected, works on a phone, light theme.

**Reliability**
- Webhook signatures are verified with your Meta app secret.
- Duplicate webhook deliveries are ignored, so nobody gets two DMs.
- Your own comments and the app's own replies are ignored, so there are no loops.
- If the follow check itself errors, the link is sent anyway, so nobody gets stuck in a follow loop.

---

## How it works

```
Someone comments on your reel
        │
        ▼
Meta sends a "comments" webhook  ──►  /api/webhook (signature verified)
        │
        ├─ rule = the reel's own rule, else a "future reels" / "all reels" rule
        ├─ no rule / own comment / duplicate          →  ignored
        ├─ rule paused / keyword doesn't match        →  recorded, no DM
        │
        └─ private reply: your message + "Envoie-moi le lien 🔗" button (no link yet)
                │  no tap → nothing else is sent
                │  tap (or any reply) → "messages" webhook
                ▼
          followers only? ── no ──────────────────►  DM with the link
                │ yes
                ▼
          follows you? ── yes ─►  DM with the link
                │
                no ─►  "Follow me first" + "I followed ✅" button
                       (tap again → checked again)

After the first DM: optional public reply under the comment ("Sent you a DM 📩")
Every step is recorded in Redis and shown on the dashboard.
```

Under the hood it uses Meta's **Instagram API with Facebook Login**, which works through the Facebook Page linked to your Instagram account:

| What | Meta API |
|---|---|
| DM to a commenter | Private reply, `POST /me/messages` with `recipient.comment_id` |
| Buttons | Quick replies on the message |
| Follow check | `GET /{user-id}?fields=is_user_follow_business` |
| Public reply | `POST /{comment-id}/replies` |
| Your reels | `GET /{ig-id}/media` |

> **Why Facebook Login and not Unified login?** In our testing, Meta's newer **Unified login** setup delivered comment webhooks but **never forwarded incoming DMs**, so button taps never reached the app. Facebook Login with a Page token, plus subscribing the Page to `messages`, works.

---

## What you need

| | Cost | Notes |
|---|---|---|
| Instagram **Professional** account (Creator or Business) | Free | Must be **public**. |
| A **Facebook account** and a **Facebook Page** | Free | The Page is linked to your Instagram. It can be an empty Page. |
| A **Meta developer** account | Free | developers.facebook.com |
| **Vercel** account | Free (Hobby) | The Hobby plan is for **non-commercial use only**. Use Pro if you earn money with it. |
| **Upstash Redis** | Free tier | Added from the Vercel Marketplace in one click. |
| A **GitHub** account | Free | To fork this repo and deploy. |

Setup takes about 45 minutes the first time.

---

## Setup, step by step

### 1. Prepare your Instagram account

1. Switch to a **Professional** account: Instagram app → **Settings and activity → Account type and tools → Switch to professional account**, then pick **Creator** or **Business**.
2. Make sure the profile is **public**. Instagram doesn't send comment events for private accounts.
3. **Allow apps to read your messages.** Without this, Meta silently sends no DM events at all:
   - In the Instagram app: **Settings → Profile type and tools → Messaging tools → Message controls → Connected tools → Allow access to messages** → **On**.
   - On older app versions it's under **Settings → Privacy → Messages → Connected tools**.

### 2. Link a Facebook Page

1. On Facebook, create a Page (**Pages → Create new Page**) if you don't have one. Any name and category will do.
2. Link it to Instagram: open the Page → **Settings → Linked accounts → Instagram → Connect account**. Log in as your Instagram account and **allow message access** when asked.
3. Check that your Facebook account and Instagram account are in the same **Meta Account** (Accounts Center): Instagram → **Settings → Meta Account**.

### 3. Create the Meta app

1. Go to [developers.facebook.com/apps](https://developers.facebook.com/apps). Register as a developer if asked; it's free.
2. Click **Create app**.
   - **Use case:** filter by **Business messaging** and choose **Manage messaging & content on Instagram**.
   - **Business portfolio:** you can skip it ("I don't want to connect a business portfolio yet"), or pick your own.
   - Finish creating the app.
3. **Add the Messenger use case.** It provides the Page messaging permissions the app needs. Go to **Use cases → Add use cases →** filter **All →** tick **Engage with customers on Messenger from Meta → Save**.
4. **Add the Instagram messaging permissions:** **Use cases → Manage messaging & content on Instagram → Customize → API setup with Facebook login → Add required messaging permissions**.
5. Copy the **App secret**: **App settings → Basic → App secret → Show**. You'll need it in step 4 as `META_APP_SECRET`.
   - Use the **Meta app** secret. It's not the "Instagram app secret" shown on some setup screens.

> Leave the app in **Development mode**. For your own account that's enough. See [Do I need Meta App Review?](#do-i-need-meta-app-review)

### 4. Deploy to Vercel

1. **Fork** this repository on GitHub.
2. Go to [vercel.com/new](https://vercel.com/new) and **import** your fork. Don't deploy yet, or let the first deploy fail; that's fine.
3. **Add Redis:** in the Vercel project, go to **Storage → Marketplace → Upstash → Upstash for Redis → Create** (free plan) and connect it to the project. This sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.
4. **Add the environment variables** under **Settings → Environment Variables** (Production):

   | Variable | What to put |
   |---|---|
   | `META_APP_SECRET` | The App secret from step 3.5 |
   | `WEBHOOK_VERIFY_TOKEN` | Any random string you make up, e.g. from `openssl rand -hex 32` |
   | `DASHBOARD_PASSWORD` | The password you'll use to log in to the dashboard (make it long) |
   | `SESSION_SECRET` | Another random string, e.g. from `openssl rand -hex 32` |
   | `IG_ACCESS_TOKEN` | Leave it out for now; you'll get it in step 6 |

   To generate random strings in a terminal:
   ```bash
   openssl rand -hex 32
   ```
5. **Deploy.** Note your production URL, e.g. `https://your-app.vercel.app`.

### 5. Connect the webhook

The webhook is how Meta tells your app "someone commented" or "someone tapped the button".

1. In the Meta app, open **Use cases → Manage messaging & content on Instagram → Customize**. Find **Configure webhooks**, or the **Webhooks** product with **Instagram** selected.
2. Fill in:
   - **Callback URL:** `https://your-app.vercel.app/api/webhook`
   - **Verify token:** exactly the same value as your `WEBHOOK_VERIFY_TOKEN`
3. Click **Verify and save**. Meta calls your app, and it should pass straight away. If it fails, the token doesn't match or the deploy isn't live yet.
4. In the list of fields below, **subscribe** to `comments`, `messages` and `messaging_postbacks`.

### 6. Get a never-expiring Page access token

The app acts as your Facebook Page, so it needs a **Page access token**. A Page token created from a *long-lived* user token **never expires**.

**6a. Generate a user token with the right permissions**

1. Open [Graph API Explorer](https://developers.facebook.com/tools/explorer/).
2. Under **Meta App**, pick your app.
3. Under **Permissions → Add a Permission**, tick all of these:
   - `instagram_basic`
   - `instagram_manage_comments`
   - `instagram_manage_messages`
   - `pages_show_list`
   - `pages_read_engagement`
   - `pages_messaging`
   - `pages_manage_metadata`
   - `business_management`
4. Click **Generate Access Token**. A Facebook popup opens: select your **Page** and your **Instagram account**, approve, and the popup closes by itself.

**6b. Make it long-lived**

1. Click the copy icon next to the token.
2. Open the [Access Token Debugger](https://developers.facebook.com/tools/debug/accesstoken/), paste it, click **Debug**, then **Extend Access Token** at the bottom. Copy the new **long-lived** token.

**6c. Swap it for your Page token**

Run this in a terminal, pasting the long-lived token where shown. The leading space keeps the token out of your shell history in most shells:
```bash
 curl -s "https://graph.facebook.com/v27.0/me/accounts?fields=name,access_token,instagram_business_account&access_token=PASTE_LONG_LIVED_TOKEN_HERE"
```
In the output, find the Page whose `instagram_business_account` is your Instagram account, and copy its **`access_token`**. That's your Page token.

To confirm it never expires (optional): paste it into the Access Token Debugger. **Expires** should say **Never**.

**6d. Save it**

1. In Vercel, add `IG_ACCESS_TOKEN` with the Page token, then **redeploy**: **Deployments → … → Redeploy**.
2. Treat this token like a password. Anyone who has it can send DMs as you.

### 7. Log in and create your first automation

1. Open `https://your-app.vercel.app`, log in with `DASHBOARD_PASSWORD`, and click **Connect Instagram**. This finds your Instagram account through the Page and **subscribes the Page to DM events**, which is required for the button flow.
2. Click **+ New automation**, pick a reel, set a keyword and your link, choose the delivery mode, and click **Save automation**.
3. **Test it** from a second Instagram account: comment the keyword on that reel.
   - The DM arrives in their **Message requests** if they don't follow you; that's normal Instagram behaviour.
   - The commenter appears on the reel's page in the dashboard within a few seconds.
   - You can watch the server logs in Vercel → **Logs**. Look for `Private reply with button sent`, `Event: quick reply`, `Opt-in for rule`, `Sent link message` and `Public reply posted`.

---

## Do I need Meta App Review?

**Not for your own account.** In our testing (November 2026), with the app in **Development mode** and no Business Verification:
- ✅ **Strangers' comments** arrived, and they received the **link DM**.
- ✅ The **followers-only flow** worked for strangers: button tap → follow check → "follow first" → link.
- ✅ **Public replies** under comments were posted.

Meta can change these rules at any time. If your automation stops reaching people who aren't linked to your accounts, check the server logs for permission errors.

**You do need App Review** if you let **other creators** connect *their* Instagram accounts to your deployment, for example if you run it as a SaaS. That means:
1. **Business Verification** of a registered business.
2. **App Review** for Advanced Access to `instagram_manage_comments`, `instagram_manage_messages` and `pages_messaging`, with a screencast of the flow.
3. Switching the app to **Live**.

---

## Local development

```bash
git clone https://github.com/<you>/<your-fork>.git
cd <your-fork>
npm install
cp .env.example .env.local   # fill in the values (KV_* from your Upstash database)
npm run dev                  # http://localhost:3000
npm test                     # unit tests (keywords, signatures, analytics)
npm run lint
```

Meta can only send webhooks to a **public HTTPS URL**. To test webhooks locally, expose your dev server with a tunnel such as `cloudflared tunnel --url http://localhost:3000`, and point the Meta webhook at that URL temporarily. Or simply test on a Vercel preview deployment.

`.env.local` is git-ignored, so keep your real values there and **never** in `.env.example`.

---

## Project structure

```
app/
  (dash)/                     Password-protected dashboard (shared sidebar layout)
    page.tsx                  Home: stats, chart, top automations, activity feed
    automations/page.tsx      All automations: pause/resume, edit, delete
    automations/new/          Step 1: pick a reel
    automations/[mediaId]/    Settings + live DM preview + commenters + CSV export
  login/                      Password login
  api/webhook/route.ts        Meta webhook: verification (GET) + events (POST, signed)
  api/jobs/send/              Delayed sends, called by QStash (signed)
  api/admin/kill/             Kill switch (ADMIN_SECRET)
  api/admin/usage/            Meta usage, sends, pause, recent errors (ADMIN_SECRET)
  api/export/[mediaId]/       CSV export (login required)
  actions.ts                  Server actions: login, connect, save/pause/delete automation
  RuleForm.tsx                Automation editor with the phone preview
  ui.tsx, icons.tsx           Stat tiles, badges, area chart (SVG), icons
lib/
  bot.ts                      The automation logic (comment → DM → follow check → link)
  ig.ts                       Meta Graph API calls
  store.ts                    Redis: account, automations, events, de-duplication
  util.ts                     Pure helpers: keywords, signatures, analytics (unit-tested)
  session.ts                  Signed session cookie
  hardened.ts, dmVariants.ts  Protections: delay, blackout, Meta usage thresholds, variants (pure, unit-tested)
  queue.ts                    Delayed sends through QStash
  guard.ts, alerts.ts         Kill switch, rate-limit pauses, 403 monitoring, Sentry alerts
tests/util.test.ts            Unit tests (node --test)
tests/bot.test.ts             Webhook flows with Meta and Redis mocked
```

**What's stored in Redis:**

| Key | Contents |
|---|---|
| `account` | Your Instagram account ID and username |
| `rules` | One rule per key: a reel's media ID, or `g<hex>` for a "next reel" / "future reels" / "all reels" rule |
| `bound:<rule key>` | The reel a "next reel" rule attached itself to |
| `events:<rule key>` | The last 1,000 comments/DMs for that rule (for analytics), at most 30 days old |
| `pending:<user>` | Which rule a commenter is waiting on (expires in 7 days) |
| `media_info:<id>` | Publication date and type of a commented media, for "future reels" rules (expires in 30 days) |
| `job:<id>` | A delayed send waiting for its time (hardened; expires in 24 hours) |
| `send_log` | Times of the sends of the last 24 hours, for the usage endpoint (hardened) |
| `send_outcomes:all`, `send_outcomes:403`, `send_outcomes:errors` | Sends of the last hour, those refused with a 403, and those refused with any 4xx (hardened) |
| `meta_calls` | Times of the calls to Meta of the last hour, for the 200/h cap (hardened) |
| `meta_usage:app`, `meta_usage:buc` | The last `x-app-usage` / `x-business-use-case-usage` received (hardened; expire in 24 hours) |
| `simplechat:pause` | Current rate-limit pause: until when, and why (hardened; expires with it) |
| `simplechat:ratelimit:strikes` | Rate-limit errors in a row, for the backoff (hardened; expires after 30 calm minutes) |
| `meta_errors:<category>` | The last 10 Meta errors of a category (hardened; expires in 7 days) |
| `simplechat:errors:reads:<day>` | Failed reads from Meta that day (hardened; expires in 7 days) |
| `simplechat:kill` | `1` = nothing is sent (hardened) |
| `seen:<id>` | De-duplication of webhook deliveries (expires in 7 days) |

---

## Instagram rules and limits

- **One DM per comment.** Instagram allows a single "private reply" per comment, sent within **7 days** of the comment.
- **24-hour window:** after someone taps a button or replies, you can message them for 24 hours.
- **Message requests:** DMs to people who don't follow you land in their **Requests** folder. The public reply helps them find it.
- **Rate limit:** about **750 private replies per hour** per account.
- **Only new comments** are handled. Comments made before an automation existed aren't processed.
- **Public account required** for comment events.

---

## Sending protections

Off by default. `SIMPLECHAT_HARDENED=1` turns all of them on; redeploy after changing it. They need **Upstash QStash** (`QSTASH_*`, see `.env.example`): without it, nothing is sent and comments are recorded as *Failed*.

- **Random delay:** each private reply goes out 3 to 10 seconds after the comment (uniform jitter). The commenter's row shows *Programmé* until then. A rule paused or deleted meanwhile sends nothing. The job waits in Redis (`job:<id>`, 24 hours at most); QStash only receives its id.
- **Rate limits, from Meta's own usage headers:** there is no fixed DM cap any more. Every response from Meta carries how much of its quota the app has used, in %; sending follows that instead of guessing:

  | Signal from Meta | What happens |
  |---|---|
  | `x-app-usage` `call_count` above 90% | sending paused 5 minutes |
  | `x-business-use-case-usage` `call_count` above 85% | sending paused 5 minutes |
  | error (#4) or (#80004) | exponential backoff: paused 1, 2, 4, then 8 minutes (back to 1 minute after 30 calm minutes) |
  | 200 calls to Meta in the last hour (ours, reads included) | sending paused until the oldest call leaves the hour: a hard cap behind Meta's limits |

  Nothing is dropped during a pause: queued replies, button taps and a reply caught mid-send wait for its end, plus the random delay. Reads (follow check, reels) go on. Each new pause raises a Sentry warning.

  *Why the change:* the earlier caps (8 DMs per hour, 50 per day) were arbitrary numbers, unrelated to what Meta actually allows the app; they dropped legitimate replies on a busy reel while saying nothing about the real limits. Meta's recommendations (02/12/2026) are to follow the usage headers it sends on every response and to back off on its rate-limit errors, which is what the app does now. Sends are still counted over the last hour and 24 hours, for observability only.
- **Night blackout:** nothing goes out between 02:00 and 07:00 Paris time. Comments and button taps received meanwhile are stored and answered from 07:01, each with its random delay. Not required by Meta, kept out of caution: DMs at night also read as a bot to the people who get them.
- **Message variants:** the first DM is drawn at random from the rule's own messages if it has 3 or more; otherwise they are completed up to 5 with the generic ones in `lib/dmVariants.ts`.
- **Kill switch:** Redis key `simplechat:kill` = `1` stops every send (DMs, links, public replies); each blocked send raises a Sentry warning. Comments and queued sends that come due meanwhile are dropped; people who tapped the button can tap again later.

  ```bash
  curl -X POST https://your-app.vercel.app/api/admin/kill -H "Authorization: Bearer $ADMIN_SECRET" -d '{"on": true}'   # false to resume, no body to toggle
  ```
- **403 monitoring:** if more than 5% of the sends of the last hour were refused by Meta with a 403, and the hour holds at least 20 sends, a critical Sentry alert (level `fatal`, tag `severity: critical`) is raised and the kill switch turns on until you turn it off.
- **Usage endpoint:** what the protections see, for checking on them:

  ```bash
  curl https://your-app.vercel.app/api/admin/usage -H "Authorization: Bearer $ADMIN_SECRET"
  ```

  Returns the last `x-app-usage` and `x-business-use-case-usage` received, sends over the last hour and 24 hours, calls to Meta over the last hour against the cap of 200, the current pause if any, and the last 10 Meta errors of each category.
- **Meta errors in Sentry:** every send refused with a 4xx (400, 403, 429...) and every read (follow check, media) refused with a 400, 403 or 429 is captured as a Sentry exception, with Meta's error code, message, type and trace id, the endpoint, the comment id and the last 4 characters of the recipient id. (#4), (#10) and (#80004) are distinct categories (tag `meta_error_category`: `rate_limit_app`, `permission_denied`, `rate_limit_business_use_case`, one Sentry issue each), and every Meta error is tagged `error_code`, `call_count_at_time` and `estimated_time_to_regain_access`. Tokens are masked (`access_token=***MASKED***`) and `IG_ACCESS_TOKEN`, the Page token, `META_APP_SECRET`/`APP_SECRET` and `ADMIN_SECRET` are removed from everything sent to Sentry (see [Security and privacy](#security-and-privacy)). Failed reads also add one to the Redis counter `simplechat:errors:reads:YYYY-MM-DD` (one key per UTC day, kept 7 days; visibility only: reads never turn the kill switch on).

---

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Webhook **Verify and save** fails | `WEBHOOK_VERIFY_TOKEN` in Vercel doesn't match, or you haven't redeployed since setting it. |
| Nothing arrives in the logs when someone comments | The reel isn't automated, the account is private, or `comments` isn't subscribed in the webhook settings. |
| `Webhook rejected: bad signature` in the logs | `META_APP_SECRET` is wrong. It must be the **Meta app** secret (App settings → Basic). |
| The first DM works, but **tapping the button does nothing** | 1) Turn on **Allow access to messages** (step 1.3). 2) Click **Reconnect** in the dashboard to subscribe the Page to DM events. 3) Make sure `messages` and `messaging_postbacks` are subscribed in the webhook settings. |
| **Reconnect** says "permissions needed: pages_messaging / pages_manage_metadata" | Add the **Messenger** use case (step 3.3) and regenerate the token with all 8 permissions (step 6). |
| "IG_ACCESS_TOKEN must be a Page token…" | You saved the user token. Do step 6c to get the Page token. |
| **Tester invite** shows "There was a problem accepting" | That's a Meta bug. Retry in a private window, or remove and re-add the tester. Not needed for Facebook Login anyway. |
| The commenter says no DM arrived | Check their **Message requests**. On the dashboard, a **Failed** status means Meta refused; the Vercel logs show the exact error. |
| "API setup with Instagram login is not available for newer apps" | Expected. Use **API setup with Facebook login** as described above. |

---

## Security and privacy

- **Secrets live only in environment variables:** Vercel, or `.env.local` locally. The repo ignores every `.env*` file except the blank `.env.example`. Before pushing, you can double-check with `git status` that no `.env.local` is listed.
- **Webhooks are verified** with an HMAC-SHA256 signature of the raw body, using your app secret. Unsigned or forged requests get `401`.
- **Dashboard access:** one password, compared in constant time, and a signed, HTTP-only, secure cookie valid for 30 days.
- **The Page token travels in the query string, by necessity.** Meta's Graph API refuses `Authorization: Bearer` for Page access tokens obtained with Facebook Login for Business (error 200 "Provide valid app ID"), so every call to `graph.facebook.com` carries `access_token=` in its URL. Masking is the defense in depth that makes up for it:
  - the URL itself is never logged (`DEBUG_TIMING` prints the path without its query string);
  - every error built from a Meta call (Meta's answer, network failures) has its token replaced by `access_token=***MASKED***` before it reaches the console, Sentry or the dashboard (`maskToken` in `lib/alerts.ts`, also for URL-encoded and JSON forms);
  - everything sent to Sentry goes through a scrubber, then again through `beforeSend`/`beforeBreadcrumb` over the whole event (message, exception, `request.url`, contexts, extra, breadcrumbs), which also removes `IG_ACCESS_TOKEN`, the resolved Page token, `META_APP_SECRET`/`APP_SECRET` and `ADMIN_SECRET`;
  - no endpoint returns or redirects to a Meta URL.
- **If a token leaks:** generate a new Page token (step 6), update `IG_ACCESS_TOKEN`, redeploy, and change your Facebook password to invalidate the old one. To rotate `SESSION_SECRET` or `DASHBOARD_PASSWORD`, just change them and redeploy.
- **Commenter data:** the app stores commenters' usernames, comment text and statuses (last 1,000 per reel) to show you analytics. A daily Vercel cron (`/api/cron/purge-events`) deletes events older than 30 days; it needs `CRON_SECRET` set in Vercel. Deleting an automation deletes its data. If you run this for other people, publish a privacy policy.

---

## Limitations and ideas

**Current limits:**
- One Instagram account per deployment.
- Reels only. Photos and carousels aren't listed in the picker.
- Analytics keep the last 1,000 events per reel.
- Chart days are cut at server time (UTC on Vercel).

**Ideas welcome as PRs:**
- Story-reply and DM-keyword automations
- Link-click tracking
- Multiple accounts
- AI-written replies

---

## License

[MIT](LICENSE): free to use, modify and self-host.

