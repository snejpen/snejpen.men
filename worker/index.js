// Snejpen.men Worker: serves the TTS API and the Escape the chat leaderboard under /api/*. Everything else is static files.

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

// ---------- Escape the chat: speedrun leaderboards ----------
//
// Two boards: full runs (all bosses in order, total time) and per-boss records (fastest single kill of each boss).
// Times are measured in the browser, but the Worker keeps its own clock for every boss so it can't just be told a time:
//   1. POST /api/etc/run/start {mode, boss}  -> random single-use token; the Worker notes when that boss fight began.
//        mode "full" = a full run (starts at the first boss), mode "boss" = one boss picked at the console.
//   2. POST /api/etc/run/enter {token, boss} -> (full runs, later bosses) the Worker notes when the next fight began.
//   3. POST /api/etc/run/kill {token, boss, ms, total_ms, version} -> sent the moment a boss dies. The boss time must be
//        at least that boss's minimum and match the Worker's clock for that fight within a few seconds. On the last boss
//        the run is finished (and for full runs the total is checked against the Worker's clock the same way).
//   4. POST /api/etc/run/submit {token, name} -> once, within 15 minutes. A full run adds its total to the run board
//        and every boss time to the per-boss board; a single-boss run only goes on the per-boss board.
// This stops hand-made, edited or replayed requests. It can't stop someone who modifies the game itself to play
// faster: nothing that runs fully in the browser can be made cheat-proof, so bad entries may still need deleting by hand.

// The bosses a full run has to kill, in order. The last one is the final boss.
// Add a boss here (and to CFG.run.bosses in games/escape-the-chat.html) to make it part of the run.
// minMs = the fastest that boss can realistically be killed (Gomel: 1407 hp / 80 dps with the SMG ≈ 17.6 s).
const ETC_BOSSES = [
  { id: "tidebreaker", minMs: 16000 },   // Gomel: 1407 hp / 80 dps ≈ 17.6 s
  { id: "vibe", minMs: 30000 },         // Graycen: 1800 hp / 80 dps ≈ 22.5 s, plus ~12 s where he can't be hit (volleys, backstab)
  { id: "nispy", minMs: 24000 }         // Nispy: 1600 hp / 80 dps = 20 s, plus his two leaps to the middle and the grease at the start
];
// Raise ETC_VERSION (and CFG.run.version in the game) when a change makes old times unfair: that starts fresh boards.
// v1 = Gomel with 2680 hp, v2 = 1876 hp and the rolling enrage phase, v3 = Graycen's attacks, v4 = Gomel at 1407 hp.
const ETC_VERSION = 4;
const ETC_BOSS = Object.fromEntries(ETC_BOSSES.map((b) => [b.id, b]));
const ETC_ROUTE = ETC_BOSSES.map((b) => b.id).join(",") + "@v" + ETC_VERSION;   // the full-run board
const etcBossRoute = (id) => "boss:" + id + "@v" + ETC_VERSION;                  // one per-boss board per boss
const ETC_MIN_MS = ETC_BOSSES.reduce((n, b) => n + b.minMs, 0);
const ETC_MAX_MS = 2 * 60 * 60 * 1000;         // runs longer than 2 hours don't count
const ETC_CLOCK_SLACK_MS = 4000;               // allowed difference between the browser's time and the Worker's clock
const ETC_SUBMIT_WINDOW_MS = 15 * 60 * 1000;   // how long after finishing a name can be added
const ETC_BOARD_SIZE = 10;
const ETC_NAME_MAX = 20;
const ETC_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.\-]*$/u;
const ETC_TOKEN_RE = /^[0-9a-f-]{36}$/;
const REFRESH = { error: "The game was updated. Refresh the page to play the new version." };

const tokenOf = (body) => (typeof body.token === "string" && ETC_TOKEN_RE.test(body.token) ? body.token : "");
const parseSplits = (s) => { try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; } };

// where a time would place: 1 + the number of names with a better best time on that board
async function etcRank(env, route, ms) {
  const row = await env.DB
    .prepare("SELECT COUNT(*) AS n FROM (SELECT MIN(time_ms) AS best FROM etc_times WHERE route = ? GROUP BY name COLLATE NOCASE) WHERE best < ?")
    .bind(route, ms).first();
  return (row ? row.n : 0) + 1;
}

