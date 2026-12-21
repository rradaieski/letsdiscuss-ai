// Login com LinkedIn (OpenID Connect) e sessões.
// O LinkedIn entrega nome, foto e e-mail verificados. Cargo, empresa e endereço do perfil não fazem parte da API aberta.
import { HttpError, allowedOrigins, randomToken, sha256 } from "./util.js";

const SESSION_DAYS = 30;
const STATE_MINUTES = 15;

function callbackUrl(request) {
  return `${new URL(request.url).origin}/auth/callback`;
}

function safeReturn(env, value) {
  try {
    const url = new URL(value);
    if (allowedOrigins(env).includes(url.origin)) {
      url.hash = "";
      return url.toString();
    }
  } catch {
    // cai no padrão abaixo
  }
  return allowedOrigins(env)[0] + "/";
}

export async function startLogin(request, env) {
  const url = new URL(request.url);
  const returnTo = safeReturn(env, url.searchParams.get("return") || "");
  const state = randomToken(24);
  await env.DB.prepare("DELETE FROM oauth_states WHERE created_at < datetime('now', ?)").bind(`-${STATE_MINUTES} minutes`).run();
  await env.DB.prepare("INSERT INTO oauth_states (state, return_to) VALUES (?, ?)").bind(state, returnTo).run();

  if (env.DEV_LOGIN === "true") {
    // Apenas para testes locais (.dev.vars). Nunca ativar em produção.
    return Response.redirect(`${url.origin}/auth/callback?code=dev:${encodeURIComponent(url.searchParams.get("dev_name") || "Pessoa Teste")}&state=${state}`, 302);
  }

  const auth = new URL("https://www.linkedin.com/oauth/v2/authorization");
  auth.searchParams.set("response_type", "code");
  auth.searchParams.set("client_id", env.LINKEDIN_CLIENT_ID);
  auth.searchParams.set("redirect_uri", callbackUrl(request));
  auth.searchParams.set("state", state);
  auth.searchParams.set("scope", "openid profile email");
  return Response.redirect(auth.toString(), 302);
}

async function linkedinProfile(request, env, code) {
  if (env.DEV_LOGIN === "true" && code.startsWith("dev:")) {
    const name = decodeURIComponent(code.slice(4)).slice(0, 80);
    const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@exemplo.dev`;
    return { sub: `dev-${name}`, name, picture: null, email, email_verified: true };
  }
  const tokenRes = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: env.LINKEDIN_CLIENT_ID,
      client_secret: env.LINKEDIN_CLIENT_SECRET,
      redirect_uri: callbackUrl(request),
    }),
  });
  if (!tokenRes.ok) throw new HttpError(502, `LinkedIn recusou o login (${tokenRes.status})`);
  const { access_token } = await tokenRes.json();
  const infoRes = await fetch("https://api.linkedin.com/v2/userinfo", {
    headers: { Authorization: `Bearer ${access_token}` },
  });
  if (!infoRes.ok) throw new HttpError(502, `LinkedIn não retornou o perfil (${infoRes.status})`);
  return infoRes.json();
}

export async function finishLogin(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) {
    // Usuário cancelou no LinkedIn: volta para o site sem sessão.
    return Response.redirect(allowedOrigins(env)[0] + "/", 302);
  }
  const row = await env.DB.prepare(
    "DELETE FROM oauth_states WHERE state = ? AND created_at >= datetime('now', ?) RETURNING return_to"
  ).bind(state, `-${STATE_MINUTES} minutes`).first();
  if (!row) throw new HttpError(400, "Login expirado. Tente de novo.");

  const p = await linkedinProfile(request, env, code);
  if (!p.sub || !p.name) throw new HttpError(502, "Perfil do LinkedIn incompleto");

  const user = await env.DB.prepare(
    `INSERT INTO users (linkedin_sub, name, picture, email, email_verified, consent_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(linkedin_sub) DO UPDATE SET name = excluded.name, picture = excluded.picture,
       email = excluded.email, email_verified = excluded.email_verified, updated_at = datetime('now')
     RETURNING id`
  ).bind(p.sub, p.name, p.picture || null, p.email || null, p.email_verified ? 1 : 0).first();

  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')"),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', ?))")
      .bind(await sha256(token), user.id, `+${SESSION_DAYS} days`),
  ]);
  return Response.redirect(`${row.return_to}#ld_token=${token}`, 302);
}

export async function currentUser(request, env) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer (\S+)$/);
  if (!match) return null;
  const user = await env.DB.prepare(
    `SELECT u.id, u.name, u.picture, u.email, u.email_verified FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')`
  ).bind(await sha256(match[1])).first();
  if (!user) return null;
  user.isAdmin = isAdmin(env, user);
  user.tokenHash = await sha256(match[1]);
  return user;
}

export function isAdmin(env, user) {
  const admins = (env.ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return Boolean(user.email && user.email_verified && admins.includes(user.email.toLowerCase()));
}

export async function requireUser(request, env) {
  const user = await currentUser(request, env);
  if (!user) throw new HttpError(401, "Entre com o LinkedIn para continuar");
  return user;
}

export async function requireAdmin(request, env) {
  const user = await requireUser(request, env);
  if (!user.isAdmin) throw new HttpError(403, "Acesso restrito");
  return user;
}
