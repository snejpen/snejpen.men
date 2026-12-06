// Snejpen.men Worker: serves the TTS API under /api/*. Everything else is static files.

const SERVICES = ["Amazing TTS", "TTS Monster", "Tangia", "Other"];
const MAX_TEXT = 500;          // characters per TTS
const MAX_AUTHOR = 30;         // characters in a name
const MAX_QUERY = 100;         // characters in a search
const MAX_BODY_BYTES = 4096;
const PAGE_SIZE = 50;
const MAX_PENDING = 200;       // stop taking new TTS'es while this many wait for approval
const MAX_PER_MINUTE = 20;     // new TTS'es across all visitors, a simple brake against floods
const LEADERBOARD_SIZE = 20;
const VOTER_RE = /^[A-Za-z0-9-]{8,64}$/;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

async function readJson(request) {
  const length = parseInt(request.headers.get("content-length") || "0", 10);
  if (length > MAX_BODY_BYTES) return { error: json({ error: "That request is too large." }, 413) };
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return { error: json({ error: "That request is too large." }, 413) };
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object") throw new Error("not an object");
    return { body };
  } catch (err) {
    return { error: json({ error: "Send the data as JSON." }, 400) };
  }
}

const clean = (v) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim() : "");

async function listEntries(url, env) {
  const q = (url.searchParams.get("q") || "").trim().slice(0, MAX_QUERY);
  const service = url.searchParams.get("service") || "";
  const voter = VOTER_RE.test(url.searchParams.get("voter") || "") ? url.searchParams.get("voter") : "";
  const offset = Math.min(Math.max(parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0), 100000);

  let sql =
    "SELECT e.id, e.text, e.service, e.author, e.created_at, " +
    "COALESCE(SUM(v.value = 1), 0) AS up, COALESCE(SUM(v.value = -1), 0) AS down, " +
    "(SELECT value FROM tts_votes WHERE tts_id = e.id AND voter_id = ?) AS my_vote " +
    "FROM tts_entries e LEFT JOIN tts_votes v ON v.tts_id = e.id WHERE e.approved = 1";
  const binds = [voter];
  if (SERVICES.includes(service)) { sql += " AND e.service = ?"; binds.push(service); }
  if (q) {
    const like = "%" + q.replace(/[\\%_]/g, (m) => "\\" + m) + "%";
    sql += " AND (e.text LIKE ? ESCAPE '\\' OR e.author LIKE ? ESCAPE '\\')";
    binds.push(like, like);
  }
  sql += " GROUP BY e.id ORDER BY e.id DESC LIMIT ? OFFSET ?";
  binds.push(PAGE_SIZE + 1, offset);

  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  return json({ entries: results.slice(0, PAGE_SIZE), has_more: results.length > PAGE_SIZE });
}

// Per-visitor brake using Cloudflare's rate limiting binding (keyed by IP; nothing is stored).
// If the binding isn't configured the check is simply skipped.
async function tooFast(limiter, request) {
  if (!limiter) return false;
  const key = request.headers.get("cf-connecting-ip") || "unknown";
  try {
    const { success } = await limiter.limit({ key });
    return !success;
  } catch (err) {
    return false;
  }
}
const SLOW_DOWN = { error: "You're going too fast. Wait a minute and try again." };

