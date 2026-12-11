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

## 3. Let GitHub deploy it

The `deploy-azure` workflow builds the image, pushes it to a private Azure Container Registry it creates, and deploys everything in `infra/azure`. It runs after CI passes on `main`, or from Actions > deploy-azure > Run workflow.

1. Create a resource group: `az group create -n vibe-review -l westus3`
2. Create a deploy identity for GitHub (an app registration with a federated credential, so no password is stored):
   - Entra > App registrations > New registration, name "vibe-review-deploy".
   - Certificates & secrets > Federated credentials > Add > GitHub Actions: your org and repo, entity type **Environment**, name `production`.
   - On the resource group, give it **Contributor** and **Role Based Access Control Administrator** (it assigns the registry pull role).
3. In GitHub > Settings > Secrets and variables > Actions, add:
   - Variables: `AZURE_CLIENT_ID` (the deploy identity), `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`, `ENTRA_CLIENT_ID` (the sign-in app from step 2), `DESIGNER_GROUP_IDS`, and optionally `ADMIN_GROUP_IDS`, `APP_URL`, `PREVIEW_URL`.
   - Secrets: `ENTRA_CLIENT_SECRET`, `POSTGRES_ADMIN_PASSWORD`, `SESSION_SECRET`, `PREVIEW_SIGNING_SECRET` (generate each with `openssl rand -hex 32`), and optionally `TEAMS_WEBHOOK_URL`, `LINEAR_API_KEY`, `MONDAY_API_TOKEN`.
4. Run the workflow. Its summary shows the app address and the redirect URI to add to the sign-in app registration.

Leave `APP_URL` and `PREVIEW_URL` empty to start on the free `azurecontainerapps.io` addresses, then set them once custom domains are bound and run the workflow again.

## 4. Deploy by hand (instead of step 3)

```bash
az deployment group create -g vibe-review -f infra/azure/registry.bicep
# build and push the image to the registry it printed, then:
cp infra/azure/params.example.json params.json   # fill in, keep out of git
az deployment group create -g vibe-review -f infra/azure/main.bicep -p @params.json
```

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
