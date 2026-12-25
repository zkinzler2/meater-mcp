// A small stand-in for the Upstash Redis REST API: only the commands the server uses.
const http = require("http");
module.exports = (token) => {
  const db = new Map(), fake = { db, ttl: new Map(), requests: 0, mode: "ok" };
  const get = (k, make) => { if (!db.has(k)) db.set(k, make()); return db.get(k); };
  const ranked = (k) => [...(db.get(k) || new Map())].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
  const run = ([cmd, key, ...a]) => {
    a = a.map(String);
    if (cmd === "HSETNX") { const h = get(key, () => new Map()); if (h.has(a[0])) return 0; h.set(a[0], a[1]); return 1; }
    if (cmd === "HSET") { const h = get(key, () => new Map()), isNew = !h.has(a[0]); h.set(a[0], a[1]); return isNew ? 1 : 0; }
    if (cmd === "HGETALL") return [...(db.get(key) || new Map())].flat();
    if (cmd === "ZADD" && a[0] === "GT") {
      const z = get(key, () => new Map()); let added = 0;
      for (let i = 1; i < a.length; i += 2) {
        const score = Number(a[i]), old = z.get(a[i + 1]);
        if (old === undefined) added++;
        if (old === undefined || score > old) z.set(a[i + 1], score);
      }
      return added;
    }
    if (cmd === "ZRANGE" && a[2] === "WITHSCORES") return ranked(key).flatMap(([m, s]) => [m, String(s)]);
    if (cmd === "ZRANGE" && a[2] === "REV") return ranked(key).reverse().slice(Number(a[0]), Number(a[1]) + 1).map(([m]) => m);
    if (cmd === "ZREMRANGEBYSCORE" && a[0] === "-inf") {
      let n = 0; for (const [m, s] of ranked(key)) if (s <= Number(a[1])) { db.get(key).delete(m); n++; } return n;
    }
    if (cmd === "EXPIRE") { fake.ttl.set(key, Number(a[0])); return db.has(key) ? 1 : 0; }
    throw new Error("ERR fake storage does not support " + [cmd, ...a].join(" "));
  };
  fake.server = http.createServer((q, s) => {
    let b = "";
    q.on("data", (c) => b += c).on("end", () => {
      fake.requests++;
      const j = (c, o) => { s.writeHead(c, { "Content-Type": "application/json" }); s.end(JSON.stringify(o)); };
      if (fake.mode === "error") return j(500, { error: "ERR internal" });
      if (fake.mode === "html") { s.writeHead(502); return s.end("<html>bad gateway</html>"); }
      if (fake.mode === "partial") return j(200, JSON.parse(b).map((_, i) => (i ? { result: 0 } : { error: "ERR max requests limit exceeded" })));
      if (q.headers.authorization !== "Bearer " + token) return j(401, { error: "WRONGPASS invalid or missing auth token" });
      if (q.method !== "POST" || !["/pipeline", "/multi-exec"].includes(q.url)) return j(404, { error: "ERR not found" });
      try { j(200, JSON.parse(b).map((c) => ({ result: run(c) }))); } catch (e) { j(400, { error: e.message }); }
    });
  });
  return fake;
};
