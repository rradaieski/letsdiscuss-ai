# Gera artigos/<slug>.html a partir de um arquivo de conteúdo (cabeçalho "chave: valor", linha "---", corpo HTML).
# O modelo é a página artigos/data-center-nao-e-vilao.html, então a tag GA4 (js/consent.js) e o rodapé são herdados.
# Uso: python3 tools/build_article.py conteudo.txt
import re,sys,pathlib
R=pathlib.Path(__file__).resolve().parent.parent
tpl=(R/'artigos/data-center-nao-e-vilao.html').read_text()
head=tpl.split('<title>')[0]
css=tpl[tpl.index('<style>'):tpl.index('</style>')+8]
hdr=tpl[tpl.index('<header>'):tpl.index('</header>')+9]
ftr=tpl[tpl.index('<footer>'):]
def page(slug,title,desc,tag,date,mins,alt,body,li=None):
    # "li" é opcional: só para artigos que saíram primeiro no LinkedIn
    orig=f'<p class="cap">Publicado originalmente no <a href="{li}" target="_blank" rel="noopener" style="color:var(--acc)">LinkedIn</a>.</p>\n' if li else ''
    return f'''{head}<title>{title} · letsdiscuss.ai</title>
<meta name="claude:search" content="Artigo de opinião em português sobre operação de data centers e infraestrutura crítica: {desc} Página de leitura em fundo escuro com imagem de capa. Formato de post de blog ou artigo de revista.">
<meta name="description" content="{desc}">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:image" content="https://letsdiscuss.ai/img/{slug}.jpg">
<meta property="og:type" content="article">
<script src="../js/consent.js"></script>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">
<link rel="stylesheet" href="../style.css">
{css}
</head>
<body>
{hdr}

<main>
<div class="top"><div class="w">
  <a class="back" href="../#artigos">← Todos os artigos</a><br>
  <span class="tag">{tag}</span>
  <h1>{title}</h1>
  <div class="row"><span class="meta">Por Rodrigo Radaieski, CTO &amp; Customer Excellence da Ascenty · {date} · {mins} min de leitura</span></div>
</div></div>

<div class="cover"><img src="../img/{slug}.jpg" width="1280" height="720" alt="{alt}"></div>

<article class="body">
{body}
{orig}</article>
<section id="discussao" data-slug="{slug}"></section>
<script src="../js/comments.js" defer></script>
</main>

{ftr}'''
for f in sys.argv[1:]:
    t=pathlib.Path(f).read_text()
    meta,body=t.split('\n---\n',1)
    m=dict(l.split(': ',1) for l in meta.strip().splitlines())
    words=len(re.sub('<[^>]+>',' ',body.split('<div class="src">')[0]).split())
    out=page(m['slug'],m['title'],m['desc'],m['tag'],m['date'],max(1,round(words/200)),m['alt'],body.strip(),m.get('li'))
    (R/'artigos'/(m['slug']+'.html')).write_text(out)
    print(m['slug'],words)
