// ASCENT report: Cloudflare Worker between the public form and GitHub Issues.
// The GitHub token lives only here (secret GH_TOKEN); the site never sees it.
// Player text is data: mentions, code fences and HTML comments are defused before it reaches an issue.

const LIMITS = { title: 90, short: 120, text: 1500, contact: 80 };
const TYPES = new Set(["bug", "idea"]);
const DEVICES = new Set(["pc", "phone", "tablet", "console", "other"]);
const MODES = new Set(["solo", "party"]);
const PER_IP_HOUR = 4; // reports per IP per hour
const PER_DAY_ALL = 150; // reports per day in total (stops flooding the tracker)
const MIN_FILL_MS = 3000; // a human needs at least 3 s to fill the form

export function clean(s, n) {
  return String(s ?? "")
    .replace(/\r/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/@/g, "@​")
    .replace(/```/g, "'''")
    .replace(/<!--/g, "<!- -")
    .replace(/-->/g, "- ->")
    .replace(/!\[/g, "! [")
    .slice(0, n)
    .trim();
}

// -> { ok: true, report } or { ok: false, status, error }
export function validate(b) {
  if (!b || typeof b !== "object") return { ok: false, status: 400, error: "bad_request" };
  const type = String(b.type || "");
  if (!TYPES.has(type)) return { ok: false, status: 400, error: "bad_type" };
  const what = clean(b.what, LIMITS.text);
  if (what.length < 10) return { ok: false, status: 400, error: "too_short" };
  const report = {
    type,
    what,
    title: clean(b.title, LIMITS.title),
    mountain: clean(b.mountain, LIMITS.short),
    where: clean(b.where, LIMITS.short),
    steps: clean(b.steps, LIMITS.text),
    device: DEVICES.has(b.device) ? b.device : "other",
    mode: MODES.has(b.mode) ? b.mode : "solo",
    contact: clean(b.contact, LIMITS.contact),
    lang: /^[a-z]{2}$/.test(String(b.lang || "")) ? b.lang : "en",
  };
  return { ok: true, report };
}

export function buildIssue(r) {
  const first = r.title || r.what.split("\n")[0];
  const head = r.type === "bug" ? "[Сайт] " : "[Идея] ";
  const title = head + first.slice(0, LIMITS.title);
  const lines = [
    "### Откуда",
    "- Сайт ASCENT report · язык формы: " + r.lang,
    "- Гора: " + (r.mountain || "не указана"),
    "- Место (лагерь, хижина, высота): " + (r.where || "не указано"),
    "- Устройство: " + r.device,
    "- Играл: " + (r.mode === "party" ? "в группе" : "один"),
  ];
  if (r.contact) lines.push("- Контакт: " + r.contact);
  lines.push("", r.type === "bug" ? "### Что случилось" : "### Предложение", r.what);
  if (r.steps) lines.push("", "### Как повторить", r.steps);
  lines.push("", "<!-- from-web " + JSON.stringify({ v: 1, type: r.type }) + " -->");
  return { title, body: lines.join("\n"), labels: [r.type, "from-web"] };
}

function corsHeaders(origin, env) {
  const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...(cors || {}) },
  });
}

async function ipKey(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("ascent-report:" + ip));
  return [...new Uint8Array(buf)].slice(0, 8).map((x) => x.toString(16).padStart(2, "0")).join("");
}

// KV counters (eventually consistent: good enough against spam, not a hard guarantee)
async function bump(kv, key, ttl) {
  const n = parseInt((await kv.get(key)) || "0", 10) + 1;
  await kv.put(key, String(n), { expirationTtl: ttl });
  return n;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request.headers.get("Origin"), env);
    if (request.method === "OPTIONS") {
      return cors ? new Response(null, { status: 204, headers: cors }) : new Response(null, { status: 403 });
    }
    if (request.method === "GET" && url.pathname === "/") return new Response("ok");
    if (request.method !== "POST" || url.pathname !== "/report") return json({ ok: false, error: "not_found" }, 404, cors);
    if (!cors) return json({ ok: false, error: "forbidden_origin" }, 403);

    let body;
    try {
      const raw = await request.text();
      if (raw.length > 20000) return json({ ok: false, error: "too_large" }, 413, cors);
      body = JSON.parse(raw);
    } catch {
      return json({ ok: false, error: "bad_json" }, 400, cors);
    }
    // honeypot: bots fill hidden fields; answer "ok" and drop it
    if (body && body.hp) return json({ ok: true, id: 0 }, 200, cors);
    if (!(Number(body && body.t) >= MIN_FILL_MS)) return json({ ok: false, error: "too_fast" }, 429, cors);

    const v = validate(body);
    if (!v.ok) return json({ ok: false, error: v.error }, v.status, cors);

    if (env.RL) {
      const hour = Math.floor(Date.now() / 3600000);
      const day = Math.floor(Date.now() / 86400000);
      const mine = await bump(env.RL, "ip:" + (await ipKey(request)) + ":" + hour, 3700);
      if (mine > PER_IP_HOUR) return json({ ok: false, error: "rate_limited" }, 429, cors);
      const all = await bump(env.RL, "all:" + day, 90000);
      if (all > PER_DAY_ALL) return json({ ok: false, error: "busy" }, 503, cors);
    }

    const issue = buildIssue(v.report);
    let res;
    try {
      res = await fetch("https://api.github.com/repos/" + env.REPO + "/issues", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + env.GH_TOKEN,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "ascent-report-worker",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(issue),
      });
    } catch (e) {
      console.error("github fetch failed", String(e));
      return json({ ok: false, error: "upstream" }, 502, cors);
    }
    if (!res.ok) {
      console.error("github " + res.status, (await res.text()).slice(0, 300));
      return json({ ok: false, error: "upstream" }, 502, cors);
    }
    const made = await res.json();
    return json({ ok: true, id: made.number }, 200, cors);
  },
};
