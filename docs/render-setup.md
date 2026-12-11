# Hosting Vibe Review yourself on Render (freelancer mode)

For a freelancer or small studio sharing prototypes with clients. You need a GitHub account (you have this repo), a Google account, and a domain you own (for example from GoDaddy). No Microsoft or Azure account is needed.

How it works for your clients: you make a **space for each client** and invite their people by email. They get an email, sign in with Google or with a one-time link sent to that email (no password, no account to create), and only ever see their own space. You see everything.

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

Vibe Review still decides who gets in: only the emails you list, plus people you invite to a client space or a project. Anyone else sees "You don't have access yet".

## 2. Create everything on Render (about 10 minutes)

1. Sign up at render.com with your GitHub account and allow it to see the `vibe-review` repository.
2. Click **New > Blueprint**, pick the repository, and Render reads `render.yaml`.
3. Fill in what it asks for:
   - `APP_URL`: `https://review.yourstudio.com`
   - `PREVIEW_URL`: `https://preview.yourstudio.com`
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: from step 1
   - `ADMIN_EMAILS`: your own Google email
   - `DESIGNER_EMAILS`: other designers who can upload (optional, comma separated)
   - `ALLOWED_EMAILS`: leave empty. You let clients in by inviting them to their space in the app.
   - `RESEND_API_KEY` and `EMAIL_FROM`: leave empty for now; step 4 fills them in.
4. Click **Apply**. Render shows the monthly price before it creates anything (two small web services and a small database). The first build takes about 5 minutes.

## 3. Point your domain at Render (about 10 minutes, then up to an hour to take effect)

1. In Render, open the **vibe-review** service > **Settings > Custom Domains > Add**, enter `review.yourstudio.com`. Render shows a CNAME target like `vibe-review.onrender.com`.
2. Do the same on the **vibe-review-preview** service with `preview.yourstudio.com`.
3. In GoDaddy: **My Products > your domain > DNS > Add New Record**:
   - Type **CNAME**, Name `review`, Value: the target Render showed for the app.
   - Type **CNAME**, Name `preview`, Value: the target Render showed for the preview service.
4. Back in Render, click **Verify** on each. Render adds the HTTPS certificate itself.

Then open `https://review.yourstudio.com` and sign in with Google.

## 4. Let the app send email (about 15 minutes, then up to an hour for DNS)

The app sends two kinds of email: invitations ("Ash shared Acme with you") and one-time sign-in links for clients who don't want to use Google. It sends them through **Resend**, an email service with a free plan that easily covers a small studio. Until you do this step, everything else works: clients just have to sign in with Google, and you send them the space link yourself.

1. Sign up at resend.com.
2. Open **Domains > Add domain** and enter your domain (for example `yourstudio.com`). Resend shows a short list of DNS records (a few TXT records and one MX record).
3. In GoDaddy, **My Products > your domain > DNS > Add New Record**, and add each record exactly as Resend shows it (type, name and value). These only allow Resend to send mail as your domain; they don't change your website or your existing inbox.
4. Back in Resend, click **Verify DNS records**. It can take up to an hour to turn green.
5. Open **API Keys > Create API key**, name it "Vibe Review", permission **Sending access**, and copy the key (it starts with `re_`).
6. In Render, open **Environment Groups > vibe-review-settings** and fill in:
   - `RESEND_API_KEY`: the key you just copied
   - `EMAIL_FROM`: the name and address emails come from, for example `Ash Studio <review@yourstudio.com>`. The part after `@` must be the domain you verified. Nobody needs to read that inbox.
7. Save. The app restarts in about a minute, and the sign-in page now offers "Email me a sign-in link".

## 5. Add your first client (2 minutes)

1. In the app, click **+ New client** and give it the client's name.
2. Create projects inside it (or move existing ones there with **Move to** on a project page).
3. On the client's page, click **Share**, type each contact's email and click **Invite**. They get an email with a link to their space.
4. To take someone's access away, open **Share** and click **Remove**.

Projects that aren't in a client space show under **Not shared yet**: only you and your designers can see them.

## Day to day

- **Let a client in**: invite them on their space's **Share** button. They can sign in with Google or an email link, and see only that space.
- **Another designer helping you**: add their email to `DESIGNER_EMAILS` in Render > Environment Groups > vibe-review-settings. Designers see every client, like you.
- **Who sees what**: you and your designers see everything. Clients see the spaces they're invited to, plus any single project you invited them to as a collaborator. Someone on `ALLOWED_EMAILS` can sign in but sees nothing until you invite them somewhere.
- **Push from your computer**: in the app, open **Push from your computer** for a token and the command.
- **Backups**: Render backs up the database, and the prototype files are stored in it, so nothing else needs backing up.
- **Updates**: every change merged to `main` redeploys automatically.

## For a company install instead

Companies on Microsoft 365 should use company mode on Azure with Entra ID sign-in: see [azure-setup.md](azure-setup.md). It's the same code: company mode is simply `WORKSPACE_MODE=company` (the default), where everyone in the company directory can review every shared project.
