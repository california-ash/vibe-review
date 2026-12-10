# Installing Vibe Review on Azure

This is the one-time setup IT does. After it, designers push prototypes themselves and nobody needs repo access.

## 1. Pick two hostnames

The app and the prototype previews must live on different hostnames, so uploaded code can never reach the app or its sign-in cookie.

- App: `review.contoso.com`
- Previews: `review-preview.contoso.com`

## 2. Register the app in Microsoft Entra ID

1. Entra admin center > App registrations > New registration. Name it "Vibe Review". Single tenant.
2. Redirect URI (Web): `https://review.contoso.com/auth/callback`.
3. Certificates & secrets > New client secret. Keep the value.
4. Token configuration > Add groups claim > Security groups (ID token).
5. Create a security group such as "Vibe Review Designers" and add the designers. Note its object id.
   Everyone else in your tenant can sign in as a reviewer: they can view, pin comments, request changes and approve.

## 3. Build the image

Tag a release (`git tag v0.1.0 && git push --tags`). GitHub Actions builds `ghcr.io/<owner>/vibe-review:v0.1.0`.
If the package is private, give the Container Apps a registry credential, or push the image to your own Azure Container Registry.

## 4. Deploy

```bash
az group create -n vibe-review -l westeurope
cp infra/azure/params.example.json params.json   # fill in, keep out of git
az deployment group create -g vibe-review -f infra/azure/main.bicep -p @params.json
```

Generate the two secrets with `openssl rand -base64 48`.

This creates two Container Apps (app and preview sandbox) from the same image, PostgreSQL Flexible Server, a private Blob container, and Log Analytics. Migrations run on start.

## 5. Custom domains

Bind `review.contoso.com` to the `-app` Container App and `review-preview.contoso.com` to the `-preview` one (Container App > Custom domains, managed certificate).

## 6. Integrations (optional)

- **Teams**: in the channel, add the Workflows template "Post to a channel when a webhook request is received" and pass its URL as `teamsWebhookUrl`. New versions and feedback are posted there.
- **Linear**: pass an API key as `linearApiKey`, then set a Linear team id on each project. Change requests become Linear issues, linked from the comment.
- **monday.com**: pass an API token as `mondayApiToken`, then set a board id on each project. Change requests become items.

## Hardening notes

- The template opens Postgres to Azure services. For a stricter setup, use VNet integration and a private endpoint.
- Move secrets to Key Vault references if your policy requires it.
