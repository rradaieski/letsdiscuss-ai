// Newsletter do letsdiscuss.ai: formulário da capa e página de confirmação/cancelamento (newsletter.html).
(function () {
  var API = "https://letsdiscuss-comments.letsdiscuss-comments.workers.dev";
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) API = "http://127.0.0.1:8787";

  function post(path, body) {
    return fetch(API + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .catch(function () { throw new Error("Sem conexão. Tente de novo."); })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok) throw new Error(d.error || "Não foi possível concluir. Tente de novo.");
        });
      });
  }

  var form = document.getElementById("nf");
  if (form) form.addEventListener("submit", function (e) {
    e.preventDefault();
    var out = document.getElementById("ok"), btn = form.querySelector("button");
    btn.disabled = true;
    out.textContent = "Enviando...";
    post("/api/newsletter/subscribe", { email: form.elements.email.value, site: form.elements.site.value }).then(function () {
      form.reset();
      out.textContent = "Recebemos o seu pedido. Você vai receber um e-mail para confirmar a inscrição. Se já estiver inscrito, não precisa fazer nada.";
    }).catch(function (err) { out.textContent = err.message; }).then(function () { btn.disabled = false; });
  });

  var page = document.getElementById("nl-page");
  if (!page) return;
  var m = location.hash.match(/^#(confirmar|cancelar)=([A-Za-z0-9_-]+)$/);
  var title = page.querySelector("h1"), text = page.querySelector("p"), button = page.querySelector("button");
  function show(t, p) { title.textContent = t; text.textContent = p; button.hidden = true; }
  if (!m) return show("Link inválido", "Abra o link completo que enviamos por e-mail.");
  var leaving = m[1] === "cancelar";
  title.textContent = leaving ? "Cancelar inscrição" : "Confirmar inscrição";
  text.textContent = leaving ? "Você vai deixar de receber os avisos de novos artigos, e o seu e-mail será apagado da lista." : "Clique para receber um aviso por e-mail quando um novo artigo for publicado.";
  button.textContent = leaving ? "Cancelar inscrição" : "Confirmar inscrição";
  button.hidden = false;
  button.addEventListener("click", function () {
    button.disabled = true;
    post("/api/newsletter/" + (leaving ? "unsubscribe" : "confirm"), { token: m[2] }).then(function () {
      if (leaving) show("Inscrição cancelada", "O seu e-mail foi apagado da lista.");
      else show("Inscrição confirmada", "Você vai receber um aviso quando o próximo artigo for publicado.");
    }).catch(function (err) { text.textContent = err.message; button.disabled = false; });
  });
})();
