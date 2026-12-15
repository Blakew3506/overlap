# Overlap

See when your friend groups are free, or studying, at the same time. Make groups the way you make group chats, and each one gets a shared week.

Out of the box there is no server and no account, and calendar data stays in your browser. Turn on **shared groups** (below) and friends can join a group with a link.

## Features

- Several groups, each with different people; rename or delete them any time
- Shared groups with invite links, where only the creator can rename, delete or remove people
- **Study** view: who is already studying at the same time, and when everyone could
- **Hang out** view: when people are free
- Import `.ics` files from Google Calendar, Apple Calendar or Canvas
- Optional Google Calendar sign-in
- Paint a weekly schedule by hand
- Swap "share codes" in a group chat to compare with friends
- Copy an invite, or add a time to your calendar

## Run it

You need Python (to serve the files). Node 22 or newer is only needed for tests.

```
python3 -m http.server 8000      # on Windows: python -m http.server 8000
```

Open http://localhost:8000. Double-clicking `index.html` will not work, because browsers block JavaScript modules opened from a file.

```
npm install
npm test
```

The tests include the database rules, run against a real Postgres inside Node ([PGlite](https://pglite.dev)).

## Put it online with GitHub Pages

1. Create a GitHub repository and push these files.
2. In the repository, open **Settings → Pages**.
3. Choose **Deploy from a branch**, then `main` and `/ (root)`.

Your app appears at `https://<username>.github.io/<repository>/`.

## Turn on Google sign-in

1. In the [Google Cloud console](https://console.cloud.google.com), create a project and enable the **Google Calendar API**.
2. Set up the OAuth consent screen. Choose an external audience and add your friends as test users (up to 100).
3. Add the scopes `calendar.freebusy` and, for study detection, `calendar.events.readonly`.
4. Create an **OAuth client ID** of type *Web application*.
5. Under *Authorized JavaScript origins*, add `http://localhost:8000` and `https://<username>.github.io`.
6. Paste the client ID into `src/config.js`.

People see an "unverified app" warning until Google verifies it.

## Turn on shared groups

This uses a free [Supabase](https://supabase.com) project and the Google client ID from the section above.

1. At supabase.com, sign in with GitHub and create a **New project** on the free plan.
2. Open **SQL Editor**, paste all of [`supabase/schema.sql`](supabase/schema.sql) and press **Run**.
3. Open **Authentication → Sign In / Providers → Google**, turn it on, paste your Google client ID into **Client IDs** and save. The client secret is for a different sign-in method. If the form insists on one, paste it there only, never into this code.
4. Copy the **Project URL** and the **publishable key** (the **Connect** button shows both) into `src/cloud-config.js`.
5. Commit and push. Sign in under **My calendar**, then make a group with **+ New group → Shared**.

Make invite links from your published site. A link made on `localhost` only opens on your own computer.

The free plan pauses a project after about a week with very little use. If shared groups stop loading, open the Supabase dashboard and press **Resume project**.

## Get a calendar file

| From | Steps |
|---|---|
| Google Calendar (computer) | Settings → Import & export → Export, then unzip |
| Apple Calendar (Mac) | Select a calendar → File → Export → Export |
| Canvas | Calendar → Calendar Feed, open the link |
| iPhone only | No export button. Paint the week in the app |

A file is a snapshot. Import it again when your schedule changes.

## How the matching works

Each calendar becomes two sorted lists of intervals: busy and studying. For every day, `commonWindows` in `src/overlap.js`:

1. cuts the day wherever anyone's status changes (a sweep line),
2. records who is available in each piece,
3. intersects neighbouring pieces and keeps the **maximal** windows, those that can't grow without losing someone.

With `n` pieces and `m` people this is about `O(n² · m²)` in the worst case, which is instant for friend-sized groups. Suggestions are ranked by people, then length (capped at 3 hours), then date.

## Privacy

- Event names are checked for study words and then discarded. Only times are saved.
- With Google sign-in, the default permission returns free/busy times only.
- Shared groups store your display name and up to 8 weeks of busy and study times in the Supabase project. Members of your groups can see them, and so can whoever owns that project. Your times are deleted once you are in no shared group; your name stays until the account is deleted.
- Anyone with a group's invite link can join it until the group is deleted. Removing someone blocks that Google account.
- A share code holds 4 weeks of times. It is **not encrypted**, so send it only to people who should see when you're busy.
- Never commit calendar files or private feed links.

## Known limits

- In local groups, friends don't sync. They send a new share code when plans change.
- In shared groups, someone's times update only when they open Overlap. Google Calendar times also need **Sync again**.
- A group has one admin, its creator, and that can't be handed to someone else.
- All-day events are ignored.
- In imported files, invitations you declined may still count as busy.
- A file that names a time zone without defining it is read as local time.
- Google sync reads your primary calendar only.

## Ideas for next

- Refresh Google Calendar times automatically
- A study timer that learns how long you really need for each exam

## Credits

Calendar parsing by [ical.js](https://github.com/kewisch/ical.js) 2.2.1 (MPL-2.0) and shared groups by [supabase-js](https://github.com/supabase/supabase-js) 2.120.0 (MIT), both included in `vendor/`. Everything else is MIT licensed.