async function addEntry(request, env) {
  if (await tooFast(env.SUBMIT_LIMITER, request)) return json(SLOW_DOWN, 429);
  const { body, error } = await readJson(request);
  if (error) return error;

  const text = clean(body.text);
  const author = clean(body.author).replace(/\s+/g, " ");
  const service = body.service;
  if (!text) return json({ error: "Write the TTS first." }, 400);
  if ([...text].length > MAX_TEXT) return json({ error: "Keep the TTS to " + MAX_TEXT + " characters or fewer." }, 400);
  if (!author) return json({ error: "Add your username." }, 400);
  if ([...author].length > MAX_AUTHOR) return json({ error: "Keep your username to " + MAX_AUTHOR + " characters or fewer." }, 400);
  if (!SERVICES.includes(service)) return json({ error: "Pick a TTS service." }, 400);

  const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM tts_entries WHERE approved = 0").first();
  if (pending && pending.n >= MAX_PENDING) {
    return json({ error: "Submissions are paused while the backlog is reviewed. Try again later." }, 503);
  }
  const same = await env.DB.prepare("SELECT id FROM tts_entries WHERE lower(text) = lower(?) LIMIT 1").bind(text).first();
  if (same) return json({ error: "That TTS has already been submitted." }, 409);

  const recent = await env.DB
    .prepare("SELECT COUNT(*) AS n FROM tts_entries WHERE created_at > datetime('now', '-1 minute')")
    .first();
  if (recent && recent.n >= MAX_PER_MINUTE) {
    return json({ error: "Lots of TTS'es just came in. Try again in a minute." }, 429);
  }

  const row = await env.DB
    .prepare("INSERT INTO tts_entries (text, service, author, approved) VALUES (?, ?, ?, 0) RETURNING id")
    .bind(text, service, author)
    .first();
  return json({ ok: true, pending: true }, 201);   // it stays hidden until the admin approves it
}

async function vote(id, request, env) {
  if (await tooFast(env.VOTE_LIMITER, request)) return json(SLOW_DOWN, 429);
  const { body, error } = await readJson(request);
  if (error) return error;
  if (!VOTER_RE.test(body.voter || "")) return json({ error: "Missing voter id." }, 400);
  if (![1, -1, 0].includes(body.value)) return json({ error: "Invalid vote." }, 400);

  const exists = await env.DB.prepare("SELECT id FROM tts_entries WHERE id = ? AND approved = 1").bind(id).first();
  if (!exists) return json({ error: "That TTS doesn't exist." }, 404);

  if (body.value === 0) {
    await env.DB.prepare("DELETE FROM tts_votes WHERE tts_id = ? AND voter_id = ?").bind(id, body.voter).run();
  } else {
    await env.DB
      .prepare("INSERT INTO tts_votes (tts_id, voter_id, value) VALUES (?, ?, ?) " +
               "ON CONFLICT (tts_id, voter_id) DO UPDATE SET value = excluded.value")
      .bind(id, body.voter, body.value)
      .run();
  }
  const totals = await env.DB
    .prepare("SELECT COALESCE(SUM(value = 1), 0) AS up, COALESCE(SUM(value = -1), 0) AS down FROM tts_votes WHERE tts_id = ?")
    .bind(id)
    .first();
  return json({ up: totals.up, down: totals.down, my_vote: body.value === 0 ? null : body.value });
}

async function leaderboard(env) {
  const byUpvotes = await env.DB
    .prepare("SELECT e.author AS name, MAX(e.id) AS latest, SUM(CASE WHEN v.value = 1 THEN 1 ELSE 0 END) AS total " +
             "FROM tts_entries e LEFT JOIN tts_votes v ON v.tts_id = e.id WHERE e.approved = 1 " +
             "GROUP BY e.author COLLATE NOCASE HAVING total > 0 ORDER BY total DESC, name LIMIT ?")
    .bind(LEADERBOARD_SIZE).all();
  const bySubmissions = await env.DB
    .prepare("SELECT author AS name, MAX(id) AS latest, COUNT(*) AS total FROM tts_entries WHERE approved = 1 " +
             "GROUP BY author COLLATE NOCASE ORDER BY total DESC, name LIMIT ?")
    .bind(LEADERBOARD_SIZE).all();
  // names are grouped ignoring capitalization; the spelling from the newest TTS is shown
  const trim = (rows) => rows.map((r) => ({ name: r.name, total: r.total }));
  return json({ upvotes: trim(byUpvotes.results), submissions: trim(bySubmissions.results) });
}

