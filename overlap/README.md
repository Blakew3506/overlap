# Overlap

See when your friend groups are free, or studying, at the same time. Make groups the way you make group chats, and each one gets a shared week.

No server and no accounts. Calendar data stays in your browser.

## Features

- Several groups, each with different people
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
- A share code holds 4 weeks of times. It is **not encrypted**, so send it only to people who should see when you're busy.
- Never commit calendar files or private feed links.

## Known limits

- Friends don't sync live. They send a new share code when plans change.
- All-day events are ignored.
- In imported files, invitations you declined may still count as busy.
- A file that names a time zone without defining it is read as local time.
- Google sync reads your primary calendar only.

## Ideas for next

- A small backend with invite links, so groups update on their own
- A study timer that learns how long you really need for each exam

## Credits

Calendar parsing by [ical.js](https://github.com/kewisch/ical.js) 2.2.1 (MPL-2.0), included in `vendor/`. Everything else is MIT licensed.
