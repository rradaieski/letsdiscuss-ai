// Backend da ferramenta de discussão do letsdiscuss.ai (Cloudflare Worker + D1).
import { finishLogin, startLogin, currentUser, requireUser, requireAdmin } from "./auth.js";
import { moderate, summarize, SUMMARY_MAX_COMMENTS } from "./ai.js";
import { newsletterDaily, newsletterRoute } from "./newsletter.js";
import { HttpError, SLUG_RE, corsHeaders, json, readJson } from "./util.js";

const MAX_BODY = 3000;
const MIN_BODY = 2;
const RATE_WINDOW_MIN = 10;
const RATE_MAX = 5;

const STATUS = { aprovar: "approved", revisar: "pending", bloquear: "rejected" };

// ---------- Artigos ----------

// Busca título e resumo do artigo no próprio site. Só aceita discussões de artigos que existem.
async function getArticle(env, slug) {
  if (!SLUG_RE.test(slug)) throw new HttpError(404, "Artigo não encontrado");
  const res = await fetch(`${env.ARTICLES_BASE_URL}${slug}.html`, { cf: { cacheTtl: 3600 } });
  if (!res.ok) throw new HttpError(404, "Artigo não encontrado");
  const html = await res.text();
  const decode = (s) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  const title = decode((html.match(/<title>([^<]*)<\/title>/i) || [, slug])[1].split(" · ")[0].trim());
  const description = decode((html.match(/<meta name="description" content="([^"]*)"/i) || [, ""])[1]);
  return { slug, title, description };
}

// ---------- Síntese ----------

async function refreshSummary(env, slug, { force = false } = {}) {
  const every = Number(env.SUMMARY_EVERY || 5);
  const min = Number(env.SUMMARY_MIN_COMMENTS || 3);
  const stats = await env.DB.prepare(
    "SELECT COUNT(*) AS n, MAX(id) AS last FROM comments WHERE thread = ? AND status = 'approved'"
  ).bind(slug).first();
  const current = await env.DB.prepare("SELECT comment_count, last_comment_id, hidden FROM summaries WHERE thread = ?").bind(slug).first();

  if (stats.n < min) {
    if (current) await env.DB.prepare("DELETE FROM summaries WHERE thread = ?").bind(slug).run();
    return;
  }
  if (!force) {
    const fresh = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM comments WHERE thread = ? AND status = 'approved' AND id > ?"
    ).bind(slug, current ? current.last_comment_id : 0).first();
    if (current && fresh.n < every) return;
  }

  const article = await getArticle(env, slug);
  const { results: comments } = await env.DB.prepare(
    `SELECT c.id, c.parent_id, c.body, u.name FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.thread = ? AND c.status = 'approved' ORDER BY c.id DESC LIMIT ?`
  ).bind(slug, SUMMARY_MAX_COMMENTS).all();
  comments.reverse();
  const content = await summarize(env, { article, comments });
  if (!content) return;
  await env.DB.prepare(
    `INSERT INTO summaries (thread, content, comment_count, last_comment_id, hidden, updated_at)
     VALUES (?, ?, ?, ?, 0, datetime('now'))
     ON CONFLICT(thread) DO UPDATE SET content = excluded.content, comment_count = excluded.comment_count,
       last_comment_id = excluded.last_comment_id, updated_at = excluded.updated_at`
  ).bind(slug, JSON.stringify(content), stats.n, stats.last).run();
}

// ---------- Aviso por e-mail ----------

async function notifyPending(env, { article, author, body, reason }) {
  if (!env.RESEND_API_KEY || !env.NOTIFY_TO || !env.NOTIFY_FROM) return;
  const adminUrl = `${env.SITE_ORIGINS.split(",")[0].trim()}/admin.html`;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: env.NOTIFY_FROM,
      to: env.NOTIFY_TO.split(",").map((s) => s.trim()),
      subject: `Comentário para revisar: ${article.title}`,
      text: `${author} comentou em "${article.title}".\n\nMotivo da IA: ${reason}\n\n"${body.slice(0, 600)}"\n\nRevisar: ${adminUrl}`,
    }),
  });
  if (!res.ok) console.error("notify failed", res.status, await res.text());
}

// ---------- Rotas públicas ----------

