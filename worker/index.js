// Snejpen.men Worker: serves the API under /api/*. Everything else is served as static files.

const MAX_LENGTH = 500;        // characters per snippet
const MAX_BODY_BYTES = 4096;   // reject oversized requests early
const PAGE_SIZE = 50;          // how many snippets the list returns
const MAX_PER_MINUTE = 20;     // across all visitors, a simple brake against floods

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

async function listSnippets(env) {
  const { results } = await env.DB
    .prepare("SELECT id, text, created_at FROM snippets ORDER BY id DESC LIMIT ?")
    .bind(PAGE_SIZE)
    .all();
  return json({ snippets: results });
}

async function addSnippet(request, env) {
  const length = parseInt(request.headers.get("content-length") || "0", 10);
  if (length > MAX_BODY_BYTES) return json({ error: "That request is too large." }, 413);

  let body;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json({ error: "That request is too large." }, 413);
    body = JSON.parse(raw);
  } catch (err) {
    return json({ error: "Send the snippet as JSON." }, 400);
  }

  const text = typeof body.text === "string" ? body.text.replace(/\r\n/g, "\n").trim() : "";
  if (!text) return json({ error: "Write something first." }, 400);
  if ([...text].length > MAX_LENGTH) return json({ error: "Keep it to " + MAX_LENGTH + " characters or fewer." }, 400);

  const recent = await env.DB
    .prepare("SELECT COUNT(*) AS n FROM snippets WHERE created_at > datetime('now', '-1 minute')")
    .first();
  if (recent && recent.n >= MAX_PER_MINUTE) {
    return json({ error: "Lots of snippets just came in. Try again in a minute." }, 429);
  }

  const row = await env.DB
    .prepare("INSERT INTO snippets (text) VALUES (?) RETURNING id, text, created_at")
    .bind(text)
    .first();
  return json({ snippet: row }, 201);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/snippets") {
      try {
        if (request.method === "GET") return await listSnippets(env);
        if (request.method === "POST") return await addSnippet(request, env);
        return json({ error: "Method not allowed." }, 405);
      } catch (err) {
        // most likely the database or the table isn't set up yet
        console.error("snippets error:", err && err.message);
        return json({ error: "The database isn't available right now." }, 500);
      }
    }

    if (url.pathname.startsWith("/api/")) return json({ error: "Not found." }, 404);

    // anything else that reaches the Worker is a normal page or file
    return env.ASSETS.fetch(request);
  }
};