async function etcStart(request, env) {
  if (await tooFast(env.RUN_LIMITER, request)) return json(SLOW_DOWN, 429);
  const { body, error } = await readJson(request);
  if (error) return error;
  let route;
  if (body.mode === "full" && body.boss === ETC_BOSSES[0].id) route = ETC_ROUTE;
  else if (body.mode === "boss" && ETC_BOSS[body.boss]) route = etcBossRoute(body.boss);
  else return json(REFRESH, 409);
  const token = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare("INSERT INTO etc_runs (token, started_at, route, splits) VALUES (?, ?, ?, ?)")
    .bind(token, now, route, JSON.stringify([{ id: body.boss, in: now }])).run();
  // now and then, clear out old runs (uploaded ones are already copied to etc_times)
  if (Math.random() < 0.05) {
    await env.DB.prepare("DELETE FROM etc_runs WHERE started_at < ?").bind(now - 24 * 60 * 60 * 1000).run();
  }
  return json({ token });
}

async function etcLoadRun(env, token) {
  return env.DB.prepare("SELECT started_at, finished_at, route, splits FROM etc_runs WHERE token = ?").bind(token).first();
}

// save new splits only if nobody else changed the run in between (stops two requests racing each other)
async function etcSaveSplits(env, token, oldSplits, splits, finish) {
  const sql = finish
    ? "UPDATE etc_runs SET splits = ?, finished_at = ?, time_ms = ? WHERE token = ? AND splits = ? AND finished_at IS NULL"
    : "UPDATE etc_runs SET splits = ? WHERE token = ? AND splits = ? AND finished_at IS NULL";
  const binds = finish ? [JSON.stringify(splits), finish.at, finish.ms, token, oldSplits] : [JSON.stringify(splits), token, oldSplits];
  const res = await env.DB.prepare(sql).bind(...binds).run();
  return !(res && res.meta && res.meta.changes === 0);
}

async function etcEnter(request, env) {
  if (await tooFast(env.RUN_LIMITER, request)) return json(SLOW_DOWN, 429);
  const { body, error } = await readJson(request);
  if (error) return error;
  const token = tokenOf(body);
  const run = token && await etcLoadRun(env, token);
  if (!run || run.route !== ETC_ROUTE || run.finished_at) return json({ error: "This run can't continue." }, 409);
  const splits = parseSplits(run.splits);
  const last = splits[splits.length - 1];
  const next = ETC_BOSSES[splits.length];
  if (!last || !last.out || !next || body.boss !== next.id) return json({ error: "That's not the next boss in the run." }, 409);
  if (Date.now() - run.started_at > ETC_MAX_MS) return json({ error: "This run took too long to count." }, 400);
  splits.push({ id: next.id, in: Date.now() });
  if (!await etcSaveSplits(env, token, run.splits, splits)) return json({ error: "This run can't continue." }, 409);
  return json({ ok: true });
}

async function etcKill(request, env) {
  if (await tooFast(env.RUN_LIMITER, request)) return json(SLOW_DOWN, 429);
  const { body, error } = await readJson(request);
  if (error) return error;
  if (body.version !== ETC_VERSION) return json(REFRESH, 409);
  const now = Date.now();
  const token = tokenOf(body);
  if (!token) return json({ error: "This run wasn't started properly." }, 400);
  const run = await etcLoadRun(env, token);
  if (!run) return json({ error: "This run wasn't started properly." }, 404);
  if (run.finished_at) return json({ error: "This run is already finished." }, 409);
  if (now - run.started_at > ETC_MAX_MS) return json({ error: "This run took too long to count." }, 400);

  const splits = parseSplits(run.splits);
  const cur = splits[splits.length - 1];
  if (!cur || cur.out || cur.id !== body.boss || !ETC_BOSS[cur.id]) return json({ error: "That boss isn't being fought in this run." }, 409);
  const ms = body.ms;
  if (!Number.isInteger(ms) || ms < ETC_BOSS[cur.id].minMs) return json({ error: "That time isn't possible." }, 400);
  if (Math.abs(now - cur.in - ms) > ETC_CLOCK_SLACK_MS) return json({ error: "The boss time didn't match the server's clock." }, 400);
  cur.out = now; cur.ms = ms;

  const full = run.route === ETC_ROUTE;
  const final = !full || splits.length === ETC_BOSSES.length;
  let total = ms;
  if (final && full) {
    total = body.total_ms;
    if (!Number.isInteger(total) || total < ETC_MIN_MS) return json({ error: "That time isn't possible." }, 400);
    if (Math.abs(now - run.started_at - total) > ETC_CLOCK_SLACK_MS) return json({ error: "The run's time didn't match the server's clock." }, 400);
    if (splits.reduce((n, s) => n + s.ms, 0) > total + ETC_CLOCK_SLACK_MS) return json({ error: "The boss times don't add up." }, 400);
  }
  if (!await etcSaveSplits(env, token, run.splits, splits, final ? { at: now, ms: total } : null)) {
    return json({ error: "This boss was already counted." }, 409);
  }
  const out = { ok: true, final, boss_rank: await etcRank(env, etcBossRoute(cur.id), ms) };
  if (final && full) out.rank = await etcRank(env, ETC_ROUTE, total);
  return json(out);
}