async function getThread(request, env, slug) {
  if (!SLUG_RE.test(slug)) throw new HttpError(404, "Artigo não encontrado");
  const user = await currentUser(request, env);
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.parent_id, c.body, c.status, c.created_at, c.user_id, u.name, u.picture
     FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.thread = ? AND (c.status = 'approved' OR (c.status = 'pending' AND c.user_id = ?))
     ORDER BY c.id`
  ).bind(slug, user ? user.id : -1).all();
  const summary = await env.DB.prepare(
    "SELECT content, comment_count, updated_at FROM summaries WHERE thread = ? AND hidden = 0"
  ).bind(slug).first();
  return json({
    comments: results.map((c) => ({
      id: c.id,
      parent_id: c.parent_id,
      body: c.body,
      created_at: c.created_at,
      pending: c.status === "pending",
      mine: user ? c.user_id === user.id : false,
      author: { name: c.name, picture: c.picture },
    })),
    summary: summary ? { ...JSON.parse(summary.content), comment_count: summary.comment_count, updated_at: summary.updated_at } : null,
  });
}

async function postComment(request, env, ctx, slug) {
  const user = await requireUser(request, env);
  const input = await readJson(request);
  const body = String(input.body || "").replace(/\r\n/g, "\n").trim();
  if (body.length < MIN_BODY) throw new HttpError(400, "Escreva um comentário");
  if (body.length > MAX_BODY) throw new HttpError(400, `Limite de ${MAX_BODY} caracteres`);

  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM comments WHERE user_id = ? AND created_at > datetime('now', ?)"
  ).bind(user.id, `-${RATE_WINDOW_MIN} minutes`).first();
  if (recent.n >= RATE_MAX) throw new HttpError(429, "Muitos comentários em pouco tempo. Tente em alguns minutos.");

  const article = await getArticle(env, slug);

  let parentId = null;
  let parentBody = null;
  if (input.parent_id) {
    const parent = await env.DB.prepare(
      "SELECT id, parent_id, body FROM comments WHERE id = ? AND thread = ? AND status = 'approved'"
    ).bind(Number(input.parent_id), slug).first();
    if (!parent) throw new HttpError(400, "Comentário respondido não existe mais");
    parentId = parent.parent_id || parent.id; // um nível de resposta
    parentBody = parent.body;
  }

  const verdict = await moderate(env, { article, parentBody, body });
  const status = STATUS[verdict.decision];
  const row = await env.DB.prepare(
    `INSERT INTO comments (thread, user_id, parent_id, body, status, ai_tone, ai_relevance, ai_decision, ai_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, created_at`
  ).bind(slug, user.id, parentId, body, status, verdict.tone, verdict.relevance, verdict.decision, verdict.reason).first();

  if (status === "approved") ctx.waitUntil(refreshSummary(env, slug));
  if (status === "pending") ctx.waitUntil(notifyPending(env, { article, author: user.name, body, reason: verdict.reason }));

  return json({ id: row.id, status, created_at: row.created_at }, 201);
}

async function me(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ user: null });
  return json({ user: { name: user.name, picture: user.picture }, admin: user.isAdmin });
}

async function logout(request, env) {
  const user = await currentUser(request, env);
  if (user) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(user.tokenHash).run();
  return json({ ok: true });
}

// LGPD: exclui a conta, as sessões e todos os comentários da pessoa.
async function deleteAccount(request, env, ctx) {
  const user = await requireUser(request, env);
  const { results } = await env.DB.prepare("SELECT DISTINCT thread FROM comments WHERE user_id = ?").bind(user.id).all();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM comments WHERE parent_id IN (SELECT id FROM comments WHERE user_id = ?)").bind(user.id),
    env.DB.prepare("DELETE FROM comments WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id),
  ]);
  ctx.waitUntil(Promise.all(results.map((r) => refreshSummary(env, r.thread, { force: true }))));
  return json({ ok: true });
}

// ---------- Rotas de administração ----------

async function adminComments(request, env) {
  await requireAdmin(request, env);
  const status = new URL(request.url).searchParams.get("status") || "pending";
  if (!["pending", "rejected", "approved"].includes(status)) throw new HttpError(400, "Status inválido");
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.thread, c.parent_id, c.body, c.status, c.ai_tone, c.ai_relevance, c.ai_decision, c.ai_reason,
            c.created_at, c.reviewed_at, u.name, u.picture
     FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.status = ? ORDER BY c.id DESC LIMIT 200`
  ).bind(status).all();
  const counts = await env.DB.prepare("SELECT status, COUNT(*) AS n FROM comments GROUP BY status").all();
  return json({ comments: results, counts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])) });
}

