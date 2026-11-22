# reativ.ai — MVP

> **Seu atestado entra. Seu processo sai resolvido.**

O MVP da reativ.ai cuida do atestado médico desde o recebimento até o retorno efetivo do colaborador ao trabalho. Ele foi desenhado a partir das entrevistas com AZZO, SSO Med, MSO, Rosaves e Edscha. O valor do produto está em **coordenar prazos e pendências**, não só em ler o documento. Para isso, o MVP funciona sem integrações e protege o dado clínico.

**Todos os dados da demonstração são fictícios.** Não carregue dados reais sem o contrato de tratamento de dados (DPA) e a revisão jurídica.

## Como rodar

Requer **Node.js 22**. No computador não precisa de banco externo: sem `TURSO_DATABASE_URL`, o MVP grava num arquivo SQLite em `data/`.

```bash
npm install
npm start          # http://localhost:3000 (o primeiro start cria a base fictícia)
npm run seed       # apaga e recria a base fictícia
npm test           # regras, antifraude e segregação LGPD de ponta a ponta
```

## Publicar na Vercel

Na Vercel o código roda como função (`api/index.js`), que liga e desliga sozinha. Por isso o banco fica no **Turso** (SQLite na nuvem, plano gratuito), e não num arquivo.

1. **Turso:** crie uma conta em turso.tech e um banco chamado `reativ` na região **AWS US East (Virginia)**, a mesma das funções da Vercel (`iad1`). Copie a URL do banco (`libsql://...turso.io`) e gere um token.
2. **Chave mestra:** gere 64 caracteres hex com `openssl rand -hex 32` ou `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Guarde essa chave: sem ela, os CIDs já gravados ficam ilegíveis.
3. **Vercel:** *Add New → Project*, importe o repositório do GitHub e, antes de clicar em *Deploy*, abra *Environment Variables* e crie:

| Variável | Valor |
|---|---|
| `TURSO_DATABASE_URL` | URL do banco (`libsql://...`) |
| `TURSO_AUTH_TOKEN` | token do Turso |
| `REATIV_MASTER_KEY` | a chave do passo 2 |
| `ANTHROPIC_API_KEY` | opcional, para ler fotos reais |

Framework Preset: **Other**. Build e Output ficam em branco. O primeiro acesso cria a base fictícia (alguns segundos). O botão **⟲ Recriar demonstração** no painel do DP recria os dados com datas a partir do dia de hoje, útil antes de apresentar.

A rotina de prazos e lembretes, que no servidor local roda de hora em hora, na Vercel roda no máximo uma vez por hora, disparada pelos próprios acessos.

### Contas de demonstração (senha `demo123`)

| Perfil | E-mail | O que vê |
|---|---|---|
| Departamento Pessoal | dp@reativ.demo | painel, validação, prazos, escala, conversas, exportações, valor. **Nunca vê o CID.** |
| Saúde ocupacional | saude@reativ.demo | atestados com CID, casos, regra de 60 dias (com auditoria de cada acesso) |
| Clínica parceira | clinica@reativ.demo | só os pedidos de ASO de retorno: agenda e registra o resultado |
| Gestor de turno | gestor@reativ.demo | só a escala: quem está fora e quando volta |
| Admin | admin@reativ.demo | visão do DP + auditoria |

Na tela de login há botões de acesso rápido. Para desligar contas de demonstração e simulador, use `REATIV_DEMO=0`.

## Roteiro de demonstração (cerca de 5 min)

1. **DP → Simulador WhatsApp.** Escolha um colaborador, mande "Oi" e depois clique em *"2 dias, sem CID"*. O agente confirma o recebimento e já informa a data de retorno.
2. **DP → Validação.** O atestado chega com os campos lidos e o checklist antifraude. Clique em *Validar*: o afastamento, os prazos e as tarefas são gerados, e o agente avisa o colaborador.
3. **Simulador → "20 dias (INSS)".** O atestado tem CID, então vai para a fila da **Saúde**. O DP vê a imagem bloqueada 🔒. Entre como Saúde, valide, e o agente envia ao colaborador o passo a passo da perícia.
4. **Painel.** Mostre os alertas de *15º dia chegando*, *Soma 60 dias* (sem mostrar o diagnóstico), *S-2230 atrasado* e *ASO pendente*.
5. **Clínica.** Agende o ASO. O colaborador recebe a data por WhatsApp. Registre "Apto" e o DP fica liberado para confirmar o retorno.
6. **Gestor → Escala.** Mapa de calor das ausências por turno nos próximos 14 dias.
7. **Ponto, folha e eSocial.** CSV pronto para o ponto/folha e checklist do S-2230 com `codMotAfast` e as datas.
8. **Relatório de valor.** Horas economizadas, prazos cumpridos e dias transferidos ao INSS.

