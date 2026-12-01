// Diagnóstico pontual: abre somente os menus cujo caminho corresponde ao
// filtro e registra cada requisição disparada (método, endereço sem
// parâmetros e apenas os NOMES dos campos enviados) em requisicoes.json.
// Uso: npm run diagnostico (o caminho do menu é perguntado no terminal)
// A URL, o usuário e a senha são digitados neste terminal; a senha não
// aparece na tela nem é gravada.
const path = require('node:path');
const readline = require('node:readline');
const { main } = require('../varredura-completa');

function ask(question, { hidden = false } = {}) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) rl._writeToOutput = text => { if (text.includes(question)) process.stdout.write(text); };
  return new Promise(resolve => rl.question(question, answer => {
    if (hidden) process.stdout.write('\n');
    rl.close(); resolve(answer.trim());
  }));
}

(async () => {
  const url = await ask('URL do sistema: ');
  if (!/^https?:\/\//i.test(url)) throw new Error('A URL deve começar com http:// ou https://.');
  const user = await ask('Usuário: ');
  const pass = await ask('Senha (não aparece ao digitar): ', { hidden: true });
  // O caminho é digitado aqui, não passado na linha de comando: espaços e ">"
  // seriam interpretados pelo terminal.
  const padrao = 'Administrativo > Portal do Consultor - Empresarial > Venda';
  const digitado = await ask(`Caminho do menu (Enter para "${padrao}"): `);
  if (/^https?:\/\//i.test(digitado)) throw new Error('Isso parece uma URL; informe o caminho do menu.');
  const caminho = (digitado || padrao).replace(/\s+/g, ' ').toLowerCase();
  const root = path.join(require('node:os').homedir(), 'Documents', 'Documentacao-de-Sistemas', 'diagnosticos');
  const result = await main({
    credentials: { SISTEMA_URL: url, SISTEMA_USER: user, SISTEMA_PASS: pass },
    artifactsRoot: root, requestLog: true,
    // Só o item cujo caminho termina exatamente com o que foi digitado.
    menuFilter: label => label.replace(/\s+/g, ' ').toLowerCase().endsWith(caminho),
  });
  console.log(`\nRequisições registradas em: ${path.join(result.out, 'requisicoes.json')}`);
})().catch(error => { console.error('Falha:', error.message); process.exitCode = 1; });
