# Claude in Your Meat

An MCP server that lets Claude read your MEATER probes. Read-only, no dependencies.

## Deploy

Import this repo in Vercel. Before deploying, add three environment variables:

- MEATER_EMAIL: your MEATER account email
- MEATER_PASSWORD: your MEATER password
- ACCESS_PASSPHRASE: a new secret you make up, 16+ characters. Do not reuse your MEATER password.

Never commit these values. Pushes to main deploy automatically.

## Cook history (optional)

MEATER only reports the current reading, so the server saves readings itself while a probe is cooking.
Cooks from before this was turned on can't be recovered. Live readings work without any of this.

- Storage: an Upstash Redis database from the Vercel Marketplace, connected to Production with no custom prefix.
  It sets KV_REST_API_URL and KV_REST_API_TOKEN. Leave eviction off, or old cooks may be deleted early.
- CRON_SECRET: a random secret of 16+ letters and numbers.

Redeploy after adding them. Vercel then calls `/cron/log` every 2 minutes, on production only. This needs a Pro plan.
Cooks are kept for 180 days. Cooks that are set up but not started are not logged.

## Check

Open the project's production domain, shown in the Vercel dashboard under Domains.
It should show `"ready": true` and a `connector_url`. If a value is missing, it is listed there.
`"history_ready": true` means the cook history settings are present. It does not test the storage connection.
Do not use the long one-off deployment URL. Vercel normally puts a login in front of those.

## Connect Claude

Remove the old MEATER connector, then add a custom connector with the `connector_url` (ends in /mcp).
Leave any OAuth client fields empty. Enter your ACCESS_PASSPHRASE on the page that opens.

## Notes

- After changing an environment variable, redeploy in Vercel.
- Changing the passphrase or MEATER password disconnects Claude until you reconnect.
- Probes appear only while active and connected through the MEATER app or Block to MEATER Cloud.
- Run the tests with `node test/smoke.js`. They use a fake MEATER API and fake storage.
- Logger results are in the Vercel logs for `/cron/log`, for example `cron/log {"saved":1,"unchanged":0,"skipped":0}`.
- To stop logging, disable cron jobs for the project in Vercel. Saved cooks stay readable.
