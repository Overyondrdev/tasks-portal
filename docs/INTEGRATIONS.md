# Connecting Slack and Google Calendar to Yondr Tasks

Marketing Requests and the Asset Library (Yondr's own tools, no setup for IT) are in [LINKED-TOOLS.md](LINKED-TOOLS.md).

For the IT admin. Both are already built into Yondr Tasks and **switched off**. This page says exactly what to set up,
where to paste each value, and how to check it works. Allow about 20 minutes for Slack and 5 for calendars.

You need:

- Admin rights in the Yondr Slack workspace (to create and install an app).
- Someone who can run `npx wrangler secret put` for the Cloudflare account that hosts Yondr Tasks (the hub session
  or the platform owner). You never send a secret by chat or email: you paste it into that command's prompt.
- An **app owner** in Yondr Tasks (Settings → For app owners) to switch each feature on at the end.

Addresses used below:

| | Live | Staging (test copy, fictional people) |
| --- | --- | --- |
| App | `https://tasks.overyondrdev.com` | `https://staging-tasks.overyondrdev.com` |
| Worker (for `wrangler secret put`) | `yondr-tasks` | `yondr-tasks-staging` (add `--env staging`) |

Test on staging first if you can: create a second Slack app for it (same steps, staging addresses).

---

## 1. Slack

What people get once it is on:

- **`/task Send the deck fri #sales !high`** adds a task to their own list in Yondr Tasks, with the date, tags and
  priority picked out, and replies privately with a link.
- **"Create task from message"** in any message's **⋯ → More message shortcuts** turns that message into a task
  (the text, plus a link back to the message).
- **Alerts as Slack DMs:** in Yondr Tasks Settings, each person can choose to get their "needs you" alerts (assigned
  to them, @mentioned) as a direct message instead of an email. Same rules as email: only if unseen in the app after
  10 minutes, bundled, never in their quiet hours.

How it stays safe: every request from Slack is checked against the app's **signing secret** before anything is read
(and refused if it is more than 5 minutes old). Slack users are matched to Yondr Tasks by the email on their Slack
profile, which must be an `@overyondr.com` address of someone who already uses Yondr Tasks. Tasks only ever go to
that person's own list.

### 1.1 Create the app from the manifest

1. Go to **https://api.slack.com/apps** → **Create New App** → **From an app manifest**.
2. Pick the **Yondr** workspace → **Next**.
3. Choose the **JSON** tab, delete what is there, and paste the whole of
   [`slack/manifest.json`](../slack/manifest.json) from this repository. (For staging, first replace
   `tasks.overyondrdev.com` with `staging-tasks.overyondrdev.com` in both URLs, and the name with
   "Yondr Tasks (staging)".)
4. **Next** → check the summary → **Create**.

The manifest sets everything: the `/task` command, the message shortcut, interactivity, and these bot scopes:

| Scope | Why |
| --- | --- |
| `commands` | the `/task` command and the message shortcut |
| `chat:write` | reply to the person, and send alert DMs |
| `im:write` | open a direct message with a person for their alerts |
| `users:read` | look up who ran the command |
| `users:read.email` | match their Slack account to their Yondr email |

### 1.2 Install it

1. In the app's settings, **Install App** (left menu) → **Install to Yondr** → **Allow**.
2. Still on **Install App**, copy the **Bot User OAuth Token** (it starts with `xoxb-`). Keep the page open.

### 1.3 Copy the signing secret

**Basic Information** → **App Credentials** → **Signing Secret** → **Show** → copy.

### 1.4 Paste both secrets into Yondr Tasks

Whoever has Cloudflare access runs these in the `tasks-portal` repository, pasting each value when asked (it is
never shown or stored anywhere else):

```
npx wrangler secret put SLACK_SIGNING_SECRET      # paste the Signing Secret
npx wrangler secret put SLACK_BOT_TOKEN           # paste the xoxb- Bot User OAuth Token
```

For staging, add `--env staging` to each line.

### 1.5 Switch it on and check

1. An app owner opens Yondr Tasks → **Settings** → **For app owners** → ticks **Slack**. (The box is greyed out until
   both secrets exist.)
2. In Slack, in any channel, type `/task Try Yondr Tasks tomorrow` and send. You should get a private reply:
   *Added "Try Yondr Tasks" to your tasks, due tomorrow*, with a link.
3. On any message: **⋯ → More message shortcuts → Create task from message**. A private reply links to the new task.
4. In Yondr Tasks → **Settings**, the **Slack** section now offers "Send 'needs you' alerts to me in Slack instead of
   email".

If `/task` answers "*doesn't know your Slack account yet*": that person's Slack profile email isn't their
`@overyondr.com` address, or they haven't signed in to Yondr Tasks yet. If Slack shows "*dispatch_failed*", check
the URLs in the app's settings (**Slash Commands** and **Interactivity & Shortcuts**) match the table above.

### Turning Slack off

Untick **Slack** in Settings → For app owners (instant). To disconnect for good, also remove the app in Slack
(**Settings & administration → Manage apps**) and delete both secrets (`npx wrangler secret delete SLACK_BOT_TOKEN`,
then `SLACK_SIGNING_SECRET`).

---

## 2. Google Calendar

### 2.1 The no-admin way (built, recommended): a private calendar link per person

Each person can make a private **iCal link** of their own tasks and subscribe to it in Google Calendar (or Outlook,
or Apple Calendar). Tasks with a due date appear as all-day events on that day; tasks with a go-live date appear as
"Goes live (Email): …" on that day. Only the person's own open tasks, in projects they can still see. No Google admin
setup and no Google account access are needed.

To switch it on: an app owner ticks **Calendar links** in Yondr Tasks → **Settings** → **For app owners**.

Then each person:

1. Yondr Tasks → **Settings** → **Your calendar** → **Make my calendar link** → **Copy link**.
2. Google Calendar on a computer → **Other calendars** (left) → **+** → **From URL** → paste → **Add calendar**.

Good to know:

- Google refreshes subscribed calendars on its own schedule, usually every few hours, so a change in Yondr Tasks can
  take that long to show. (Outlook and Apple Calendar refresh more often.)
- The link is the key: anyone who has it can see that person's task names and dates. It is shown once; only a hash is
  stored. **Make a new link** stops the old one at once; **Turn it off** stops it altogether.
- Workspace admins can block subscribing to outside calendars in Google Admin (Apps → Google Workspace → Calendar →
  Sharing settings). If "From URL" is missing for people, that setting is why.

### 2.2 The admin way (designed, not built): two-way push sync

Only if the team wants changes to appear in Google Calendar within seconds, or wants to drag events in Google
Calendar and have the task move. It needs Google Workspace admin work and more permissions, so it is not built until
someone asks for it. The design:

- **Google Cloud project** "Yondr Tasks", with the **Google Calendar API** enabled.
- **A service account with domain-wide delegation**, limited to the scope
  `https://www.googleapis.com/auth/calendar.events` (only events; not settings, not other calendars' sharing).
  A Workspace super admin authorises its client ID in **Admin console → Security → Access and data control → API
  controls → Domain-wide delegation**.
- Yondr Tasks would create one secondary calendar per person called "Yondr Tasks" (so it never touches their own
  events), and write each assigned task with a date as an event there, updating or removing it when the task changes.
  Event IDs would be stored per task; nothing else from Google is read.
- Secret: `GOOGLE_SERVICE_ACCOUNT_JSON` (the service account key, pasted with `wrangler secret put`). Owner switch:
  "Calendar sync" in Settings → For app owners. People could opt out in their own Settings.
- Two-way (dragging in Google moves the task) would add a Calendar push channel per person
  (`events.watch`, renewed weekly) to a new signed endpoint. One-way is the sensible first step.

Why not the ordinary "Sign in with Google" (OAuth per person) instead: each person would have to grant access and
re-grant it when tokens lapse, and the app would hold a refresh token per person. The service account keeps that in
one revocable place that IT controls. The iCal link above needs neither, which is why it is the default.

---

## Secrets summary

| Secret | Where | From |
| --- | --- | --- |
| `SLACK_SIGNING_SECRET` | `yondr-tasks` (and `--env staging` for the staging app) | Slack app → Basic Information → Signing Secret |
| `SLACK_BOT_TOKEN` | same | Slack app → Install App → Bot User OAuth Token (`xoxb-…`) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | only if push sync (2.2) is ever built | Google Cloud → service account → Keys |

Nothing else is needed for the calendar link (2.1).
