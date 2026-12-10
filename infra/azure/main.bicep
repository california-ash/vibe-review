// Vibe Review on Azure: two Container Apps (app + preview sandbox), PostgreSQL Flexible Server, private Blob storage.
// Deploy: az deployment group create -g <rg> -f infra/azure/main.bicep -p @infra/azure/params.example.json
targetScope = 'resourceGroup'

@description('Short name used as a prefix for resources, e.g. vibereview')
param name string = 'vibereview'
param location string = resourceGroup().location
@description('Container image, e.g. ghcr.io/your-org/vibe-review:0.1.0 or <acr>.azurecr.io/vibe-review:0.1.0')
param image string
@description('Public URL of the app, e.g. https://review.contoso.com (bind this custom domain after deploy)')
param appUrl string
@description('Public URL of the preview sandbox, a different hostname, e.g. https://review-preview.contoso.com')
param previewUrl string
param entraTenantId string
param entraClientId string
@secure()
param entraClientSecret string
@description('Comma-separated Entra group object ids whose members can upload')
param designerGroupIds string
param adminGroupIds string = ''
param postgresAdminUser string = 'vibeadmin'
@secure()
param postgresAdminPassword string
@secure()
param sessionSecret string
@secure()
param previewSigningSecret string
@secure()
param teamsWebhookUrl string = ''
@secure()
param linearApiKey string = ''
@secure()
param mondayApiToken string = ''

var suffix = uniqueString(resourceGroup().id)

resource logs 'Microsoft.OperationalInsights/workspaces@2022-10-01' = {
  name: '${name}-logs'
  location: location
  properties: { sku: { name: 'PerGB2018' }, retentionInDays: 30 }
}

resource storage 'Microsoft.Storage/storageAccounts@2023-01-01' = {
  name: take('${name}${suffix}', 24)
  location: location
  sku: { name: 'Standard_ZRS' }
  kind: 'StorageV2'
  properties: { allowBlobPublicAccess: false, minimumTlsVersion: 'TLS1_2', supportsHttpsTrafficOnly: true }
}
resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-01-01' = { parent: storage, name: 'default' }
resource container 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-01-01' = {
  parent: blobService
  name: 'prototypes'
  properties: { publicAccess: 'None' }
}

resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2023-06-01-preview' = {
  name: '${name}-pg-${suffix}'
  location: location
  sku: { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    version: '16'
    administratorLogin: postgresAdminUser
    administratorLoginPassword: postgresAdminPassword
    storage: { storageSizeGB: 32 }
    backup: { backupRetentionDays: 14, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
  }
}
resource pgDb 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2023-06-01-preview' = { parent: pg, name: 'vibe_review' }
// Lets Azure services (the Container Apps) reach the server. For stricter setups use VNet integration instead.
resource pgFw 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2023-06-01-preview' = {
  parent: pg
  name: 'AllowAzureServices'
  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
}

resource env 'Microsoft.App/managedEnvironments@2023-05-01' = {
  name: '${name}-env'
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
  }
}

var dbUrl = 'postgres://${postgresAdminUser}:${uriComponent(postgresAdminPassword)}@${pg.properties.fullyQualifiedDomainName}:5432/vibe_review?sslmode=require'
var storageConn = 'DefaultEndpointsProtocol=https;AccountName=${storage.name};AccountKey=${storage.listKeys().keys[0].value};EndpointSuffix=${environment().suffixes.storage}'
var secrets = [
  { name: 'db-url', value: dbUrl }
  { name: 'storage-conn', value: storageConn }
  { name: 'session-secret', value: sessionSecret }
  { name: 'preview-secret', value: previewSigningSecret }
  { name: 'entra-secret', value: entraClientSecret }
  { name: 'teams-webhook', value: empty(teamsWebhookUrl) ? 'none' : teamsWebhookUrl }
  { name: 'linear-key', value: empty(linearApiKey) ? 'none' : linearApiKey }
  { name: 'monday-token', value: empty(mondayApiToken) ? 'none' : mondayApiToken }
]
var commonEnv = concat([
  { name: 'APP_URL', value: appUrl }
  { name: 'PREVIEW_URL', value: previewUrl }
  { name: 'DATABASE_URL', secretRef: 'db-url' }
  { name: 'STORAGE_DRIVER', value: 'azure' }
  { name: 'AZURE_STORAGE_CONNECTION_STRING', secretRef: 'storage-conn' }
  { name: 'SESSION_SECRET', secretRef: 'session-secret' }
  { name: 'PREVIEW_SIGNING_SECRET', secretRef: 'preview-secret' }
  { name: 'ENTRA_TENANT_ID', value: entraTenantId }
  { name: 'ENTRA_CLIENT_ID', value: entraClientId }
  { name: 'ENTRA_CLIENT_SECRET', secretRef: 'entra-secret' }
  { name: 'DESIGNER_GROUP_IDS', value: designerGroupIds }
  { name: 'ADMIN_GROUP_IDS', value: adminGroupIds }
  { name: 'PORT', value: '8080' }
], empty(teamsWebhookUrl) ? [] : [{ name: 'TEAMS_WEBHOOK_URL', secretRef: 'teams-webhook' }],
   empty(linearApiKey) ? [] : [{ name: 'LINEAR_API_KEY', secretRef: 'linear-key' }],
   empty(mondayApiToken) ? [] : [{ name: 'MONDAY_API_TOKEN', secretRef: 'monday-token' }])

resource app 'Microsoft.App/containerApps@2023-05-01' = {
  name: '${name}-app'
  location: location
  properties: {
    managedEnvironmentId: env.id
    configuration: { secrets: secrets, ingress: { external: true, targetPort: 8080, transport: 'auto', allowInsecure: false } }
    template: {
      containers: [
        {
          name: 'app'
          image: image
          env: concat(commonEnv, [{ name: 'SERVE', value: 'app' }])
          resources: { cpu: json('0.5'), memory: '1Gi' }
          probes: [{ type: 'Liveness', httpGet: { path: '/healthz', port: 8080 } }]
        }
      ]
      scale: { minReplicas: 1, maxReplicas: 3 }
    }
  }
}

resource preview 'Microsoft.App/containerApps@2023-05-01' = {
  name: '${name}-preview'
  location: location
  properties: {
    managedEnvironmentId: env.id
    configuration: { secrets: secrets, ingress: { external: true, targetPort: 8080, transport: 'auto', allowInsecure: false } }
    template: {
      containers: [
        {
          name: 'preview'
          image: image
          env: concat(commonEnv, [{ name: 'SERVE', value: 'preview' }])
          resources: { cpu: json('0.5'), memory: '1Gi' }
        }
      ]
      scale: { minReplicas: 1, maxReplicas: 3 }
    }
  }
}

output appDefaultHost string = app.properties.configuration.ingress.fqdn
output previewDefaultHost string = preview.properties.configuration.ingress.fqdn