async function etcSubmit(request, env) {
  if (await tooFast(env.SUBMIT_LIMITER, request)) return json(SLOW_DOWN, 429);
  const { body, error } = await readJson(request);
  if (error) return error;
  const token = tokenOf(body);
  if (!token) return json({ error: "This run wasn't started properly." }, 400);
  const name = clean(body.name).replace(/\s+/g, " ");
  if (!name) return json({ error: "Add your name." }, 400);
  if ([...name].length > ETC_NAME_MAX) return json({ error: "Keep your name to " + ETC_NAME_MAX + " characters or fewer." }, 400);
  if (!ETC_NAME_RE.test(name)) return json({ error: "Use letters, numbers, spaces, dots, dashes or underscores." }, 400);

  // claim the run in one step so the same run can't be uploaded twice
  const run = await env.DB
    .prepare("UPDATE etc_runs SET submitted = 1 WHERE token = ? AND finished_at IS NOT NULL AND submitted = 0 AND finished_at > ? " +
             "RETURNING time_ms, route, splits")
    .bind(token, Date.now() - ETC_SUBMIT_WINDOW_MS).first();
  if (!run) return json({ error: "This run can't be uploaded (already uploaded, too old, or not finished)." }, 409);
  const insert = "INSERT INTO etc_times (route, name, time_ms) VALUES (?, ?, ?)";
  const rows = [];
  if (run.route === ETC_ROUTE) {
    rows.push(env.DB.prepare(insert).bind(run.route, name, run.time_ms));
    for (const s of parseSplits(run.splits)) if (s.ms) rows.push(env.DB.prepare(insert).bind(etcBossRoute(s.id), name, s.ms));
  } else {
    rows.push(env.DB.prepare(insert).bind(run.route, name, run.time_ms));   // single boss: per-boss board only
  }
  await env.DB.batch(rows);
  return json({ ok: true }, 201);
}

async function etcLeaderboard(env) {
  // full runs: each name's best time; names are grouped ignoring capitalization
  const { results } = await env.DB
    .prepare("SELECT name, MIN(time_ms) AS time_ms FROM etc_times WHERE route = ? " +
             "GROUP BY name COLLATE NOCASE ORDER BY time_ms, MIN(id) LIMIT ?")
    .bind(ETC_ROUTE, ETC_BOARD_SIZE).all();
  // per boss: only the record (the single fastest kill)
  const bosses = [];
  for (const b of ETC_BOSSES) {
    const rec = await env.DB.prepare("SELECT name, time_ms FROM etc_times WHERE route = ? ORDER BY time_ms, id LIMIT 1")
      .bind(etcBossRoute(b.id)).first();
    bosses.push(rec ? { id: b.id, name: rec.name, time_ms: rec.time_ms } : { id: b.id });
  }
  return json({ route: ETC_ROUTE, times: results, bosses });
}

async function handleEtc(request, env, path) {
  const routes = {
    "/api/etc/leaderboard": ["GET", () => etcLeaderboard(env)],
    "/api/etc/run/start": ["POST", () => etcStart(request, env)],
    "/api/etc/run/enter": ["POST", () => etcEnter(request, env)],
    "/api/etc/run/kill": ["POST", () => etcKill(request, env)],
    "/api/etc/run/submit": ["POST", () => etcSubmit(request, env)]
  };
  const r = routes[path];
  if (!r) return json(path === "/api/etc/run/finish" ? REFRESH : { error: "Not found." }, path === "/api/etc/run/finish" ? 409 : 404);
  return request.method === r[0] ? r[1]() : json({ error: "Method not allowed." }, 405);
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

    if (path.startsWith("/api/etc/")) {
      try {
        return await handleEtc(request, env, path);
      } catch (err) {
        console.error("etc error:", err && err.message);
        return json({ error: "The leaderboard isn't available right now." }, 500);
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
