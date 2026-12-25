// MEATER -> MCP bridge. No dependencies. Read-only.
// Env: MEATER_EMAIL, MEATER_PASSWORD, ACCESS_PASSPHRASE (16+ characters)
// Optional, for cook history: CRON_SECRET (16+ characters), KV_REST_API_URL, KV_REST_API_TOKEN
const crypto = require("node:crypto");

const API = process.env.MEATER_API_BASE || "https://public-api.cloud.meater.com/v1";
const REDIRECTS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
];
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const ACCESS_TTL = 12 * 3600, REFRESH_TTL = 180 * 86400;
const now = () => Math.floor(Date.now() / 1000);
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

const missing = () => {
  const m = ["MEATER_EMAIL", "MEATER_PASSWORD", "ACCESS_PASSPHRASE"].filter((k) => !process.env[k]);
  if (process.env.ACCESS_PASSPHRASE && process.env.ACCESS_PASSPHRASE.length < 16)
    m.push("ACCESS_PASSPHRASE (must be 16+ characters)");
  return m;
};

// Changing either the passphrase or MEATER password signs every client out.
let key;
const signingKey = () =>
  (key ||= crypto.scryptSync(process.env.ACCESS_PASSPHRASE, "meater-mcp:" + process.env.MEATER_PASSWORD, 32));
const mac = (s) => crypto.createHmac("sha256", signingKey()).update(s).digest("base64url");
const sign = (o) => {
  const p = Buffer.from(JSON.stringify(o)).toString("base64url");
  return p + "." + mac(p);
};
function verify(token, typ) {
  const [p, s, extra] = String(token || "").split(".");
  if (!p || !s || extra !== undefined || !same(s, mac(p))) return null;
  const o = JSON.parse(Buffer.from(p, "base64url"));
  return o.typ === typ && o.exp > now() ? o : null;
}

