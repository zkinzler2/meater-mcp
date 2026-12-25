# Claude in Your Meat

An MCP server that lets Claude read your MEATER probes. Read-only, no dependencies.

## Deploy

Import this repo in Vercel. Before deploying, add three environment variables:

- MEATER_EMAIL: your MEATER account email
- MEATER_PASSWORD: your MEATER password
- ACCESS_PASSPHRASE: a new secret you make up, 16+ characters. Do not reuse your MEATER password.

Never commit these values. Pushes to main deploy automatically.

## Check

Open the project's production domain, shown in the Vercel dashboard under Domains.
It should show `"ready": true` and a `connector_url`. If a value is missing, it is listed there.
Do not use the long one-off deployment URL. Vercel normally puts a login in front of those.

## Connect Claude

Remove the old MEATER connector, then add a custom connector with the `connector_url` (ends in /mcp).
Leave any OAuth client fields empty. Enter your ACCESS_PASSPHRASE on the page that opens.

## Notes

- After changing an environment variable, redeploy in Vercel.
- Changing the passphrase or MEATER password disconnects Claude until you reconnect.
- Probes appear only while active and connected through the MEATER app or Block to MEATER Cloud.
- Run the tests with `node test/smoke.js`. They use a fake MEATER API.
