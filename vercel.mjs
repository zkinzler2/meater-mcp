// Built at deploy time. The 2-minute logger is only scheduled once cook history is set up,
// because Vercel's free plan refuses to deploy a schedule that runs more than once a day.
const e = process.env;
const storage = (e.KV_REST_API_URL && e.KV_REST_API_TOKEN) || (e.UPSTASH_REDIS_REST_URL && e.UPSTASH_REDIS_REST_TOKEN);
const history = Boolean(e.CRON_SECRET && storage);

export const config = {
  rewrites: [{ source: "/(.*)", destination: "/api/index" }],
  ...(history && { crons: [{ path: "/cron/log", schedule: "*/2 * * * *" }] }),
};