// ---- MEATER ----
let jwt, cache;
async function meater(path, opts = {}) {
  const r = await fetch(API + path, { ...opts, signal: AbortSignal.timeout(10000) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function login() {
  const r = await meater("/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: process.env.MEATER_EMAIL, password: process.env.MEATER_PASSWORD }),
  });
  if (r.status === 401 || r.status === 400)
    throw new Error("MEATER rejected the login. Check MEATER_EMAIL and MEATER_PASSWORD in Vercel, then redeploy.");
  if (r.status !== 200 || !r.body.data?.token) throw new Error(`MEATER login failed (HTTP ${r.status}).`);
  jwt = r.body.data.token;
}
async function devices() {
  if (cache && Date.now() - cache.at < 30000) return cache.list; // MEATER suggests 2 requests/minute
  if (!jwt) await login();
  const get = () => meater("/devices", { headers: { Authorization: "Bearer " + jwt } });
  let r = await get();
  if (r.status === 401) { await login(); r = await get(); }
  if (r.status === 429) throw new Error("MEATER is rate limiting requests. Wait a minute and try again.");
  if (r.status !== 200) throw new Error(`MEATER returned HTTP ${r.status}.`);
  cache = { at: Date.now(), list: r.body.data?.devices || [] };
  return cache.list;
}
const temp = (c) => (typeof c === "number" ? { f: Math.round(c * 9 / 5 + 32), c: Math.round(c * 10) / 10 } : null);
const mins = (s) => (typeof s === "number" && s >= 0 ? Math.round(s / 60) : null);
const shape = (d) => ({
  probe_id: d.id,
  internal: temp(d.temperature?.internal),
  ambient: temp(d.temperature?.ambient),
  updated_at: d.updated_at ? new Date(d.updated_at * 1000).toISOString() : null,
  seconds_since_update: d.updated_at ? Math.max(0, now() - d.updated_at) : null,
  cook: d.cook ? {
    name: d.cook.name,
    state: d.cook.state,
    target: temp(d.cook.temperature?.target),
    peak: temp(d.cook.temperature?.peak),
    elapsed_minutes: mins(d.cook.time?.elapsed),
    remaining_minutes: mins(d.cook.time?.remaining),
  } : null,
});

// ---- Cook history ----
// Redis keys, all kept for 180 days after the last reading:
//   meater:cooks               sorted set: cook id -> time of last reading
//   meater:cook:<id>:meta      hash: name, start
//   meater:cook:<id>:stats     sorted set: "peak|<probe>" and "last|<probe>"
//   meater:cook:<id>:readings  hash: "<probe>|<updated_at>" -> [internal, ambient, target, state], in Celsius
// Every write gives the same result if repeated or run twice at once, so overlapping runs are safe.
const KEEP = 180 * 86400, GAP = 360, MAX_POINTS = 150, LIST_MAX = 20;
const IDLE = ["Not Started", "Configured"];
class HistoryError extends Error {}

function store() {
  const e = process.env;
  const [url, token] = e.KV_REST_API_URL && e.KV_REST_API_TOKEN
    ? [e.KV_REST_API_URL, e.KV_REST_API_TOKEN]
    : [e.UPSTASH_REDIS_REST_URL, e.UPSTASH_REDIS_REST_TOKEN];
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}
const cronReady = () => (process.env.CRON_SECRET || "").length >= 16;
const historyMissing = () => [
  ...(cronReady() ? [] : ["CRON_SECRET (16+ characters)"]),
  ...(store() ? [] : ["KV_REST_API_URL and KV_REST_API_TOKEN"]),
];

async function redis(commands, endpoint = "/pipeline") {
  const s = store();
  if (!s) throw new HistoryError("Cook history storage is not set up yet.");
  let r, body;
  try {
    r = await fetch(s.url + endpoint, {
      method: "POST",
      headers: { Authorization: "Bearer " + s.token, "Content-Type": "application/json" },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(5000),
    });
    body = await r.json();
  } catch (e) {
    console.error("history storage:", r ? `HTTP ${r.status}, unreadable reply` : e.cause?.code || e.name);
    throw new HistoryError(e.name === "TimeoutError"
      ? "Cook history storage did not respond in time." : "Cook history storage could not be reached.");
  }
  const failed = Array.isArray(body) ? body.find((x) => x?.error)?.error : body?.error;
  if (!r.ok || failed || !Array.isArray(body) || body.length !== commands.length) {
    console.error("history storage:", `HTTP ${r.status}`, String(failed || "unexpected reply").slice(0, 200));
    throw new HistoryError(`Cook history storage returned an error (HTTP ${r.status}).`);
  }
  return body.map((x) => x.result);
}

async function logReadings() {
  const commands = [], writes = [];
  let skipped = 0;
  for (const d of await devices()) {
    const c = d.cook, t = d.updated_at, internal = d.temperature?.internal;
    if (!d.id || !c?.id || IDLE.includes(c.state) || !Number.isInteger(t) || !Number.isFinite(internal)) { skipped++; continue; }
    const key = `meater:cook:${c.id}`, reported = c.temperature?.peak, elapsed = c.time?.elapsed;
    const peak = Number.isFinite(reported) ? Math.max(reported, internal) : internal;
    writes.push(commands.length);
    commands.push(
      ["HSETNX", key + ":readings", `${d.id}|${t}`,
        JSON.stringify([internal, d.temperature.ambient ?? null, c.temperature?.target ?? null, c.state ?? null])],
      ["HSET", key + ":meta", "name", c.name || "Cook"],
      ["ZADD", key + ":stats", "GT", peak, `peak|${d.id}`, t, `last|${d.id}`],
      ["ZADD", "meater:cooks", "GT", t, c.id],
    );
    if (Number.isFinite(elapsed) && elapsed >= 0) commands.push(["HSETNX", key + ":meta", "start", Math.round(t - elapsed)]);
    for (const part of [":readings", ":meta", ":stats"]) commands.push(["EXPIRE", key + part, KEEP]);
  }
  if (!writes.length) return { saved: 0, unchanged: 0, skipped };
  commands.push(["ZREMRANGEBYSCORE", "meater:cooks", "-inf", now() - KEEP]);
  const results = await redis(commands, "/multi-exec");
  const saved = writes.filter((i) => Number(results[i]) === 1).length;
  return { saved, unchanged: writes.length - saved, skipped };
}

const pairs = (flat) => {
  const o = new Map();
  for (let i = 0; i + 1 < (flat?.length || 0); i += 2) o.set(flat[i], flat[i + 1]);
  return o;
};
const iso = (t) => (Number.isFinite(t) ? new Date(t * 1000).toISOString() : null);
const r1 = (n) => Math.round(n * 10) / 10;
const toF = (c) => (Number.isFinite(c) ? r1(c * 9 / 5 + 32) : null);
const toC = (c) => (Number.isFinite(c) ? r1(c) : null);
const deg = (c) => (Number.isFinite(c) ? { f: toF(c), c: toC(c) } : null);

async function loadCooks(ids) {
  if (!ids.length) return [];
  const raw = await redis(ids.flatMap((id) => [
    ["HGETALL", `meater:cook:${id}:meta`],
    ["ZRANGE", `meater:cook:${id}:stats`, 0, -1, "WITHSCORES"],
  ]));
  return ids.map((id, i) => {
    const meta = pairs(raw[i * 2]), last = new Map();
    let peak = -Infinity;
    for (const [k, v] of pairs(raw[i * 2 + 1])) {
      if (k.startsWith("last|")) last.set(k.slice(5), Number(v));
      else peak = Math.max(peak, Number(v));
    }
    if (!last.size) return null;
    return { id, name: meta.get("name") || "Cook", start: meta.has("start") ? Number(meta.get("start")) : null,
      last: Math.max(...last.values()), peak, probes: [...last.keys()] };
  }).filter(Boolean);
}
const summary = (c) => ({
  cook_id: c.id, name: c.name, in_progress: now() - c.last <= 600,
  started_at: iso(c.start), last_reading_at: iso(c.last),
  duration_minutes: c.start === null ? null : Math.max(0, Math.round((c.last - c.start) / 60)),
  peak: deg(c.peak),
});

// Evenly spaced points, always including the first, last and hottest.
function trim(rows, max) {
  if (rows.length <= max) return rows;
  const keep = new Set([rows.reduce((best, r, i) => (r.internal > rows[best].internal ? i : best), 0)]);
  for (let i = 0; i < max - 1; i++) keep.add(Math.round(i * (rows.length - 1) / (max - 2)));
  return rows.filter((_, i) => keep.has(i));
}
// Least-squares slope in F per hour. Null unless the readings cover most of the window.
function heatingRate(rows, minutes) {
  const end = rows.at(-1).t, w = rows.filter((r) => r.t >= end - minutes * 60);
  if (w.length < 3 || end - w[0].t < minutes * 36) return null;
  const mt = w.reduce((a, r) => a + r.t, 0) / w.length, mi = w.reduce((a, r) => a + r.internal, 0) / w.length;
  const slope = w.reduce((a, r) => a + (r.t - mt) * (r.internal - mi), 0) / w.reduce((a, r) => a + (r.t - mt) ** 2, 0);
  return r1(slope * 3600 * 9 / 5);
}
const changes = (rows, key) => rows.filter((r, i) => !i || r[key] !== rows[i - 1][key]).slice(-20);

function describeProbe(id, rows, cook, max) {
  const first = rows[0], end = rows.at(-1), notes = [], gaps = [];
  const top = rows.reduce((a, r) => (r.internal > a.internal ? r : a));
  rows.forEach((r, i) => {
    const from = rows[i - 1];
    if (from && r.t - from.t > GAP) gaps.push({ from: iso(from.t), to: iso(r.t), minutes: Math.round((r.t - from.t) / 60) });
  });
  const late = cook.start === null ? 0 : first.t - cook.start;
  if (late > GAP) notes.push(`Logging started ${Math.round(late / 60)} minutes after this cook did. Earlier temperatures were not recorded.`);
  if (gaps.length) notes.push(`There are ${gaps.length} gap(s) in the readings, listed under gaps. Temperatures during a gap are unknown.`);
  const quiet = now() - end.t;
  if (quiet > GAP) notes.push(`The last reading was ${Math.round(quiet / 60)} minutes ago, so this is not live. The cook may be over or the probe offline.`);
  const rate = { last_15_min: heatingRate(rows, 15), last_30_min: heatingRate(rows, 30), as_of: iso(end.t) };
  if (rate.last_15_min === null || rate.last_30_min === null) notes.push("A heating rate of null means there are not enough readings in that window.");
  const points = trim(rows, max);
  return {
    probe_id: id, target: deg(end.target), state: end.state,
    peak: { at: iso(top.t), ...deg(top.internal) }, heating_rate_f_per_hour: rate, notes, gaps: gaps.slice(-20),
    target_changes: changes(rows, "target").map((r) => ({ at: iso(r.t), target: deg(r.target) })),
    state_changes: changes(rows, "state").map((r) => ({ at: iso(r.t), state: r.state })),
    readings_recorded: rows.length, points_returned: points.length,
    columns: ["time", "internal_f", "internal_c", "ambient_f", "ambient_c"],
    points: points.map((r) => [iso(r.t), toF(r.internal), toC(r.internal), toF(r.ambient), toC(r.ambient)]),
  };
}

async function cookHistory({ cook_id, list } = {}) {
  if (list !== undefined && typeof list !== "boolean") throw new HistoryError("list must be true or false.");
  if (cook_id !== undefined && (typeof cook_id !== "string" || !cook_id || cook_id.length > 200))
    throw new HistoryError("cook_id must be a cook_id returned by this tool.");
  const none = { cooks: [], note: "No cooks have been recorded yet. Readings are saved every 2 minutes while a probe has an active cook. Cooks from before logging was turned on are not available." };

  let cooks;
  if (cook_id && !list) {
    cooks = await loadCooks([cook_id]);
    if (!cooks.length) return { cooks: [], note: "No recorded cook has that cook_id. Use list: true to see recent cooks. Cooks are deleted after 180 days." };
  } else {
    const [ids] = await redis([["ZRANGE", "meater:cooks", 0, LIST_MAX - 1, "REV"]]);
    cooks = await loadCooks(ids || []);
    if (!cooks.length) return none;
    if (list) return { cooks: cooks.map(summary) };
    // MEATER gives each probe its own cook, so include cooks running alongside the newest one.
    const newest = cooks[0].last, seen = new Set();
    cooks = cooks.filter((c) => {
      const fresh = newest - c.last <= GAP && c.probes.some((p) => !seen.has(p));
      c.probes.forEach((p) => seen.add(p));
      return fresh;
    });
  }

  const raw = await redis(cooks.map((c) => ["HGETALL", `meater:cook:${c.id}:readings`]));
  const max = Math.max(3, Math.floor(MAX_POINTS / cooks.reduce((n, c) => n + c.probes.length, 0)));
  return {
    cooks: cooks.map((c, i) => {
      const byProbe = new Map();
      for (const [field, value] of pairs(raw[i])) {
        const cut = field.lastIndexOf("|"), id = field.slice(0, cut);
        const [internal, ambient, target, state] = JSON.parse(value);
        if (!byProbe.has(id)) byProbe.set(id, []);
        byProbe.get(id).push({ t: Number(field.slice(cut + 1)), internal, ambient, target, state });
      }
      return { ...summary(c), probes: [...byProbe].map(([id, rows]) => describeProbe(id, rows.sort((a, b) => a.t - b.t), c, max)) };
    }),
  };
}

// ---- MCP ----
const TOOL = {
  name: "get_meater_status",
  title: "Get MEATER status",
  description:
    "Read live MEATER probes: internal and ambient temperature (F and C), cook name, state, target, peak, " +
    "elapsed and estimated remaining minutes. remaining_minutes null means MEATER is still estimating. " +
    "Check seconds_since_update before treating a reading as live. Results are cached for 30 seconds.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
};
const HISTORY_TOOL = {
  name: "get_cook_history",
  title: "Get cook history",
  description:
    "Read saved MEATER readings, logged about every 2 minutes during a cook. With no arguments, returns the temperature curve " +
    "for the current cook, or the most recent one; probes cooking at the same time are all included. Pass cook_id for a specific cook, or list: true for recent cooks " +
    "with name, date, duration and peak. Temperatures are in F and C, times are UTC. Long cooks are thinned to about 150 points. " +
    "Tell the user about anything in notes or gaps. For the reading right now, use get_meater_status.",
  inputSchema: {
    type: "object",
    properties: {
      cook_id: { type: "string", description: "Return this cook. Get ids from list: true." },
      list: { type: "boolean", description: "Return a list of recent cooks instead of a temperature curve." },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
};
async function rpc(m) {
  const ok = (result) => ({ jsonrpc: "2.0", id: m.id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id: m?.id ?? null, error: { code, message } });
  if (!m || typeof m !== "object" || typeof m.method !== "string") return err(-32600, "Invalid request");
  if (m.id === undefined) return null;
  if (m.method === "initialize")
    return ok({
      protocolVersion: VERSIONS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: "claude-in-your-meat", title: "Claude in Your Meat", version: "1.0.0" },
    });
  if (m.method === "ping") return ok({});
  if (m.method === "tools/list") return ok({ tools: [TOOL, HISTORY_TOOL] });
  if (m.method === "tools/call") {
    if (m.params?.name === HISTORY_TOOL.name) {
      try {
        return ok({ content: [{ type: "text", text: JSON.stringify(await cookHistory(m.params.arguments || {})) }] });
      } catch (e) {
        if (!(e instanceof HistoryError)) console.error("history:", e.message);
        const text = e instanceof HistoryError ? e.message : "Cook history could not be read.";
        return ok({ isError: true, content: [{ type: "text", text: text + " Live readings from get_meater_status are not affected." }] });
      }
    }
    if (m.params?.name !== TOOL.name) return err(-32602, "Unknown tool");
    try {
      const probes = (await devices()).map(shape);
      const out = probes.length ? { probes } : {
        probes,
        note: "No probes visible. The probe must be out of its charger and connected by Bluetooth to the MEATER app " +
          "or Block, which must be connected to MEATER Cloud. A new probe must first complete one cook while connected to the cloud. It can take a few minutes to appear.",
      };
      return ok({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
    } catch (e) {
      const text = e.name === "TimeoutError" ? "MEATER did not respond in time." : e.message;
      return ok({ isError: true, content: [{ type: "text", text }] });
    }
  }
  return err(-32601, "Method not found");
}

// ---- HTTP ----
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
async function readBody(req) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 100000) throw new Error("too large"); chunks.push(c); }
  return Buffer.concat(chunks).toString("utf8");
}
function page(p, error) {
  const hidden = ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method"]
    .map((k) => `<input type="hidden" name="${k}" value="${esc(p.get(k))}">`).join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Claude in Your Meat</title><style>body{font:16px system-ui;max-width:22rem;margin:15vh auto;padding:0 1rem}
input,button{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;margin-top:.6rem}.e{color:#b00020}</style>
<h1>Claude in Your Meat</h1><p>Enter the ACCESS_PASSPHRASE you set in Vercel. This is not your MEATER password.</p>
${error ? `<p class="e" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/authorize">${hidden}<label>Access passphrase
<input type="password" name="passphrase" autocomplete="off" required autofocus></label><button>Allow Claude to read my probes</button></form></html>`;
}

module.exports = async (req, res) => {
  const base = `https://${req.headers.host}`;
  const url = new URL(req.url, base);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const send = (status, body, headers = {}) => {
    const html = typeof body === "string";
    res.writeHead(status, {
      "Content-Type": html ? "text/html; charset=utf-8" : "application/json",
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "frame-ancestors 'none'", ...headers,
    });
    res.end(body === null ? undefined : html ? body : JSON.stringify(body));
  };
  try {
    if (path.startsWith("/.well-known/oauth-protected-resource"))
      return send(200, { resource: base + "/mcp", authorization_servers: [base] });
    if (path.startsWith("/.well-known/oauth-authorization-server"))
      return send(200, {
        issuer: base, authorization_endpoint: base + "/authorize", token_endpoint: base + "/token",
        registration_endpoint: base + "/register", response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
      });
    if (path === "/") {
      const m = missing();
      const h = historyMissing();
      return send(200, {
        service: "claude-in-your-meat", ready: !m.length, missing: m, connector_url: base + "/mcp",
        history_ready: !h.length, history_missing: h,
      });
    }
    if (path === "/cron/log") {
      const given = /^Bearer (.+)$/i.exec(req.headers.authorization || "")?.[1] || "";
      if (!cronReady() || !same(given, process.env.CRON_SECRET)) return send(401, { error: "unauthorized" });
      if (req.method !== "GET") return send(405, { error: "method_not_allowed" }, { Allow: "GET" });
      const m = [...missing(), ...historyMissing()];
      if (m.length) return send(503, { error: "not_configured", missing: m });
      try {
        const result = await logReadings();
        console.log("cron/log", JSON.stringify(result)); // counts only
        return send(200, { ok: true, ...result });
      } catch (e) {
        console.error("cron/log failed:", e.message);
        return send(502, { error: "log_failed", message: e.message });
      }
    }
    if (!["/register", "/authorize", "/token", "/mcp"].includes(path)) return send(404, { error: "not_found" });
    if (missing().length) return send(503, { error: "not_configured", missing: missing() });

    if (path === "/register") {
      if (req.method !== "POST") return send(405, { error: "method_not_allowed" });
      const b = JSON.parse(await readBody(req));
      const uris = b.redirect_uris;
      if (!Array.isArray(uris) || !uris.length || !uris.every((u) => REDIRECTS.includes(u)))
        return send(400, { error: "invalid_redirect_uri" });
      return send(201, {
        client_id: "claude", client_name: "Claude", redirect_uris: uris, token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      });
    }

    if (path === "/authorize") {
      if (!["GET", "POST"].includes(req.method)) return send(405, { error: "method_not_allowed" });
      const p = req.method === "POST" ? new URLSearchParams(await readBody(req)) : url.searchParams;
      if (p.get("client_id") !== "claude" || !REDIRECTS.includes(p.get("redirect_uri")) ||
          p.get("response_type") !== "code" || p.get("code_challenge_method") !== "S256" ||
          !/^[\w-]{43}$/.test(p.get("code_challenge") || ""))
        return send(400, { error: "invalid_request" });
      if (req.method === "GET") return send(200, page(p));
      if (!same(p.get("passphrase") || "", process.env.ACCESS_PASSPHRASE)) {
        await new Promise((r) => setTimeout(r, 1000));
        return send(401, page(p, "That passphrase didn't match."));
      }
      const to = new URL(p.get("redirect_uri"));
      to.searchParams.set("code", sign({ typ: "code", exp: now() + 60, cc: p.get("code_challenge"), ru: p.get("redirect_uri") }));
      if (p.get("state")) to.searchParams.set("state", p.get("state"));
      return send(303, null, { Location: to.href });
    }

    if (path === "/token") {
      if (req.method !== "POST") return send(405, { error: "method_not_allowed" });
      const p = new URLSearchParams(await readBody(req));
      const grant = p.get("grant_type");
      if (grant === "authorization_code") {
        const c = verify(p.get("code"), "code");
        const challenge = sha(p.get("code_verifier") || "").toString("base64url");
        if (!c || c.ru !== p.get("redirect_uri") || c.cc !== challenge) return send(400, { error: "invalid_grant" });
      } else if (grant === "refresh_token") {
        if (!verify(p.get("refresh_token"), "refresh")) return send(400, { error: "invalid_grant" });
      } else return send(400, { error: "unsupported_grant_type" });
      return send(200, {
        access_token: sign({ typ: "access", exp: now() + ACCESS_TTL }), token_type: "Bearer", expires_in: ACCESS_TTL,
        refresh_token: sign({ typ: "refresh", exp: now() + REFRESH_TTL }),
      });
    }

    // /mcp
    const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization || "")?.[1];
    if (!verify(bearer, "access"))
      return send(401, { error: "unauthorized" }, {
        "WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
      });
    if (req.method !== "POST") return send(405, { error: "method_not_allowed" }, { Allow: "POST" });
    let msg;
    try { msg = JSON.parse(await readBody(req)); }
    catch { return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
    if (Array.isArray(msg)) {
      const out = (await Promise.all(msg.slice(0, 20).map(rpc))).filter(Boolean);
      return out.length ? send(200, out) : send(202, null);
    }
    const out = await rpc(msg);
    return out ? send(200, out) : send(202, null);
  } catch {
    return send(400, { error: "bad_request" });
  }
};
