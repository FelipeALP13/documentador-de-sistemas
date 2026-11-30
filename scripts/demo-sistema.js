// Sistema de demonstração local para testar a varredura de ponta a ponta.
// Uso: node scripts/demo-sistema.js [porta]  (usuário: demo / senha: demo123)
const http = require('node:http');

const layout = (title, body) => `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${title} - ERP Demo</title>
<style>body{margin:0;font-family:Segoe UI,Arial;display:flex;min-height:100vh}aside{width:230px;background:#1f2d3d;color:#fff;padding:12px}
aside a,aside button{display:block;color:#cfd8e3;text-decoration:none;padding:6px 8px;background:none;border:0;font:inherit;text-align:left;cursor:pointer;width:100%}
aside ul{list-style:none;margin:0;padding-left:12px}main{flex:1;padding:24px;background:#f5f7fa}table{border-collapse:collapse;width:100%;background:#fff}
td,th{border:1px solid #ddd;padding:6px}.btn{background:#2563eb;color:#fff;border:0;padding:8px 14px;border-radius:4px;cursor:pointer}
.nav-tabs a{display:inline-block;padding:6px 12px;border:1px solid #ccc;margin-right:4px}.nav-tabs a.active{background:#fff;font-weight:bold}
label{display:block;margin:8px 0}</style></head><body>
<aside><nav><strong>ERP Demo</strong><ul>
<li><a href="/dashboard">Painel</a></li>
<li class="grupo"><button type="button" aria-expanded="false" onclick="this.nextElementSibling.hidden=!this.nextElementSibling.hidden">Cadastros</button>
<ul hidden><li><a href="/clientes">Clientes</a></li><li><a href="/produtos">Produtos</a></li></ul></li>
<li class="grupo"><button type="button" aria-expanded="false" onclick="this.nextElementSibling.hidden=!this.nextElementSibling.hidden">Financeiro</button>
<ul hidden><li><a href="/contas">Contas a receber</a></li></ul></li>
<li><a href="/logout">Sair</a></li></ul></nav></aside><main>${body}</main></body></html>`;

const lista = (titulo, cols, rows, novo) => `<h1>${titulo}</h1><p>Consulte e filtre os registros.</p>
<label>Pesquisar <input name="q" placeholder="Nome ou código"></label>
<button class="btn" type="button" onclick="location='${novo}'">Novo</button>
<table><thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

const ficha = titulo => `<h1>${titulo}</h1><div class="nav-tabs"><a href="#" class="active" onclick="tab(event,'Dados gerais')">Dados gerais</a><a href="#" onclick="tab(event,'Endereço')">Endereço</a><a href="#" onclick="tab(event,'Observações')">Observações</a></div>
<form method="post" action="/salvar"><h2 id="sec">Dados gerais</h2><label>Nome <input name="nome"></label><label>Documento <input name="doc"></label>
<label>Situação <select name="sit"><option>Ativo</option><option>Inativo</option></select></label><button class="btn" type="submit">Salvar</button></form>
<script>function tab(e,n){e.preventDefault();document.querySelectorAll('.nav-tabs a').forEach(a=>a.classList.toggle('active',a===e.target));document.getElementById('sec').textContent=n}</script>`;

const pages = {
  '/dashboard': ['Painel', '<h1>Painel</h1><p>Resumo do dia: 12 pedidos, R$ 8.430,00 faturados.</p>'],
  '/clientes': ['Clientes', lista('Clientes', ['Código', 'Nome', 'Cidade'], [['1', 'Empresa Alfa', 'São Paulo'], ['2', 'Beta Ltda', 'Curitiba']], '/clientes/novo')],
  '/clientes/novo': ['Novo cliente', ficha('Novo cliente')],
  '/produtos': ['Produtos', lista('Produtos', ['SKU', 'Descrição', 'Preço'], [['A-10', 'Parafuso', 'R$ 0,50'], ['B-20', 'Porca', 'R$ 0,30']], '/produtos/novo')],
  '/produtos/novo': ['Novo produto', ficha('Novo produto')],
  '/contas': ['Contas a receber', lista('Contas a receber', ['Título', 'Vencimento', 'Valor'], [['T-1', '10/12/2026', 'R$ 1.000,00']], '/contas/novo')],
  '/contas/novo': ['Nova conta', ficha('Nova conta a receber')],
};

function server() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const logged = /sessao=ok/.test(req.headers.cookie || '');
    if (url.pathname === '/login' && req.method === 'POST') {
      let body = ''; req.on('data', c => body += c); req.on('end', () => {
        const p = new URLSearchParams(body);
        if (p.get('usuario') === 'demo' && p.get('senha') === 'demo123') { res.writeHead(302, { 'Set-Cookie': 'sessao=ok; Path=/', Location: '/dashboard' }); res.end(); }
        else res.end('<form method="post" action="/login"><div role="alert">Usuário ou senha inválidos</div><input name="usuario"><input type="password" name="senha"><button type="submit">Entrar</button></form>');
      });
      return;
    }
    if (!logged || url.pathname === '/' || url.pathname === '/login') {
      if (logged) { res.writeHead(302, { Location: '/dashboard' }); return res.end(); }
      return res.end('<!doctype html><title>Entrar</title><h1>ERP Demo</h1><form method="post" action="/login"><label>Usuário <input name="usuario"></label><label>Senha <input type="password" name="senha"></label><button type="submit">Entrar</button></form>');
    }
    const page = pages[url.pathname];
    if (!page) { res.statusCode = 404; return res.end(layout('Não encontrado', '<h1>Página não encontrada</h1>')); }
    res.end(layout(page[0], page[1]));
  });
}

if (require.main === module) {
  const port = Number(process.argv[2] || 4173);
  server().listen(port, '127.0.0.1', () => console.log(`Sistema demo em http://127.0.0.1:${port} (demo / demo123)`));
}
module.exports = { server };
