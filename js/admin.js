// Painel de moderação do letsdiscuss.ai: fila de comentários duvidosos e controle das sínteses.
(function () {
  var DEFAULT_API = "https://letsdiscuss-comments.letsdiscuss-comments.workers.dev";
  var TOKEN_KEY = "ld_token";
  var root = document.getElementById("adm");
  var API = (root.getAttribute("data-api") || (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? "http://127.0.0.1:8787" : DEFAULT_API)).replace(/\/$/, "");
  var tab = "pending";
  var TABS = [["pending", "Para revisar"], ["rejected", "Bloqueados"], ["approved", "Publicados"], ["summaries", "Sínteses"], ["newsletter", "Newsletter"]];
  var LABEL = { respeitoso: "respeitoso", aspero: "áspero", ofensivo: "ofensivo", no_tema: "no tema", tangente: "tangente", fora_do_tema: "fora do tema", spam: "spam" };

  var m = location.hash.match(/ld_token=([A-Za-z0-9_-]+)/);
  if (m) { try { localStorage.setItem(TOKEN_KEY, m[1]); } catch (e) {} history.replaceState(null, "", location.pathname); }
  function token() { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } }

  function api(path, opts) {
    opts = opts || {};
    var headers = { "Content-Type": "application/json" };
    if (token()) headers.Authorization = "Bearer " + token();
    return fetch(API + path, { method: opts.method || "GET", headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || "Erro " + r.status); e.status = r.status; throw e; } return d; }); });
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
  function fmt(s) { return s ? new Date(s.replace(" ", "T") + "Z").toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : ""; }
  function show(nodes) { root.replaceChildren.apply(root, [el("h1", { text: "Moderação" })].concat(nodes.filter(Boolean))); }

  function login(msg) {
    show([el("p", { class: "meta", text: msg }),
      el("a", { class: "btn p", href: API + "/auth/login?return=" + encodeURIComponent(location.origin + location.pathname), text: "Entrar com LinkedIn" })]);
  }

  function tabs(counts) {
    return el("div", { class: "tabs" }, TABS.map(function (t) {
      var n = counts && counts[t[0]] != null ? " (" + counts[t[0]] + ")" : "";
      return el("button", { class: "btn", type: "button", "aria-pressed": String(tab === t[0]), text: t[1] + n, onclick: function () { tab = t[0]; load(); } });
    }));
  }

  function act(path, action) {
    return api(path, { method: "POST", body: { action: action } }).then(load).catch(function (e) { alert(e.message); });
  }

  function commentItem(c) {
    var buttons = [];
    if (c.status !== "approved") buttons.push(el("button", { class: "btn p", type: "button", text: "Aprovar", onclick: function () { act("/api/admin/comments/" + c.id, "approve"); } }));
    if (c.status !== "rejected") buttons.push(el("button", { class: "btn", type: "button", text: "Recusar", onclick: function () { act("/api/admin/comments/" + c.id, "reject"); } }));
    buttons.push(el("button", { class: "btn", type: "button", text: "Excluir", onclick: function () { if (confirm("Excluir este comentário e as respostas a ele?")) act("/api/admin/comments/" + c.id, "delete"); } }));
    return el("div", { class: "item" }, [
      el("div", { class: "h" }, [el("strong", { text: c.name }), el("span", { class: "meta", text: fmt(c.created_at) }),
        el("a", { href: "artigos/" + c.thread + ".html#comentario-" + c.id, text: c.thread }), c.parent_id ? el("span", { class: "meta", text: "resposta" }) : null]),
      el("p", { class: "ld-body", text: c.body }),
      el("p", { class: "ai", text: "IA: " + (c.ai_tone ? LABEL[c.ai_tone] + " · " + LABEL[c.ai_relevance] + " · " : "") + (c.ai_reason || "") }),
      el("div", { class: "acts" }, buttons)
    ]);
  }

  function summaryItem(s) {
    var c = s.content;
    function list(t, items) { return items.length ? el("div", null, [el("strong", { text: t }), el("ul", null, items.map(function (p) { return el("li", { text: p.ponto + (p.autores.length ? " (" + p.autores.join(", ") + ")" : "") }); }))]) : null; }
    return el("div", { class: "item" }, [
      el("div", { class: "h" }, [el("a", { href: "artigos/" + s.thread + ".html#discussao", text: s.thread }),
        el("span", { class: "meta", text: s.comment_count + " comentários · " + fmt(s.updated_at) }),
        s.hidden ? el("span", { class: "ld-badge warn", text: "oculta" }) : null]),
      el("p", { text: c.questao }), list("A favor", c.a_favor), list("Contra", c.contra), list("Em aberto", c.em_aberto),
      el("div", { class: "acts" }, [
        el("button", { class: "btn", type: "button", text: s.hidden ? "Mostrar" : "Ocultar", onclick: function () { act("/api/admin/summaries/" + s.thread, s.hidden ? "show" : "hide"); } }),
        el("button", { class: "btn", type: "button", text: "Gerar de novo", onclick: function () { act("/api/admin/summaries/" + s.thread, "regenerate"); } })
      ])
    ]);
  }

  // Lista os artigos a partir da capa e mostra o que já foi enviado.
  function newsletter(d) {
    return fetch("index.html", { cache: "no-store" }).then(function (r) { return r.text(); }).then(function (html) {
      var doc = new DOMParser().parseFromString(html, "text/html"), slugs = [];
      doc.querySelectorAll('a[href^="artigos/"]').forEach(function (a) {
        var s = a.getAttribute("href").replace(/^artigos\//, "").replace(/\.html.*$/, "");
        if (slugs.indexOf(s) < 0) slugs.push(s);
      });
      var sent = {};
      d.issues.forEach(function (i) { sent[i.slug] = i; });
      var nodes = [tabs(), el("p", { class: "meta", text: d.confirmed + " inscritos confirmados · " + d.pending + " aguardando confirmação" })];
      if (!d.mail_ready) nodes.push(el("p", { class: "meta", text: "O envio de e-mails ainda não foi configurado. As inscrições estão sendo guardadas." }));
      slugs.forEach(function (s) {
        var path = "/api/admin/newsletter/" + s, i = sent[s];
        nodes.push(el("div", { class: "item" }, [
          el("div", { class: "h" }, [el("a", { href: "artigos/" + s + ".html", text: s }), i ? el("span", { class: "meta", text: "enviado a " + i.sent + " · " + fmt(i.created_at) }) : null]),
          d.mail_ready && !i ? el("div", { class: "acts" }, [
            el("button", { class: "btn", type: "button", text: "Enviar teste para mim", onclick: function () {
              api(path, { method: "POST", body: { action: "test" } }).then(function () { alert("Teste enviado."); }).catch(function (e) { alert(e.message); });
            } }),
            el("button", { class: "btn p", type: "button", text: "Enviar aos inscritos", onclick: function () {
              if (confirm("Enviar este artigo a " + d.confirmed + " inscritos? Não é possível desfazer.")) act(path, "send");
            } })
          ]) : null
        ]));
      });
      show(nodes);
    });
  }

  function load() {
    if (!token()) return login("Entre com o LinkedIn do administrador.");
    if (tab === "newsletter") return api("/api/admin/newsletter").then(newsletter).catch(failed);
    var req = tab === "summaries" ? api("/api/admin/summaries") : api("/api/admin/comments?status=" + tab);
    req.then(function (d) {
      var items = tab === "summaries" ? d.summaries.map(summaryItem) : d.comments.map(commentItem);
      show([tabs(d.counts), items.length ? el("div", null, items) : el("p", { class: "empty", text: "Nada aqui." })]);
    }).catch(failed);
  }
  function failed(e) {
    if (e.status === 401) { try { localStorage.removeItem(TOKEN_KEY); } catch (x) {} return login("Sessão expirada. Entre de novo."); }
    if (e.status === 403) return show([el("p", { class: "meta", text: "Esta conta não tem acesso à moderação." })]);
    show([el("p", { class: "meta", text: e.message })]);
  }
  load();
})();
