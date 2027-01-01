// Newsletter: inscrição com dupla confirmação, cancelamento e aviso de artigo novo via Resend.
import { requireAdmin } from "./auth.js";
import { HttpError, allowedOrigins, json, randomToken, readJson } from "./util.js";

const EMAIL_RE = /^[^\s@<>"(),:;\\[\]]+@[^\s@<>"(),:;\\[\]]+\.[^\s@<>"(),:;\\[\]]{2,}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const BATCH = 50;
const CONFIRM_RETRY_HOURS = 1;
const PENDING_DAYS = 30;
const CONFIRM_RESERVE = 10; // parte da cota diária guardada para confirmações

const site = (env) => allowedOrigins(env)[0];
const mailReady = (env) => Boolean(env.RESEND_API_KEY && env.NEWSLETTER_FROM);
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------- E-mails ----------

function layout(title, paragraphs, button, footer) {
  return `<!DOCTYPE html><html lang="pt-BR"><body style="margin:0;padding:24px;background:#f4f6f8;font-family:Arial,sans-serif;color:#1b2430">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:32px">
<p style="font-weight:700;margin:0 0 24px">letsdiscuss.ai</p>
<h1 style="font-size:22px;line-height:1.3;margin:0 0 16px">${esc(title)}</h1>
${paragraphs.map((p) => `<p style="font-size:16px;line-height:1.6">${esc(p)}</p>`).join("\n")}
<p style="margin:28px 0"><a href="${esc(button.url)}" style="background:#13c8f5;color:#04131a;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:8px;display:inline-block">${esc(button.label)}</a></p>
<p style="font-size:13px;line-height:1.5;color:#5b6673">${footer}</p>
</div></body></html>`;
}

function confirmationEmail(env, sub) {
  const url = `${site(env)}/newsletter.html#confirmar=${sub.token}`;
  const intro = "Recebemos um pedido de inscrição deste e-mail na newsletter do letsdiscuss.ai. Confirme para receber um aviso quando um novo artigo for publicado.";
  const footer = "Se você não fez este pedido, ignore este e-mail. Sem a confirmação, não enviamos mais nada.";
  return {
    from: env.NEWSLETTER_FROM,
    to: [sub.email],
    subject: "Confirme sua inscrição no letsdiscuss.ai",
    text: `${intro}\n\nConfirmar inscrição: ${url}\n\n${footer}`,
    html: layout("Confirme sua inscrição", [intro], { url, label: "Confirmar inscrição" }, footer),
  };
}

function articleEmail(env, issue, sub, workerOrigin) {
  const url = `${site(env)}/artigos/${issue.slug}.html`;
  const leave = `${site(env)}/newsletter.html#cancelar=${sub.token}`;
  const why = "Você recebe este e-mail porque se inscreveu na newsletter do letsdiscuss.ai.";
  return {
    from: env.NEWSLETTER_FROM,
    to: [sub.email],
    subject: issue.title,
    text: `${issue.title}\n\n${issue.description}\n\nLer artigo: ${url}\n\n${why}\nCancelar inscrição: ${leave}`,
    html: layout(issue.title, [issue.description], { url, label: "Ler artigo" }, `${why} <a href="${esc(leave)}" style="color:#5b6673">Cancelar inscrição</a>`),
    headers: {
      "List-Unsubscribe": `<${workerOrigin}/api/newsletter/unsubscribe?token=${sub.token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

async function sendBatch(env, emails) {
  const res = await fetch(`${env.RESEND_API_URL || "https://api.resend.com"}/emails/batch`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(emails),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

// Quantos e-mails ainda cabem na cota de hoje (plano gratuito do Resend: 100 por dia).
async function quotaLeft(env) {
  const used = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM newsletter_deliveries WHERE sent_at >= date('now'))
          + (SELECT COUNT(*) FROM subscribers WHERE confirm_sent_at >= date('now')) AS n`
  ).first();
  return Math.max(0, Number(env.NEWSLETTER_DAILY_LIMIT || 100) - used.n);
}

const marks = (list) => list.map(() => "?").join(",");

// ---------- Filas ----------

// Envia o link de confirmação a quem ainda não recebeu. Marca antes de enviar e desfaz se falhar.
async function sendConfirmations(env, onlyId = null) {
  if (!mailReady(env)) return;
  const room = Math.min(BATCH, await quotaLeft(env));
  if (!room) return;
  const { results } = await env.DB.prepare(
    `UPDATE subscribers SET confirm_sent_at = datetime('now') WHERE id IN (
       SELECT id FROM subscribers WHERE status = 'pending' AND confirm_sent_at IS NULL AND (?1 IS NULL OR id = ?1)
       ORDER BY id LIMIT ?2) RETURNING id, email, token`
  ).bind(onlyId, room).all();
  if (!results.length) return;
  try {
    await sendBatch(env, results.map((s) => confirmationEmail(env, s)));
  } catch (error) {
    console.error("newsletter confirm failed", error);
    await env.DB.prepare(`UPDATE subscribers SET confirm_sent_at = NULL WHERE id IN (${marks(results)})`)
      .bind(...results.map((s) => s.id)).run();
  }
}

// Envia um artigo aos confirmados que ainda não o receberam, até o limite do dia.
async function sendIssue(env, issue) {
  if (!mailReady(env)) return;
  for (;;) {
    const room = Math.min(BATCH, (await quotaLeft(env)) - CONFIRM_RESERVE);
    if (room <= 0) return;
    const { results: claimed } = await env.DB.prepare(
      `INSERT OR IGNORE INTO newsletter_deliveries (slug, subscriber_id)
       SELECT ?1, s.id FROM subscribers s
       WHERE s.status = 'confirmed' AND s.confirmed_at <= ?2
         AND NOT EXISTS (SELECT 1 FROM newsletter_deliveries d WHERE d.slug = ?1 AND d.subscriber_id = s.id)
       ORDER BY s.id LIMIT ?3 RETURNING subscriber_id`
    ).bind(issue.slug, issue.created_at, room).all();
    if (!claimed.length) return;
    const ids = claimed.map((c) => c.subscriber_id);
    try {
      const { results: subs } = await env.DB.prepare(`SELECT id, email, token FROM subscribers WHERE id IN (${marks(ids)})`).bind(...ids).all();
      if (subs.length) await sendBatch(env, subs.map((s) => articleEmail(env, issue, s, env.WORKER_ORIGIN)));
    } catch (error) {
      console.error("newsletter issue failed", error);
      await env.DB.prepare(`DELETE FROM newsletter_deliveries WHERE slug = ? AND subscriber_id IN (${marks(ids)})`).bind(issue.slug, ...ids).run();
      return;
    }
  }
}

// Rodada diária: limpa pedidos não confirmados, envia confirmações e continua envios que passaram da cota.
export async function newsletterDaily(env) {
  await env.DB.prepare("DELETE FROM subscribers WHERE status = 'pending' AND confirm_sent_at < datetime('now', ?)")
    .bind(`-${PENDING_DAYS} days`).run();
  await sendConfirmations(env);
  const { results } = await env.DB.prepare(
    "SELECT * FROM newsletter_issues WHERE created_at > datetime('now', '-14 days') ORDER BY created_at"
  ).all();
  for (const issue of results) await sendIssue(env, issue);
}

// ---------- Rotas ----------

async function subscribe(request, env, ctx) {
  const input = await readJson(request);
  const ok = json({ ok: true }, 202); // mesma resposta sempre, para não revelar quem já é inscrito
  if (input.site) return ok; // campo invisível: só robôs preenchem
  const email = String(input.email || "").trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, "Confira o e-mail digitado.");
  if (env.NEWSLETTER_RATE) {
    const { success } = await env.NEWSLETTER_RATE.limit({ key: request.headers.get("CF-Connecting-IP") || "local" });
    if (!success) throw new HttpError(429, "Muitas tentativas. Tente de novo em um minuto.");
  }
  const row = await env.DB.prepare(
    `INSERT INTO subscribers (email, token) VALUES (?, ?)
     ON CONFLICT(email) DO UPDATE SET confirm_sent_at = NULL
       WHERE status = 'pending' AND confirm_sent_at < datetime('now', ?)
     RETURNING id`
  ).bind(email, randomToken(), `-${CONFIRM_RETRY_HOURS} hours`).first();
  if (row) ctx.waitUntil(sendConfirmations(env, row.id));
  return ok;
}

async function confirm(request, env) {
  const token = String((await readJson(request)).token || "");
  const row = TOKEN_RE.test(token) && await env.DB.prepare(
    "UPDATE subscribers SET status = 'confirmed', confirmed_at = COALESCE(confirmed_at, datetime('now')) WHERE token = ? RETURNING id"
  ).bind(token).first();
  if (!row) throw new HttpError(404, "Este link não vale mais. Faça a inscrição de novo.");
  return json({ ok: true });
}

// Aceita o botão da página (JSON) e o cancelamento em um clique dos clientes de e-mail (token na URL).
async function unsubscribe(request, env) {
  const token = new URL(request.url).searchParams.get("token") || String((await readJson(request)).token || "");
  if (TOKEN_RE.test(token)) {
    await env.DB.prepare("DELETE FROM subscribers WHERE token = ?").bind(token).run();
  }
  return json({ ok: true });
}

async function adminOverview(request, env) {
  await requireAdmin(request, env);
  const counts = await env.DB.prepare(
    "SELECT COALESCE(SUM(status = 'confirmed'), 0) AS confirmed, COALESCE(SUM(status = 'pending'), 0) AS pending FROM subscribers"
  ).first();
  const { results } = await env.DB.prepare(
    `SELECT i.slug, i.title, i.created_at, (SELECT COUNT(*) FROM newsletter_deliveries d WHERE d.slug = i.slug) AS sent
     FROM newsletter_issues i ORDER BY i.created_at DESC`
  ).all();
  return json({ ...counts, issues: results, mail_ready: mailReady(env) });
}

async function adminSend(request, env, ctx, slug, getArticle) {
  const user = await requireAdmin(request, env);
  const { action } = await readJson(request);
  if (action !== "test" && action !== "send") throw new HttpError(400, "Ação inválida");
  if (!mailReady(env)) throw new HttpError(409, "O envio de e-mails ainda não foi configurado.");
  const article = await getArticle(env, slug);
  if (action === "test") {
    const sub = { email: user.email, token: "teste" };
    try {
      await sendBatch(env, [articleEmail(env, article, sub, env.WORKER_ORIGIN)]);
    } catch (error) {
      throw new HttpError(502, String(error.message));
    }
    return json({ ok: true });
  }
  const issue = await env.DB.prepare(
    "INSERT OR IGNORE INTO newsletter_issues (slug, title, description) VALUES (?, ?, ?) RETURNING *"
  ).bind(slug, article.title, article.description).first();
  if (!issue) throw new HttpError(409, "Este artigo já foi enviado.");
  ctx.waitUntil(sendIssue(env, issue));
  return json({ ok: true });
}

// Devolve null quando a rota não é da newsletter.
export function newsletterRoute(request, env, ctx, { method, path, getArticle }) {
  let m;
  if (method === "POST" && path === "/api/newsletter/subscribe") return subscribe(request, env, ctx);
  if (method === "POST" && path === "/api/newsletter/confirm") return confirm(request, env);
  if (method === "POST" && path === "/api/newsletter/unsubscribe") return unsubscribe(request, env);
  if (method === "GET" && path === "/api/admin/newsletter") return adminOverview(request, env);
  if ((m = path.match(/^\/api\/admin\/newsletter\/([^/]+)$/)) && method === "POST") return adminSend(request, env, ctx, m[1], getArticle);
  return null;
}
