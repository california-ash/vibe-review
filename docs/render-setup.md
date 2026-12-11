# Hosting Vibe Review yourself on Render (freelancer mode)

For a freelancer or small studio sharing prototypes with clients. You need a GitHub account (you have this repo), a Google account, and a domain you own (for example from GoDaddy). No Microsoft or Azure account is needed.

Render runs the app and its database. Your domain gives it two addresses:

- **review.yourstudio.com**: the app you and your clients sign in to.
- **preview.yourstudio.com**: where prototypes are shown. It must be a separate address so an uploaded prototype can never touch the app or anyone's sign-in.

Shared website hosting (like GoDaddy's grid or cPanel plans) can't run this app, because it needs a program that stays running and a database. You only use GoDaddy for the domain.

## 1. Make a Google sign-in key (about 10 minutes)

1. Go to console.cloud.google.com and sign in. Create a project called "Vibe Review".
2. Open **Google Auth Platform** (in older menus: APIs & Services > OAuth consent screen) and click **Get started**.
   App name "Vibe Review", your email as support and contact email, audience **External**.
3. Under **Audience**, click **Publish app** so anyone you allow can sign in (otherwise only listed test users can). The app only asks for name and email, so Google doesn't need to review it.
4. Under **Clients**, click **Create client**: type **Web application**, name "Vibe Review".
   Add the authorised redirect URI `https://review.yourstudio.com/auth/callback` (your app address plus `/auth/callback`).
5. Copy the **Client ID** and **Client secret**.

Vibe Review still decides who gets in: only the emails you list, plus people invited to a project. Anyone else sees "You don't have access yet".

## 2. Create everything on Render (about 10 minutes)

1. Sign up at render.com with your GitHub account and allow it to see the `vibe-review` repository.
2. Click **New > Blueprint**, pick the repository, and Render reads `render.yaml`.
3. Fill in what it asks for:
   - `APP_URL`: `https://review.yourstudio.com`
   - `PREVIEW_URL`: `https://preview.yourstudio.com`
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: from step 1
   - `ADMIN_EMAILS`: your own Google email
   - `DESIGNER_EMAILS`: other designers who can upload (optional, comma separated)
   - `ALLOWED_EMAILS`: reviewers who can sign in (optional, comma separated; you can add more later)
4. Click **Apply**. Render shows the monthly price before it creates anything (two small web services and a small database). The first build takes about 5 minutes.

## 3. Point your domain at Render (about 10 minutes, then up to an hour to take effect)

1. In Render, open the **vibe-review** service > **Settings > Custom Domains > Add**, enter `review.yourstudio.com`. Render shows a CNAME target like `vibe-review.onrender.com`.
2. Do the same on the **vibe-review-preview** service with `preview.yourstudio.com`.
3. In GoDaddy: **My Products > your domain > DNS > Add New Record**:
   - Type **CNAME**, Name `review`, Value: the target Render showed for the app.
   - Type **CNAME**, Name `preview`, Value: the target Render showed for the preview service.
4. Back in Render, click **Verify** on each. Render adds the HTTPS certificate itself.

Then open `https://review.yourstudio.com` and sign in with Google.

## Day to day

- **Let a new reviewer in**: add their email to `ALLOWED_EMAILS` in Render > Environment Groups > vibe-review-settings and save (the app restarts in about a minute). People you invite to a project by email can always sign in.
- **Push from your computer**: in the app, open **Push from your computer** for a token and the command.
- **Backups**: Render backs up the database, and the prototype files are stored in it, so nothing else needs backing up.
- **Updates**: every change merged to `main` redeploys automatically.

## For a company install instead

Companies on Microsoft 365 should use company mode on Azure with Entra ID sign-in: see [azure-setup.md](azure-setup.md).