// ---------- admin (protected by the ADMIN_TOKEN secret) ----------

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

// Returns an error Response when the request isn't from the admin, otherwise null.
async function checkAdmin(request, env) {
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 16) {
    return json({ error: "Admin isn't set up: add an ADMIN_TOKEN secret (at least 16 characters) to the Worker." }, 503);
  }
  const header = request.headers.get("authorization") || "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  // compare hashes so the check takes the same time wherever the first difference is
  const [a, b] = await Promise.all([sha256(given), sha256(env.ADMIN_TOKEN)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0 ? null : json({ error: "Wrong token." }, 401);
}

async function adminList(env) {
  const base =
    "SELECT e.id, e.text, e.service, e.author, e.created_at, " +
    "COALESCE(SUM(v.value = 1), 0) AS up, COALESCE(SUM(v.value = -1), 0) AS down " +
    "FROM tts_entries e LEFT JOIN tts_votes v ON v.tts_id = e.id WHERE e.approved = ? " +
    "GROUP BY e.id ORDER BY e.id ";
  const pending = await env.DB.prepare(base + "ASC LIMIT 200").bind(0).all();
  const approved = await env.DB.prepare(base + "DESC LIMIT 200").bind(1).all();
  return json({ pending: pending.results, approved: approved.results });
}

async function adminApprove(id, env) {
  const res = await env.DB.prepare("UPDATE tts_entries SET approved = 1 WHERE id = ?").bind(id).run();
  if (res && res.meta && res.meta.changes === 0) return json({ error: "That TTS doesn't exist." }, 404);
  return json({ ok: true });
}

async function adminDelete(id, env) {
  await env.DB.prepare("DELETE FROM tts_votes WHERE tts_id = ?").bind(id).run();
  await env.DB.prepare("DELETE FROM tts_entries WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

async function handleAdmin(request, env, path) {
  const denied = await checkAdmin(request, env);
  if (denied) return denied;
  if (path === "/api/admin/tts") {
    return request.method === "GET" ? adminList(env) : json({ error: "Method not allowed." }, 405);
  }
  let m = path.match(/^\/api\/admin\/tts\/(\d{1,12})\/approve$/);
  if (m) return request.method === "POST" ? adminApprove(parseInt(m[1], 10), env) : json({ error: "Method not allowed." }, 405);
  m = path.match(/^\/api\/admin\/tts\/(\d{1,12})$/);
  if (m) return request.method === "DELETE" ? adminDelete(parseInt(m[1], 10), env) : json({ error: "Method not allowed." }, 405);
  return json({ error: "Not found." }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");

    if (path.startsWith("/api/admin/")) {
      try {
        return await handleAdmin(request, env, path);
      } catch (err) {
        console.error("admin error:", err && err.message);
        return json({ error: "The database isn't available right now." }, 500);
      }
    }

    if (path.startsWith("/api/tts")) {
      try {
        if (path === "/api/tts") {
          if (request.method === "GET") return await listEntries(url, env);
          if (request.method === "POST") return await addEntry(request, env);
          return json({ error: "Method not allowed." }, 405);
        }
        if (path === "/api/tts/leaderboard") {
          return request.method === "GET" ? await leaderboard(env) : json({ error: "Method not allowed." }, 405);
        }
        const m = path.match(/^\/api\/tts\/(\d{1,12})\/vote$/);
        if (m) {
          return request.method === "POST" ? await vote(parseInt(m[1], 10), request, env) : json({ error: "Method not allowed." }, 405);
        }
        return json({ error: "Not found." }, 404);
      } catch (err) {
        // most likely the database or the tables aren't set up yet
        console.error("tts error:", err && err.message);
        return json({ error: "The database isn't available right now." }, 500);
      }
    }

    if (path.startsWith("/api/")) return json({ error: "Not found." }, 404);
    return env.ASSETS.fetch(request);   // a normal page or file
  }
};