## O que está implementado (plano do MVP)

| Módulo | Onde |
|---|---|
| Recepção por WhatsApp (Meta Cloud API + simulador) e upload web | `src/agent.js`, `src/whatsapp.js`, `POST /api/atestados` |
| Leitura automática (API da Anthropic com visão e saída estruturada; atestados fictícios lidos via metadados) | `src/extract.js` |
| Antifraude básico: CRM na base, situação do CRM, datas, prazo de entrega, duplicidade, sinais de edição | `src/antifraud.js` |
| Motor de prazos: 15 dias, soma de 60 dias pela mesma causa, S-2230, ASO de retorno (NR-7), retorno | `src/rules.js` (funções puras, testadas) |
| Painel do RH com contagem regressiva, alertas e tarefas que se resolvem sozinhas | `public/app.js`, `src/services.js` |
| Portal da clínica (agendar ASO e registrar resultado) | perfil `clinica` |
| Agente de orientação: menu, perícia, ASO, privacidade, passagem para humano, lembretes na véspera | `src/agent.js` |
| Exportações para ponto/folha (CSV) e checklist do S-2230 | `/api/exportar/*` |
| Relatório de valor | `relatorioValor()` em `src/services.js` |
| Auditoria LGPD (inclui acessos negados) | tabela `auditoria`, página *Auditoria LGPD* |

## Sigilo médico (como funciona de verdade)

- O **CID** fica na tabela `dados_clinicos`, cifrado com AES-256-GCM. Imagens e PDFs também ficam cifrados.
- A regra de 60 dias compara um **HMAC do grupo do CID**. O motor descobre que a causa é a mesma **sem decifrar** o diagnóstico. O DP vê apenas "possível mesma causa".
- Um atestado **com CID** vai para a fila da Saúde. O DP não consegue abrir a imagem: a API responde 403 e a tentativa fica auditada.
- Cada perfil recebe uma **projeção própria** dos dados (`src/api.js`). Os testes em `test/api.test.js` verificam que nenhuma resposta ao DP, ao gestor ou à clínica contém CID.

## Ética do agente

O agente orienta e **nunca pressiona**. Ele não cobra retorno, não questiona a doença, não dá orientação médica e encaminha emergências ao SAMU (192) e ao CVV (188). As respostas livres via IA seguem essas regras no prompt de sistema e caem no menu se a IA estiver indisponível. A rejeição de atestado gera uma mensagem gentil pedindo reenvio, nunca uma acusação.

## Ligando os serviços reais

Copie `.env.example` para `.env`.

- **Leitura de fotos reais:** `ANTHROPIC_API_KEY`. Usa o modelo `claude-opus-5-5`, com fallback automático do servidor (`fallbacks: "default"`) em caso de recusa. Sem a chave, fotos reais entram com os campos em branco para preenchimento manual.
- **WhatsApp real:** `WHATSAPP_TOKEN` e `WHATSAPP_PHONE_NUMBER_ID`. Configure o webhook da Meta para `https://SEU_HOST/webhooks/whatsapp` com o `WHATSAPP_VERIFY_TOKEN`. Comece a verificação do número da empresa na Meta cedo, porque ela demora.

## Regras de negócio: premissas para revisar com o contador

- A empresa paga os 15 primeiros dias (Lei 8.213/91). Um novo afastamento pela mesma doença dentro de 60 dias soma com o anterior (Decreto 3.048/99, art. 75).
- **S-2230:** doença comum só quando passa de 15 dias, com prazo até o 16º dia. Acidente ou doença do trabalho sempre: dia 15 do mês seguinte se durar até 15 dias, ou até o 16º dia se durar mais.
- **ASO de retorno:** obrigatório para afastamentos de 30 dias ou mais (NR-7), antes da volta. O retorno só pode ser confirmado com ASO "apto".
- Os parâmetros ficam em `src/rules.js` e no `.env`.

## Limitações conhecidas (próximos passos)

- Atende uma empresa por instalação. O multiempresa exige filtrar tarefas e fila por `empresa_id`.
- A base de CRM é fictícia. Integrar à consulta do CFM, ou ao menos manter uma base local atualizada.
- Ainda não há integração com eSocial, ponto ou folha. Isso é intencional no MVP: hoje o sistema exporta os arquivos.
- O relatório de valor usa premissas, como o tempo manual e o salário-dia. Elas devem ser substituídas pelas medições do "antes" no piloto.
- Para produção faltam: chave mestra em cofre de segredos, backup além do que o Turso guarda, política de retenção, termo de ciência formal e o DPA com o cliente.