async function adminCommentAction(request, env, ctx, id) {
  await requireAdmin(request, env);
  const { action } = await readJson(request);
  const comment = await env.DB.prepare("SELECT id, thread FROM comments WHERE id = ?").bind(id).first();
  if (!comment) throw new HttpError(404, "Comentário não encontrado");
  if (action === "approve" || action === "reject") {
    await env.DB.prepare("UPDATE comments SET status = ?, reviewed_at = datetime('now') WHERE id = ?")
      .bind(action === "approve" ? "approved" : "rejected", id).run();
  } else if (action === "delete") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM comments WHERE parent_id = ?").bind(id),
      env.DB.prepare("DELETE FROM comments WHERE id = ?").bind(id),
    ]);
  } else {
    throw new HttpError(400, "Ação inválida");
  }
  ctx.waitUntil(refreshSummary(env, comment.thread, { force: action !== "approve" }));
  return json({ ok: true });
}

async function adminSummaries(request, env) {
  await requireAdmin(request, env);
  const { results } = await env.DB.prepare(
    "SELECT thread, content, comment_count, hidden, updated_at FROM summaries ORDER BY updated_at DESC"
  ).all();
  return json({ summaries: results.map((s) => ({ ...s, content: JSON.parse(s.content) })) });
}

async function adminSummaryAction(request, env, slug) {
  await requireAdmin(request, env);
  const { action } = await readJson(request);
  if (action === "hide" || action === "show") {
    await env.DB.prepare("UPDATE summaries SET hidden = ? WHERE thread = ?").bind(action === "hide" ? 1 : 0, slug).run();
  } else if (action === "regenerate") {
    await refreshSummary(env, slug, { force: true });
  } else {
    throw new HttpError(400, "Ação inválida");
  }
  return json({ ok: true });
}

// ---------- Roteador ----------

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;
  let m;

  if (method === "GET" && path === "/auth/login") return startLogin(request, env);
  if (method === "GET" && path === "/auth/callback") return finishLogin(request, env);
  if (method === "GET" && path === "/api/me") return me(request, env);
  if (method === "POST" && path === "/api/logout") return logout(request, env);
  if (method === "DELETE" && path === "/api/me") return deleteAccount(request, env, ctx);
  if ((m = path.match(/^\/api\/threads\/([^/]+)$/)) && method === "GET") return getThread(request, env, m[1]);
  if ((m = path.match(/^\/api\/threads\/([^/]+)\/comments$/)) && method === "POST") return postComment(request, env, ctx, m[1]);
  if (method === "GET" && path === "/api/admin/comments") return adminComments(request, env);
  if ((m = path.match(/^\/api\/admin\/comments\/(\d+)$/)) && method === "POST") return adminCommentAction(request, env, ctx, Number(m[1]));
  if (method === "GET" && path === "/api/admin/summaries") return adminSummaries(request, env);
  if ((m = path.match(/^\/api\/admin\/summaries\/([^/]+)$/)) && method === "POST") return adminSummaryAction(request, env, m[1]);
  const newsletter = newsletterRoute(request, env, ctx, { method, path, getArticle });
  if (newsletter) return newsletter;
  if (path === "/") return json({ service: "letsdiscuss-comments", ok: true });
  throw new HttpError(404, "Rota não encontrada");
}

export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    let response;
    try {
      response = await route(request, env, ctx);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(error);
      const status = error instanceof HttpError ? error.status : 500;
      response = json({ error: error instanceof HttpError ? error.message : "Erro interno" }, status);
    }
    if (response.status >= 300 && response.status < 400) return response;
    const out = new Response(response.body, response);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },

  // Rodada diária: newsletter e síntese de artigos com comentários novos desde a última versão.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(newsletterDaily(env));
    const { results } = await env.DB.prepare(
      `SELECT c.thread FROM comments c LEFT JOIN summaries s ON s.thread = c.thread
       WHERE c.status = 'approved' GROUP BY c.thread
       HAVING MAX(c.id) > COALESCE(MAX(s.last_comment_id), 0)`
    ).all();
    for (const r of results) ctx.waitUntil(refreshSummary(env, r.thread, { force: true }));
  },
};
