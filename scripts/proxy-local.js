// Serviço de IA somente neste computador, para testar a geração do manual.
// A chave fica na variável de ambiente deste terminal (ANTHROPIC_API_KEY ou
// GEMINI_API_KEY); o aplicativo recebe apenas o endereço e um código temporário.
const http = require('node:http');
const crypto = require('node:crypto');
const { createHandler, tokenHash, configurationFromEnv } = require('../proxy/server');

const port = Number(process.env.PORT || 8080);
const code = crypto.randomBytes(24).toString('base64url');
const config = { ...configurationFromEnv(), tokenHashes: [tokenHash(code)] };
if (config.provider === 'claude' && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
  console.warn('Aviso: ANTHROPIC_API_KEY não está definida neste terminal; a geração vai falhar sem uma credencial do Claude.');
}

try {
  const server = http.createServer(createHandler(config));
  server.listen(port, '127.0.0.1', () => {
    console.log(`Serviço de IA local pronto (${config.provider}, modelo ${config.model}).`);
    console.log('');
    console.log(`  Endereço do serviço: http://localhost:${port}`);
    console.log(`  Código de acesso:    ${code}`);
    console.log('');
    console.log('O código vale enquanto este terminal estiver aberto. Feche com Ctrl+C.');
  });
} catch (error) {
  console.error(error.message);
  console.error('Defina a chave neste terminal, por exemplo: $env:ANTHROPIC_API_KEY="sua-chave"');
  process.exitCode = 1;
}
