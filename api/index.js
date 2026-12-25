// MEATER -> MCP bridge. No dependencies. Read-only.
// Env: MEATER_EMAIL, MEATER_PASSWORD, ACCESS_PASSPHRASE (16+ characters)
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
  if (m.method === "tools/list") return ok({ tools: [TOOL] });
  if (m.method === "tools/call") {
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
      return send(200, { service: "claude-in-your-meat", ready: !m.length, missing: m, connector_url: base + "/mcp" });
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
