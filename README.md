# Consent-based Live Location Sharing

Runs on Netlify: static pages in `public/`, an Express + Socket.IO backend on a Netlify Server (`netlify/server/index.ts`), and sessions and location history stored in Netlify Database (Postgres, managed with Drizzle in `db/`).

## Features
- Create a private owner dashboard link and a separate share link.
- Friend opens the share link, grants browser location permission, and presses **Start sharing**. They can stop at any time.
- Live map, coordinates, GPS accuracy and update time; history of the latest 500 points.
- The owner secret token is hashed before storage.
- Sessions expire after 24 hours by default (`SESSION_TTL_HOURS`, 1–168). Expired sessions and their history are deleted.

## Develop
- `npm install`
- `npx netlify dev --port 8889`
- After changing `db/schema.ts`, run `npx drizzle-kit generate --name <change>`. Netlify applies migrations on deploy.

## Privacy
- Sharing only happens while the share page is open with permission granted. It is not background or covert tracking.
- Treat the owner dashboard URL like a password.
