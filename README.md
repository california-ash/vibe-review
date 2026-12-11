# Vibe Review

A self-hosted place where designers push vibe-coded prototypes (from Claude, Kiro, Figma Make or anything that outputs HTML), keep every version with notes on what changed and why, and share a company-only link with business leads for review.

IT installs it once. After that, designers push without asking anyone for repo access, and prototypes never leave your cloud.

## Demo

[![Vibe Review walkthrough: home, spaces, versions, pinned feedback and sharing](docs/media/demo-poster.png)](docs/media/demo.mp4)

A 3.5-minute walkthrough of the reference prototype: the home screen and spaces, a project's version history, comparing versions, pinned feedback and change requests, and sharing. [Watch the video](docs/media/demo.mp4).

## What it does

- **Push from anywhere.** Upload in the browser (files or a whole folder) or run `vibe push ./dist --project checkout --what "..."` from Kiro, Claude Code or a terminal.
- **Clickable, multi-screen prototypes.** Every HTML page becomes a screen, and links between them work. Build output folders (`dist`, `build`) are detected.
- **Versions with intent.** Each version records what changed, why, who, when, the tool it was made with, a Figma link and a ticket link.
- **Design-system steering.** Steering files in `.kiro/steering` (or `.cursor/rules`) are recorded with each version, so reviewers and developers can see which rules it was built against.
- **Pinned comments.** Reviewers drop numbered pins on any spot of a screen, reply, resolve, request changes or approve. "All screens" gives a thumbnail overview with open pins.
- **Company-only access.** Microsoft Entra ID sign-in. A designer group can create projects; each project's owner and invited collaborators can upload to it; everyone else in the tenant can review. Drafts are hidden from reviewers.
- **Invite collaborators.** A project's owner invites other designers by work email. Collaborators can upload versions, change status and invite others; people invited before their first sign-in join automatically when they sign in. Inviting someone from outside the designer group gives them upload rights on that project only, with no IT ticket.
- **Spaces and a home screen.** Organise projects by team, product area or client. Home shows every space and the recently updated projects with live thumbnails.
- **Calm look, light and dark.** A quiet workspace style with a System, Light and Dark switch.
- **Installs as a Mac app.** The app is installable (Safari: File > Add to Dock; Chrome or Edge: Install), so it opens in its own window with its own icon.
- **Integrations.** Teams channel notifications, and change requests that become Linear issues or monday.com items.

## Security model

- Prototypes are served from a separate origin with signed, expiring URLs and a CSP `sandbox` header, so uploaded code runs with an opaque origin and can't read the app's cookies or call its API.
- The app sends a strict CSP, uses `SameSite=Lax` HTTP-only cookies, and requires an app header on cookie-authenticated writes.
- CLI tokens are stored hashed and can be revoked by their owner.

## Run it locally

```bash
docker compose up --build
# open http://localhost:8080 and use the dev sign-in
```

Or without Docker (Node 20+ and Postgres):

```bash
npm install
cp .env.example .env   # set DEV_AUTH=true, DATABASE_URL, APP_URL=http://localhost:8080, PREVIEW_URL=http://127.0.0.1:8081
npm run dev
```

## Push from your computer

In the app, open **Push from your computer** to create a token, then:

```bash
curl -o vibe.mjs https://review.contoso.com/cli/vibe.mjs
node vibe.mjs login https://review.contoso.com --token vr_...
node vibe.mjs push ./my-prototype --project checkout-redesign --what "Moved express pay up" --why "Leads asked" --source Kiro
```

## Deploy

Two ways to run it, same code:

- **Freelancer mode, on Render**: Google sign-in with an allow list, files stored in Postgres, your own domain. One blueprint, no cloud account to manage. See [docs/render-setup.md](docs/render-setup.md).
- **Company mode, on Azure**: Microsoft Entra ID sign-in with group roles, Blob storage, deployed by a GitHub Actions workflow. See [docs/azure-setup.md](docs/azure-setup.md).

The image is plain Docker, so other clouds work too: run it twice with `SERVE=app` and `SERVE=preview` behind two hostnames.

## Develop

```bash
npm test          # needs Postgres; set TEST_DATABASE_URL
npm run typecheck
```

Code map: `src/api.ts` (REST API), `src/preview.ts` + `src/runtime.ts` (sandboxed previews and the pin runtime), `src/bundle.ts` (upload handling), `src/auth.ts` (Entra sign-in, roles, tokens), `src/notify.ts` (Teams, Linear, monday), `web/` (front end, no build step), `cli/vibe.mjs` (push CLI).
