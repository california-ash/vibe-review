# Contributing to Vibe Review

Thanks for helping out. Bug reports, ideas and pull requests are all welcome.

## Before you start

- **Open an issue first** for anything bigger than a small fix, so we can agree on the approach.
- **Don't include anything private.** No real company names, customer data, screenshots of internal prototypes, tenant ids or keys in issues, code, tests or fixtures. Use `example.com`, `contoso.com` or `acme.test`.
- **Security issues:** please don't open a public issue. Email the maintainer (see [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md) for contact details) and allow time for a fix before you disclose.

## Licensing of contributions

Vibe Review is available under the AGPL-3.0 and also under a [commercial license](COMMERCIAL-LICENSE.md). Selling a commercial license is how the project can pay for itself, and it's only possible if the maintainer can license every part of the code both ways.

So every contribution needs two things:

1. **The CLA.** Read [CLA.md](CLA.md) and add this line to your first pull request:

   > I have read the CLA in CLA.md and I agree to its terms for this and all my future contributions to Vibe Review.

   You keep the copyright in your work. The CLA gives the maintainer the right to include it in both the open-source and commercial versions. Everything that's merged stays available under the AGPL.

2. **A sign-off on each commit** ([Developer Certificate of Origin](https://developercertificate.org/)). It confirms you wrote the change or have the right to submit it:

   ```bash
   git commit -s -m "Fix pin position on phone frame"
   ```

   This adds `Signed-off-by: Your Name <you@example.com>` to the commit.

Pull requests without both can't be merged.

## Development

You need Node 20+ and Postgres, or Docker.

```bash
docker compose up --build        # app on http://localhost:8080 with dev sign-in
```

Or:

```bash
npm install
cp .env.example .env             # set DEV_AUTH=true, DATABASE_URL, APP_URL, PREVIEW_URL
npm run dev
```

Before you open a pull request:

```bash
npm run typecheck
TEST_DATABASE_URL=postgres://... npm test
```

### Code map

- `src/api.ts` REST API
- `src/preview.ts`, `src/runtime.ts` sandboxed previews and the pin runtime
- `src/bundle.ts` upload handling
- `src/auth.ts` Entra sign-in, roles and CLI tokens
- `src/notify.ts` Teams, Linear and monday.com
- `web/` front end (plain HTML, CSS and JS, no build step)
- `cli/vibe.mjs` the `vibe push` CLI
- `infra/azure/` Bicep template

### Style

- Keep the front end build-free and the look calm: warm greys, one blue for actions, coral for pins, light and dark.
- Keep uploaded prototype code on the preview origin. Never serve it from the app origin.
- Add a test for API changes in `test/`.
