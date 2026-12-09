# Consent-based Live Location Sharing (no database)

This project uses Node.js, Express, Socket.IO, browser GPS, Leaflet/OpenStreetMap, and two local JSON files. No PostgreSQL, MySQL, or other database is required.

## Features
- Create a private owner dashboard link and a separate share link.
- Friend must open the share link, grant browser location permission, and press **Start sharing**.
- Friend can stop sharing at any time.
- Live map, latitude, longitude, GPS accuracy, and update time.
- Location history (latest 500 points displayed; up to 5,000 stored per session).
- Owner secret token is hashed before it is stored.
- Sessions expire after 24 hours by default (configurable up to 7 days).
- Expired session data is deleted automatically.

## Requirements
- Node.js 20 or newer.
- No database and no database account.
- HTTPS for GPS access on phones. `http://localhost` is allowed for local testing on the same computer.

## Run on your computer
1. Install Node.js 20+ from https://nodejs.org/.
2. Extract this ZIP and open the `live-location-sharing` folder in VS Code.
3. Open the terminal in that folder.
4. Run `npm install`.
5. Optional: copy `.env.example` to `.env` and change `SESSION_TTL_HOURS`.
6. Run `npm start`.
7. Open http://localhost:3000 and click **Create sharing link**.
8. Open the owner dashboard link in your browser. Send the share link to your friend.

For two-phone testing, deploy the app to an HTTPS host. Opening `localhost` on your phone points to the phone itself, not your computer.

## Free hosting (important file-storage limitation)
You can deploy the Node.js app to a free host that supports persistent WebSockets, such as a free web-service tier where available. Set the build command to `npm install` and start command to `npm start`. Set `SESSION_TTL_HOURS=24` if desired.

**Important:** this app writes `data/sessions.json` and `data/locations.json` inside its project folder. Many free hosting plans use an ephemeral filesystem: files can be lost when the service restarts, redeploys, or sleeps. Some free hosts also do not provide persistent disks. Therefore JSON-file storage is suitable for local use and demos, but it cannot guarantee durable location history on a free cloud host. To retain data reliably in the cloud, use a host that offers a persistent disk (which may be paid) or a database. Do not assume a free host preserves files.

## Data files
The server automatically creates:
- `data/sessions.json` — session metadata and hashed owner tokens.
- `data/locations.json` — location history.

Back up these files if you need to preserve local test data. Do not commit the `data` folder or `.env` to a public Git repository.

## Privacy and limitations
- The share link is an invitation, not a hidden tracker. The friend must explicitly start sharing and grant browser location permission.
- The owner dashboard URL contains a secret key. Treat it like a password and do not share it publicly.
- The browser sends GPS updates only while the sharing page is open, permission is granted, and the connection is active. Mobile browsers may pause background tabs. This is not covert or guaranteed background tracking.
- A lost connection stops sharing. The user can stop sharing with the Stop button.
- The demo is not hardened for large-scale public use. Add stronger account/session management and abuse controls before production use.
- OpenStreetMap tiles require an internet connection and are subject to the tile service usage policy.

## Troubleshooting
- **Location requires HTTPS:** use your deployed `https://` URL; browsers restrict GPS on ordinary HTTP sites.
- **Permission denied:** enable location permission for the site in browser settings, reload, and press Start sharing again.
- **No updates:** keep the share page open, check phone location services, and ensure the browser is connected.
- **History disappeared after redeploy:** the hosting provider likely reset its ephemeral filesystem. Use local backups or persistent storage.
