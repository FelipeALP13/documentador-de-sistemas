# Documentador de Sistemas

Aplicativo pessoal para mapear sistemas web e gerar documentação a partir das telas capturadas. Informe a URL, o usuário ou e-mail e a senha. A automação identifica formulários de acesso, menus, submenus, frames, links internos, abas e telas de criação.

## Modo somente leitura

A varredura abre telas e formulários **Novo/Nova, Adicionar, Cadastrar e Incluir**, mas não preenche campos nem aciona controles de salvar, excluir, enviar, publicar, aprovar, pagar ou confirmar. Depois do login, qualquer requisição com método de escrita é bloqueada. Endereços `GET` que indicam ações destrutivas também são bloqueados, e service workers ficam desativados durante a varredura para que não contornem essa proteção.

## Compatibilidade

- login com usuário ou e-mail e senha na mesma página;
- login em duas etapas, com usuário/e-mail antes da senha;
- interfaces modernas, aplicações de página única e sistemas JSP legados;
- frames e iframes aninhados;
- menus por clique ou hover;
- abas ARIA, Bootstrap e JSP;
- links internos seguros e formulários de criação;
- diagnóstico de URL, título, frames, seletores e falhas HTTP sem valores de credenciais.
- reautenticação automática quando a sessão expira durante varreduras longas;
- erros JavaScript e respostas HTTP do sistema registrados como avisos, sem interromper os demais menus.

CAPTCHA, MFA, páginas sem permissão e respostas HTTP de erro exigem intervenção ou correção no sistema de origem. O aplicativo registra esses casos e continua quando for seguro.

## Executar

```powershell
npm install
npm test
npm run desktop:start
```

Para gerar o portátil:

```powershell
npm run desktop:build
```

O arquivo é criado em `dist/Documentador-de-Sistemas-<versão>-portable.exe`.

O botão **Conferir imagens** valida localmente o formato e o limite de 6 MB de cada captura da execução mais recente. Ele não chama o Gemini nem escreve o manual. Depois da conferência, informe o endereço do proxy e o código de acesso e use **Gerar ou retomar manual**.

## Manual gerado

A geração usa o `scan-manifest.json` da varredura para montar o manual na mesma ordem e hierarquia dos menus (módulo → submódulo → tela → formulário Novo → abas). Cada tela recebe o caminho no menu, a captura e uma descrição padronizada: objetivo, como acessar, tabela de campos, ações disponíveis, passo a passo e observações.

Na pasta da execução são criados:

- `MANUAL_FINAL.md` — Markdown com sumário e imagens relativas;
- `MANUAL_FINAL.html` — versão para leitura; abra no navegador e use **Imprimir → Salvar como PDF** para entregar o documento (cada módulo começa em uma nova página);
- `manual-progresso.json` — progresso por imagem, que permite retomar a geração sem refazer telas já descritas.

Revise o manual antes de entregá-lo: a IA descreve apenas o que aparece na captura e pode errar nomes de campos ou o propósito de telas pouco claras.

## Testar com o sistema de demonstração

```powershell
npm run demo
```

Abre um ERP fictício em `http://127.0.0.1:4173` (usuário `demo`, senha `demo123`) com menus agrupados, listas, formulários Novo e abas, útil para conferir a varredura antes de usar o sistema real.

## Proxy Gemini

A chave Gemini permanece somente no serviço proxy e nunca é incorporada ao executável. Consulte [proxy/README.md](proxy/README.md) para configurar o serviço e fornecer ao aplicativo apenas o endereço HTTPS e um código de acesso.

### Claude ou Gemini

O serviço usa o **Claude** (modelo `claude-opus-5-5`) quando `ANTHROPIC_API_KEY` está definida, ou quando `DOCUMENTADOR_IA=claude`; caso contrário usa o Gemini. Outro modelo do Claude pode ser escolhido com `CLAUDE_MODEL`.

### Testar no seu computador, sem Cloud Run

Em um terminal, defina a chave e inicie o serviço local:

```powershell
$env:ANTHROPIC_API_KEY="sua-chave"
```

```powershell
npm run proxy:local
```

O terminal mostra o **endereço** (`http://localhost:8080`) e um **código de acesso** temporário. Informe os dois na seção 3 do aplicativo e clique em **Gerar ou retomar manual**. A chave fica apenas nesse terminal.

## Privacidade

`.env`, capturas, diagnósticos, estado de sessão, dependências e executáveis são excluídos do histórico Git. As credenciais informadas na interface são mantidas somente durante a operação e removidas dos diagnósticos.
