# Claude in Your Meat

Ask Claude "how's my meat doing?" and get a live answer from your MEATER thermometer.

You run your own private copy, connected to your own MEATER account. It can only read your probes, not change anything.

*Unofficial hobby project. Not made by, affiliated with or endorsed by MEATER, Apption Labs or Anthropic. Always check food safety yourself.*

## What you need

- A MEATER probe that has finished at least one cook while connected to MEATER Cloud
- Your MEATER Cloud email and password
- Free [GitHub](https://github.com/signup) and [Vercel](https://vercel.com/signup) accounts
- Claude. The free plan works, but allows only one custom connector.

## 1. Make your own copy

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fzkinzler2%2Fmeater-mcp&project-name=claude-in-your-meat&repository-name=claude-in-your-meat&env=MEATER_EMAIL,MEATER_PASSWORD,ACCESS_PASSPHRASE&envDescription=Your%20MEATER%20login%2C%20plus%20a%20new%20passphrase%20of%2016%2B%20characters%20that%20you%20make%20up)

Vercel copies the code to your GitHub account and asks for three values:

| Name | What to enter |
|---|---|
| `MEATER_EMAIL` | Your MEATER account email |
| `MEATER_PASSWORD` | Your MEATER password |
| `ACCESS_PASSPHRASE` | A new secret you make up, 16+ characters. Not your MEATER password. Save it, you'll need it in step 3. |

Only type these into Vercel. Never put them in the code, or send them to anyone, including whoever shared this with you.

## 2. Check it works

In Vercel, open your project and click the address under **Domains**. It should show `"ready": true` and a `connector_url`.
If a value is missing, it is listed there.

Use that short address, not the long one for a single deployment. Vercel puts a login in front of those.

## 3. Connect Claude

1. Open [Claude's connectors page](https://claude.ai/settings/connectors) and add a custom connector.
2. Paste your `connector_url` (it ends in `/mcp`). Leave any OAuth fields empty.
3. Connect, check that the page is on your own Vercel address, and enter your `ACCESS_PASSPHRASE`.
4. Start a cook, open a new chat and ask **how's my meat doing?**

## If something's wrong

- **No probes visible:** the probe must be out of its charger and connected to the MEATER app or Block, which must be connected to MEATER Cloud. It can take a few minutes to appear.
- **MEATER rejected the login:** fix `MEATER_EMAIL` or `MEATER_PASSWORD` in Vercel, then redeploy.
- **You changed a setting and nothing happened:** settings only apply after a redeploy.
- **Claude got disconnected:** changing the passphrase or MEATER password signs Claude out. Connect again.

## Cook history (optional, needs a paid Vercel plan)

MEATER only reports the current reading. With this set up, the server saves a reading every 2 minutes during a cook,
so you can ask Claude for the full temperature curve. Cooks from before you set it up can't be recovered.

It needs Vercel Pro, because free accounts can only run scheduled jobs once a day.
**On a free account, skip this section:** adding these settings makes the next deployment fail. Removing them fixes it.

1. In your Vercel project, open **Storage** and create an **Upstash Redis** database. The Free plan is enough. Leave eviction off,
   or old cooks may be deleted early. Connect it to **Production** only, with no custom prefix.
2. Add an environment variable called `CRON_SECRET`: a random secret of 16+ letters and numbers.
3. Redeploy. Your project's address should now show `"history_ready": true`.
4. Refresh or reconnect the connector in Claude, then ask **show me my cook history**.

Cooks are kept for 180 days. Cooks that are set up but not started are not saved.
To check it, look in the Vercel logs for `cron/log {"saved":1,...}`. To stop it, disable cron jobs in Vercel. Saved cooks stay readable.

## Privacy

- Your MEATER login stays in your own Vercel project and is only sent to MEATER.
- Anyone with your address **and** passphrase can see your probes and cook history, so treat the passphrase like a password.
- To lock everyone out, change `ACCESS_PASSPHRASE` and redeploy.

## For developers

One Vercel function in `api/index.js`, with no dependencies. `vercel.mjs` only schedules the logger when cook history is set up.
Run the tests with `node test/smoke.js`. They use a fake MEATER API and fake storage, so they need no account.
Your copy does not update itself when this repo changes.

[MIT licence](LICENSE)
