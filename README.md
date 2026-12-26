# Vibe Review

**A self-hosted review space for vibe-coded prototypes.** Designers push HTML prototypes from Claude, Kiro, Figma Make or any tool that outputs HTML. Every version keeps a note on what changed and why, and business leads review it through a company-only link with pinned comments.

IT installs it once. After that, designers push without asking anyone for repo access, and prototypes never leave your cloud.

[Demo](#demo) · [Why it exists](#the-problem) · [Features](#features) · [Self-host it](#self-host-it) · [License](#license)

## Demo

[![Vibe Review walkthrough: home, spaces, versions, pinned feedback and sharing](docs/media/demo-poster.png)](docs/media/demo.mp4)

A 3.5-minute walkthrough: the home screen and spaces, a project's version history, comparing versions, pinned feedback and change requests, and sharing. [Watch the video](docs/media/demo.mp4).

## The problem

Product designers now build clickable prototypes with AI tools. The result is usually a folder of HTML and CSS on their laptop. Then the friction starts:

- **Sharing is awkward.** Public hosting is off limits for unreleased work, and getting a repo or a deploy pipeline means a ticket to dev or IT.
- **Feedback is scattered.** Leads reply in chat, email and meetings, about "the second screen" or "the button at the top".
- **History gets lost.** `checkout-v3-final-2.html` doesn't say what changed, when, or why.

Design tools solved this for static mocks years ago with clickable previews, pinned comments and versions. Vibe Review brings that review workflow to prototypes that are real code, and runs it inside your own company.

More on the thinking behind it in the [case study](docs/case-study.md).

## Features

- **Push from anywhere.** Upload in the browser (files or a whole folder) or run `vibe push ./dist --project checkout --what "..."` from Kiro, Claude Code or a terminal.
- **Clickable, multi-screen prototypes.** Every HTML page becomes a screen, and links between them work. Build output folders (`dist`, `build`) are detected.
- **Versions with intent.** Each version records what changed, why, who, when, the tool it was made with, a Figma link and a ticket link.
- **Design-system steering.** Steering files in `.kiro/steering` (or `.cursor/rules`) are recorded with each version, so reviewers and developers can see which rules it was built against.
- **Pinned comments.** Reviewers drop numbered pins on any spot of a screen, reply, resolve, request changes or approve. "All screens" gives a thumbnail overview with open pins.
- **Company-only access.** Microsoft Entra ID sign-in. A designer group can create projects; each project's owner and invited collaborators can upload to it; everyone else in the tenant can review. Drafts are hidden from reviewers.
- **Invite collaborators.** A project's owner invites other designers by work email. Collaborators can upload versions, change status and invite others; people invited before their first sign-in join automatically when they sign in. Inviting someone from outside the designer group gives them upload rights on that project only, with no IT ticket.
- **Two modes, one codebase.** Company mode: everyone in the company directory reviews every shared project. Freelancer mode (`WORKSPACE_MODE=freelancer`): each client gets a private space; you invite client contacts by email, and they only ever see their own space.
- **Sign in without an account.** With `EMAIL_SIGNIN=true`, invited people can sign in with a one-time link sent to their email, alongside Google or Microsoft sign-in.
- **Spaces and a home screen.** Organise projects by team, product area or client. Home shows every space and the recently updated projects with live thumbnails.
- **Archive and delete.** Archive a project or a whole space to hide it from everyone's lists; its links stay readable and it can be restored at any time. Deleting is permanent and limited to the owner or an admin. When you delete a space, you choose whether its projects are kept or deleted too.
- **Calm look, light and dark.** A quiet workspace style with a System, Light and Dark switch.
- **Installs as a Mac app.** The app is installable (Safari: File > Add to Dock; Chrome or Edge: Install), so it opens in its own window with its own icon.
- **Integrations.** Teams channel notifications, and change requests that become Linear issues or monday.com items.

## Security model

- Prototypes are served from a separate origin with signed, expiring URLs and a CSP `sandbox` header, so uploaded code runs with an opaque origin and can't read the app's cookies or call its API.
- The app sends a strict CSP, uses `SameSite=Lax` HTTP-only cookies, and requires an app header on cookie-authenticated writes.
- CLI tokens are stored hashed and can be revoked by their owner.
- Email sign-in links are single-use, expire after 15 minutes, are stored hashed, and only go to invited or listed addresses (the form gives the same answer either way). Opening a link shows a Continue button, so mail scanners that open links can't use them up.
- In freelancer mode, a client asking for another client's project, version or comment gets "not found".

## Self-host it

Vibe Review is a Node 20 / TypeScript app with Postgres and either local disk or Azure Blob storage. It ships as one Docker image that runs twice: once as the app and once as the sandboxed preview origin.

### Try it locally

```bash
git clone https://github.com/california-ash/vibe-review.git
cd vibe-review
docker compose up --build
# open http://localhost:8080 and use the dev sign-in
```

Or without Docker (Node 20+ and Postgres):

```bash
npm install
cp .env.example .env   # set DEV_AUTH=true, DATABASE_URL, APP_URL=http://localhost:8080, PREVIEW_URL=http://127.0.0.1:8081
npm run dev
```

### Host it yourself as a freelancer or studio

Run it on Render with your own domain, a private space per client, and sign-in by Google or by an emailed link. No Microsoft or Azure account needed. Follow [docs/render-setup.md](docs/render-setup.md).

### Deploy for your company

1. Pick two hostnames, one for the app and one for previews (for example `review.contoso.com` and `review-preview.contoso.com`). They must differ.
2. Register an app in Microsoft Entra ID and create a "designers" security group.
3. Deploy with the Bicep template in `infra/azure/` (the `deploy-azure` GitHub Actions workflow does it on every merge), or run the image on any container host with `SERVE=app` and `SERVE=preview` behind the two hostnames.
4. Optionally add a Teams webhook, a Linear API key or a monday.com token.

The step-by-step guide is in [docs/azure-setup.md](docs/azure-setup.md), and every setting is listed in [.env.example](.env.example).

### Push from your computer

In the app, open **Push from your computer** to create a token, then:

```bash
curl -o vibe.mjs https://review.contoso.com/cli/vibe.mjs
node vibe.mjs login https://review.contoso.com --token vr_...
node vibe.mjs push ./my-prototype --project checkout-redesign --what "Moved express pay up" --why "Leads asked" --source Kiro
```

## Develop

```bash
npm test          # needs Postgres; set TEST_DATABASE_URL
npm run typecheck
```

Code map: `src/api.ts` (REST API), `src/preview.ts` + `src/runtime.ts` (sandboxed previews and the pin runtime), `src/bundle.ts` (upload handling), `src/auth.ts` (Entra or Google sign-in, roles, tokens), `src/notify.ts` (Teams, Linear, monday), `web/` (front end, no build step), `cli/vibe.mjs` (push CLI).

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first: contributors sign a short [CLA](CLA.md) so the project can stay dual licensed.

## License

Vibe Review is free and open source under the [GNU AGPL-3.0](LICENSE). You can self-host it, fork it and change it for your company at no cost. If you offer a modified version to others over a network, the AGPL requires you to share your source.

A [commercial license](COMMERCIAL-LICENSE.md) is available if you want to build it into a proprietary product or hosted service, or want support.

Copyright (C) 2026 Ashley Cunningham.
