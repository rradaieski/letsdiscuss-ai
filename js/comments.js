// Discussão dos artigos do letsdiscuss.ai: login com LinkedIn, comentários moderados por IA e síntese do debate.
// Uso: <section id="discussao" data-slug="slug-do-artigo"></section> + <script src="../js/comments.js" defer></script>
(function () {
  var DEFAULT_API = "https://letsdiscuss-comments.letsdiscuss-comments.workers.dev";
  var TOKEN_KEY = "ld_token";
  var root = document.getElementById("discussao");
  if (!root) return;
  var API = (root.getAttribute("data-api") || DEFAULT_API).replace(/\/$/, "");
  var slug = root.getAttribute("data-slug");
  var state = { me: null, comments: [], summary: null, replyTo: null, notice: null };

  // Recebe o token após o login no LinkedIn e limpa o endereço.
  var m = location.hash.match(/ld_token=([A-Za-z0-9_-]+)/);
  if (m) {
    try { localStorage.setItem(TOKEN_KEY, m[1]); } catch (e) {}
    history.replaceState(null, "", location.pathname + location.search + "#discussao");
  }
  function token() { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } }

  function api(path, opts) {
    opts = opts || {};
    var headers = { "Content-Type": "application/json" };
    var t = token();
    if (t) headers.Authorization = "Bearer " + t;
    return fetch(API + path, { method: opts.method || "GET", headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (r.status === 401 && t) { try { localStorage.removeItem(TOKEN_KEY); } catch (e) {} state.me = null; }
          if (!r.ok) throw new Error(data.error || "Erro " + r.status);
          return data;
        });
      });
  }

  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === "text") n.textContent = attrs[k];
      else if (k === "class") n.className = attrs[k];
      else if (k.indexOf("on") === 0) n.addEventListener(k.slice(2), attrs[k]);
      else n.setAttribute(k, attrs[k]);
    }
    (children || []).forEach(function (c) { if (c) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }

  function initials(name) {
    return name.split(/\s+/).filter(Boolean).slice(0, 2).map(function (p) { return p[0]; }).join("").toUpperCase();
  }
  function avatar(author) {
    var fallback = el("span", { class: "ld-av", "aria-hidden": "true", text: initials(author.name) });
    if (!author.picture) return fallback;
    var img = el("img", { class: "ld-av", src: author.picture, alt: "", width: "40", height: "40", referrerpolicy: "no-referrer", loading: "lazy" });
    img.addEventListener("error", function () { img.replaceWith(fallback); });
    return img;
  }
  function fmtDate(s) {
    var d = new Date(s.replace(" ", "T") + "Z");
    return d.toLocaleDateString("pt-BR", { day: "numeric", month: "short", year: "numeric" });
  }

  function loginUrl() {
    return API + "/auth/login?return=" + encodeURIComponent(location.origin + location.pathname);
  }

  function renderSummary() {
    var s = state.summary;
    if (!s) return null;
    function list(title, items, cls) {
      if (!items.length) return null;
      return el("div", { class: "ld-col " + cls }, [
        el("h4", { text: title }),
        el("ul", null, items.map(function (p) {
          return el("li", null, [p.ponto, p.autores.length ? el("span", { class: "ld-by", text: " (" + p.autores.join(", ") + ")" }) : null]);
        }))
      ]);
    }
    return el("div", { class: "ld-sum" }, [
      el("div", { class: "ld-sum-h" }, [
        el("strong", { text: "Síntese do debate" }),
        el("span", { class: "ld-badge", text: "gerada por IA" }),
        el("span", { class: "meta", text: "a partir de " + s.comment_count + " comentários · " + fmtDate(s.updated_at) })
      ]),
      el("p", { class: "ld-q", text: s.questao }),
      el("div", { class: "ld-cols" }, [
        list("A favor", s.a_favor, "fav"),
        list("Contra", s.contra, "con"),
        list("Em aberto", s.em_aberto, "abe")
      ])
    ]);
  }

  function renderForm(parentId) {
    var ta = el("textarea", { maxlength: "3000", rows: parentId ? "3" : "4", placeholder: parentId ? "Sua resposta" : "Sua opinião sobre o artigo", "aria-label": parentId ? "Sua resposta" : "Seu comentário" });
    var btn = el("button", { class: "btn p", type: "submit", text: parentId ? "Responder" : "Publicar" });
    var form = el("form", { class: "ld-form" }, [ta, el("div", { class: "ld-actions" }, [
      el("span", { class: "meta", text: "Comentários passam por moderação automática." }),
      parentId ? el("button", { class: "btn", type: "button", text: "Cancelar", onclick: function () { state.replyTo = null; render(); } }) : null,
      btn
    ])]);
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var body = ta.value.trim();
      if (body.length < 2) { ta.focus(); return; }
      btn.disabled = true; btn.textContent = "Enviando...";
      api("/api/threads/" + slug + "/comments", { method: "POST", body: { body: body, parent_id: parentId || undefined } })
        .then(function (r) {
          state.replyTo = null;
          state.notice = r.status === "approved" ? null
            : r.status === "pending" ? "Seu comentário foi recebido e será publicado após revisão."
            : "Seu comentário não foi publicado por não seguir as regras de convivência do site.";
          return load();
        })
        .catch(function (e) { btn.disabled = false; btn.textContent = parentId ? "Responder" : "Publicar"; alertBox(form, e.message); });
    });
    setTimeout(function () { if (parentId) ta.focus(); }, 0);
    return form;
  }

  function alertBox(where, msg) {
    var old = where.querySelector(".ld-err");
    if (old) old.remove();
    where.appendChild(el("p", { class: "ld-err", role: "alert", text: msg }));
  }

  function renderComment(c, replies) {
    var children = [
      avatar(c.author),
      el("div", { class: "ld-c-main" }, [
        el("div", { class: "ld-c-h" }, [
          el("strong", { text: c.author.name }),
          el("span", { class: "meta", text: fmtDate(c.created_at) }),
          c.pending ? el("span", { class: "ld-badge warn", text: "aguardando revisão" }) : null
        ]),
        el("p", { class: "ld-body", text: c.body }),
        (!c.pending && !c.parent_id && state.me) ? el("button", { class: "ld-link", type: "button", text: "Responder", onclick: function () { state.replyTo = c.id; render(); } }) : null,
        state.replyTo === c.id ? renderForm(c.id) : null,
        replies.length ? el("div", { class: "ld-replies" }, replies.map(function (r) { return renderComment(r, []); })) : null
      ])
    ];
    return el("article", { class: "ld-c", id: "comentario-" + c.id }, children);
  }

  function render() {
    var top = state.comments.filter(function (c) { return !c.parent_id; });
    var approved = state.comments.filter(function (c) { return !c.pending; }).length;
    var account;
    if (state.me) {
      account = el("div", { class: "ld-me" }, [
        avatar(state.me), el("span", null, ["Comentando como ", el("strong", { text: state.me.name })]),
        el("button", { class: "ld-link", type: "button", text: "Sair", onclick: function () {
          api("/api/logout", { method: "POST" }).finally(function () { try { localStorage.removeItem(TOKEN_KEY); } catch (e) {} state.me = null; render(); });
        } }),
        el("button", { class: "ld-link", type: "button", text: "Excluir minha conta", onclick: function () {
          if (!confirm("Excluir sua conta e todos os seus comentários no letsdiscuss.ai? Esta ação não pode ser desfeita.")) return;
          api("/api/me", { method: "DELETE" }).then(function () { try { localStorage.removeItem(TOKEN_KEY); } catch (e) {} state.me = null; return load(); });
        } })
      ]);
    } else {
      account = el("div", { class: "ld-login" }, [
        el("a", { class: "btn p", href: loginUrl(), text: "Entrar com LinkedIn para comentar" }),
        el("p", { class: "meta" }, ["Seu nome e sua foto do LinkedIn aparecem nos seus comentários. Ao entrar, você concorda com a ",
          el("a", { href: "../privacidade.html", text: "política de privacidade" }), "."])
      ]);
    }
    var nodes = [
      el("h2", { text: "Discussão" + (approved ? " (" + approved + ")" : "") }),
      renderSummary(),
      account,
      state.notice ? el("p", { class: "ld-notice", role: "status", text: state.notice }) : null,
      state.me && !state.replyTo ? renderForm(null) : null,
      top.length ? el("div", { class: "ld-list" }, top.map(function (c) {
        return renderComment(c, state.comments.filter(function (r) { return r.parent_id === c.id; }));
      })) : el("p", { class: "meta", text: "Ainda não há comentários. Comece o debate." })
    ];
    root.replaceChildren.apply(root, nodes.filter(Boolean));
  }

  function load() {
    return Promise.all([
      token() ? api("/api/me").catch(function () { return { user: null }; }) : Promise.resolve({ user: null }),
      api("/api/threads/" + slug)
    ]).then(function (r) {
      state.me = r[0].user;
      state.comments = r[1].comments;
      state.summary = r[1].summary;
      render();
    }).catch(function (e) {
      if (window.console) console.error("discussao:", e);
      root.replaceChildren(el("h2", { text: "Discussão" }), el("p", { class: "meta", text: "Não foi possível carregar a discussão agora." }));
    });
  }

  root.replaceChildren(el("h2", { text: "Discussão" }), el("p", { class: "meta", text: "Carregando..." }));
  load();
})();
