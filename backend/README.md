# Backend da discussão do letsdiscuss.ai

Cloudflare Worker + banco D1. Faz o login com LinkedIn (OpenID Connect), guarda os comentários, chama a API Claude (modelo `claude-haiku-5-5`) para moderar cada comentário e para escrever a síntese do debate.

O site continua estático no GitHub Pages. Nos artigos, `js/comments.js` monta a área de discussão; `admin.html` + `js/admin.js` são o painel de moderação.

## Como funciona

- **Login:** `/auth/login` leva ao LinkedIn; na volta, o Worker cria uma sessão de 30 dias e devolve o token ao site pelo fragmento `#ld_token=`. O LinkedIn entrega só nome, foto e e-mail.
- **Moderação:** cada comentário recebe tom e relevância da IA. Aprova na hora só se for respeitoso e no tema; bloqueia só spam ou ofensa clara; o resto vai para a fila "Para revisar" do `/admin.html`. Se a IA falhar, o comentário vai para a fila.
- **Síntese:** refeita a cada 5 comentários aprovados (`SUMMARY_EVERY`), a partir de 3 comentários (`SUMMARY_MIN_COMMENTS`), e numa rodada diária às 9h UTC para artigos com comentários novos. O admin pode ocultar ou gerar de novo.
- **Administrador:** quem entra com um e-mail listado em `ADMIN_EMAILS` (e verificado pelo LinkedIn).
- **LGPD:** `DELETE /api/me` apaga a conta, as sessões e todos os comentários da pessoa.

## Newsletter

- O formulário da capa chama `POST /api/newsletter/subscribe`. O endereço fica em `subscribers` como `pending` até a pessoa confirmar em `/newsletter.html`. Cancelar apaga o registro.
- O envio usa o Resend: domínio letsdiscuss.ai verificado lá e o segredo `RESEND_API_KEY` no Worker. Sem o segredo, as inscrições são guardadas; as confirmações saem na rodada diária (9h UTC) depois que ele existir.
- Cada artigo é enviado pela aba "Newsletter" do `/admin.html`, uma única vez. Acima do limite diário (`NEWSLETTER_DAILY_LIMIT`, 100 no plano gratuito), o restante sai nas rodadas diárias seguintes.

## Publicar

```bash
cd backend
npm install
npx wrangler login                       # ou CLOUDFLARE_API_TOKEN no ambiente
npx wrangler d1 create letsdiscuss       # copie o database_id para o wrangler.toml
npm run db:init:remote
npx wrangler secret put LINKEDIN_CLIENT_ID
npx wrangler secret put LINKEDIN_CLIENT_SECRET
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put ADMIN_EMAILS     # e-mail da conta LinkedIn do administrador
npm run deploy                           # mostra a URL *.workers.dev
```

Depois:

1. No app do LinkedIn Developers, em Auth, adicione a URL de retorno `https://<worker>.workers.dev/auth/callback`.
2. Troque `DEFAULT_API` em `js/comments.js` e `js/admin.js` pela URL do Worker.

Aviso por e-mail (opcional): `RESEND_API_KEY`, `NOTIFY_TO`, `NOTIFY_FROM` como segredos.

## Testar localmente

Crie `backend/.dev.vars` (não vai para o Git):

```
DEV_LOGIN=true
SITE_ORIGINS=http://localhost:8080
ARTICLES_BASE_URL=http://localhost:8080/artigos/
ADMIN_EMAILS=rodrigo.teste@exemplo.dev
```

`DEV_LOGIN=true` troca o LinkedIn por um login falso (`/auth/login?dev_name=Rodrigo%20Teste`). Nunca use em produção. Sem `ANTHROPIC_API_KEY`, todo comentário vai para a fila de revisão.

```bash
npm run db:init:local
npm run dev                               # http://127.0.0.1:8787
```
