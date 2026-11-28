# CINC EDGE Booth

Mobile staff app for capturing booth leads and recording agreed appointment times. A saved appointment appears on the team’s follow-up CSV with an **Invite pending** status.

## Run locally

Use Node.js 22 or later and Python 3 with `openpyxl` installed. Import the private workbook outside Git:

```sh
python3 scripts/import-attendees.py /path/to/attendees.xlsx
```

Copy `.env.example` to `.env` and set the booth password and a random session secret of at least 32 characters. Run `npm run preview` to try both flows at `http://127.0.0.1:4180`. Preview entries go to the ignored local CSV in `private/`. Use `npm start` with a configured GitHub destination to write to the team’s CSV.

## Connect the follow-up spreadsheet

Set `GITHUB_REPO` to the **private** `owner/repository`, `GITHUB_TOKEN` to a fine-grained credential with Contents read/write for that repository, and optionally set `GITHUB_CSV` and `GITHUB_BRANCH`. The default CSV path is `edge-booth-follow-up.csv`, on the default branch. The app initializes a missing CSV, verifies the column layout of an existing one, and checks that the destination is private. Store the credential in the server’s secret settings.

Each row has a record type, follow-up status, contact fields, staff member and registration ID when available. Appointments also include the selected local date, time and IANA time zone. The team uses that information to send the calendar invite.

After signing in, open **Records** to view saved appointments or leads, export the selected tab as CSV, or share the private GitHub spreadsheet link. The link follows the repository’s GitHub permissions.

Open **Activity** to see the newest appointments and leads. It refreshes every five seconds while the feed is open. Conversation notes can be added before saving, on the confirmation screen, or from Records. Notes are stored in the same private spreadsheet and included in CSV exports.

On iPhone, open the site in Safari and choose **Share**, **Add to Home Screen**, and **Open as Web App**. Open **CINC Booth** from the Home Screen to use the standalone layout.

## Build and host

```sh
npm ci
npm test
npm run build
```

The Cloudflare Worker is built to `dist/server/index.js`. Configure a private R2 bucket binding named `ATTENDEES`, and set the server variables listed above plus `ATTENDEE_IMPORT_TOKEN`. Set `PUBLIC_ORIGIN` to the HTTPS origin of the site if the hosting proxy rewrites request URLs. Import `private/attendees.json` by sending it as JSON to `PUT /api/admin/attendees` with the import token in the bearer authorization header. Use the hosting platform’s access authorization as well if enabled.

Keep attendee data, follow-up records, and credentials out of the public repository.
