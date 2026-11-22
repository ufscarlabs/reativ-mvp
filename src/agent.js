// Agente de WhatsApp que orienta o colaborador afastado.
// Princípio ético inegociável: orientar e acolher, NUNCA pressionar o retorno nem questionar a doença.
import { q } from './db.js';
import { config } from './config.js';
import { agoraISO, brData, hoje, addDias, diffDias } from './dates.js';
import { eventos, receberAtestado, salvarArquivo, auditar } from './services.js';
import { enviar, registrarEntrada } from './whatsapp.js';

const MENU = `Posso te ajudar com:
1️⃣ Situação do meu afastamento
2️⃣ Perícia do INSS
3️⃣ Exame de retorno (ASO)
4️⃣ Falar com o RH
5️⃣ Privacidade dos meus dados
📎 Ou envie a foto do seu atestado aqui.`;

const PERICIA = `Sobre a perícia do INSS:
• Quando o afastamento passa de 15 dias, a partir do 16º dia quem paga é o INSS.
• Agende pelo app ou site *Meu INSS* (opção "Pedir Benefício por Incapacidade") ou pelo telefone *135*.
• Leve: documento com foto, CPF, carteira de trabalho, o atestado (com data, dias, CID e assinatura do médico) e exames/laudos que tiver.
• Peça ao RH a *declaração do último dia trabalhado* — já avisamos o RH.
• Em muitos casos o INSS analisa só pelos documentos (Atestmed), sem perícia presencial.
Qualquer dúvida, é só me chamar. 💙`;

const PRIVACIDADE = `Seus dados estão protegidos (LGPD):
• O RH vê apenas datas e dias de afastamento — *nunca o diagnóstico*.
• O diagnóstico (CID) fica criptografado e só a equipe de saúde ocupacional pode acessá-lo, com registro de cada acesso.
• Usamos seus dados apenas para cumprir as obrigações do afastamento (ponto, folha, eSocial, exame de retorno).
Para pedir acesso ou correção dos seus dados, responda 4 e fale com o RH.`;

const SYSTEM_LLM = `Você é a assistente de WhatsApp da reativ.ai, que ajuda colaboradores afastados por atestado médico
a entender os próximos passos (entrega de atestado, perícia do INSS, exame de retorno, datas).
Regras obrigatórias:
- Tom acolhedor, simples, em português do Brasil, no máximo 5 frases curtas.
- NUNCA pressione a pessoa a voltar ao trabalho, nunca questione a doença ou o atestado, nunca sugira que ela está mentindo.
- NUNCA dê orientação médica, diagnóstico ou opine sobre tratamento: sugira procurar o médico.
- Não invente datas: use somente o CONTEXTO fornecido. Se não souber, diga que vai verificar com o RH (opção 4).
- Se a pessoa relatar piora, emergência ou sofrimento intenso, oriente procurar atendimento médico (SAMU 192) ou o CVV (188).
- Não fale de salário, demissão ou punições; para isso, encaminhe ao RH (opção 4).`;

async function estado(telefone) {
  const e = await q.get('SELECT * FROM agente_estado WHERE telefone = ?', telefone);
  return e ? { ...e, contexto: JSON.parse(e.contexto || '{}') } : { estado: 'inicio', contexto: {} };
}

async function salvarEstado(telefone, est, contexto = {}) {
  await q.run(`INSERT INTO agente_estado (telefone, estado, contexto, atualizado_em) VALUES (?,?,?,?)
      ON CONFLICT(telefone) DO UPDATE SET estado=excluded.estado, contexto=excluded.contexto, atualizado_em=excluded.atualizado_em`,
  telefone, est, JSON.stringify(contexto), agoraISO());
}

function primeiroNome(f) {
  return f.nome.split(' ')[0];
}

async function afastamentoAtual(funcionarioId) {
  return (await q.get(`SELECT * FROM afastamentos WHERE funcionario_id = ? AND status != 'encerrado'
      ORDER BY inicio DESC LIMIT 1`, funcionarioId))
    || q.get('SELECT * FROM afastamentos WHERE funcionario_id = ? ORDER BY inicio DESC LIMIT 1', funcionarioId);
}

async function textoSituacao(f) {
  const pend = (await q.get("SELECT COUNT(*) n FROM atestados WHERE funcionario_id = ? AND status = 'pendente'", f.id)).n;
  const af = await afastamentoAtual(f.id);
  if (!af) {
    return pend ? 'Seu atestado foi recebido e está em conferência pelo RH. Assim que for confirmado eu te aviso. 👍'
      : 'Não encontrei nenhum afastamento em aberto no seu nome. Se tiver um atestado, envie a foto aqui. 📎';
  }
  const linhas = [`📋 Seu afastamento: de ${brData(af.inicio)} a ${brData(af.fim)} (${af.dias_total} dia(s)).`];
  if (af.status === 'encerrado') linhas.push('Ele já está encerrado. Bom retorno! 💙');
  else linhas.push(`Retorno previsto: *${brData(af.retorno_previsto)}*.`);
  if (af.dias_inss > 0 && af.status !== 'encerrado') {
    linhas.push(`A partir de ${brData(af.inicio_inss)} o afastamento é com o INSS — responda 2 para ver como agendar a perícia.`);
  }
  if (af.exige_aso) {
    const aso = await q.get('SELECT a.*, c.nome clinica FROM agendamentos_aso a JOIN clinicas c ON c.id = a.clinica_id WHERE afastamento_id = ?', af.id);
    if (aso?.status === 'agendado') linhas.push(`Exame de retorno: *${brData(aso.data_hora)} às ${aso.data_hora.slice(11, 16)}* na ${aso.clinica}.`);
    else if (aso?.status === 'realizado') linhas.push('Seu exame de retorno já foi realizado. ✅');
    else linhas.push('Antes de voltar, você fará um exame de retorno. A clínica vai agendar e eu te aviso a data.');
  }
  if (pend) linhas.push('Também há atestado em conferência pelo RH.');
  return linhas.join('\n');
}

async function textoAso(f) {
  const af = await afastamentoAtual(f.id);
  const geral = 'O exame de retorno (ASO) é obrigatório quando o afastamento dura 30 dias ou mais, e deve ser feito *antes* de voltar ao trabalho. É rápido e serve para cuidar de você. 💙';
  if (!af?.exige_aso) return geral + '\nPelo que vejo, no seu afastamento atual ele não é necessário.';
  const aso = await q.get('SELECT a.*, c.nome clinica FROM agendamentos_aso a JOIN clinicas c ON c.id = a.clinica_id WHERE afastamento_id = ?', af.id);
  if (aso?.status === 'agendado') return `${geral}\nSeu exame está marcado para *${brData(aso.data_hora)} às ${aso.data_hora.slice(11, 16)}* na ${aso.clinica}. Leve um documento com foto.`;
  if (aso?.status === 'realizado') return 'Seu exame de retorno já foi realizado. ✅';
  return `${geral}\nJá pedimos o agendamento à clínica; assim que marcarem, te aviso por aqui.`;
}

async function respostaLivre(f, texto) {
  if (!config.anthropicEnabled) return null;
  try {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const client = new Anthropic();
    const resp = await client.beta.messages.create({
      model: config.anthropicModel,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: SYSTEM_LLM,
      messages: [{
        role: 'user',
        content: `CONTEXTO (dados do caso, sem diagnóstico):\nNome: ${primeiroNome(f)}\nHoje: ${brData(hoje())}\n${await textoSituacao(f)}\n\nMENSAGEM DO COLABORADOR:\n${texto}`,
      }],
    });
    if (resp.stop_reason === 'refusal') return null;
    const out = resp.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    return out || null;
  } catch (e) {
    console.error('[agente] LLM indisponível:', e?.message);
    return null;
  }
}

/** Respostas determinísticas por palavra-chave (funciona sem LLM). */
function intencao(t) {
  const s = t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  if (/^(menu|oi|ola|bom dia|boa tarde|boa noite|inicio|ajuda)\b/.test(s) || s === '0') return 'menu';
  if (s === '1' || /situacao|status|meu afastamento|quando volto|retorno previsto/.test(s)) return 'situacao';
  if (s === '2' || /inss|pericia|beneficio|auxilio/.test(s)) return 'pericia';
  if (s === '3' || /aso|exame|retorno/.test(s)) return 'aso';
  if (s === '4' || /\brh\b|humano|atendente|pessoa|falar com/.test(s)) return 'humano';
  if (s === '5' || /privacidade|lgpd|meus dados|sigilo/.test(s)) return 'privacidade';
  if (/emergencia|suicid|morrer|piorei|muito mal/.test(s)) return 'cuidado';
  return 'livre';
}

/**
 * Processa uma mensagem recebida (WhatsApp real ou simulador).
 * @param {{telefone:string, texto?:string, midia?:{buf:Buffer, mime:string}, origem:'whatsapp'|'simulador'}} msg
 */
export async function processarEntrada({ telefone, texto, midia, origem }) {
  const f = await q.get('SELECT f.*, e.nome empresa FROM funcionarios f JOIN empresas e ON e.id = f.empresa_id WHERE telefone = ?', telefone);
  const arquivoId = midia ? await salvarArquivo(midia.buf, midia.mime) : null;
  await registrarEntrada({ telefone, funcionarioId: f?.id, texto, arquivoId, origem });
  if (!f) {
    await enviar(telefone, 'Olá! Não encontrei este número no cadastro de colaboradores. Por favor, procure o RH da sua empresa para atualizar seu telefone. 🙏');
    return;
  }
  const env = (t) => enviar(telefone, t, { funcionarioId: f.id });
  const est = await estado(telefone);

  if (!f.ciencia_lgpd_em) {
    await env(`Olá, ${primeiroNome(f)}! 👋 Sou a assistente da *reativ.ai*, em nome da ${f.empresa}.\n` +
      'Por aqui você envia atestados e tira dúvidas sobre afastamento, perícia e retorno.\n' +
      '🔒 Seu diagnóstico é sigiloso: o RH vê só datas e dias. Responda 5 para saber mais.');
    await q.run('UPDATE funcionarios SET ciencia_lgpd_em = ? WHERE id = ?', agoraISO(), f.id);
  }

  if (midia) {
    await env('Recebi seu atestado, obrigado! 📄 Estou lendo as informações…');
    const at = await receberAtestado({ funcionarioId: f.id, canal: origem === 'whatsapp' ? 'whatsapp' : 'whatsapp_sim', buf: midia.buf, mime: midia.mime });
    // O arquivo já foi salvo pela recepção; vincula a mensagem ao mesmo arquivo para o histórico
    await q.run('UPDATE mensagens SET arquivo_id = ? WHERE id = (SELECT MAX(id) FROM mensagens WHERE telefone = ? AND direcao = ?)', at.arquivo_id, telefone, 'in');
    await q.run('DELETE FROM arquivos WHERE id = ? AND NOT EXISTS (SELECT 1 FROM mensagens WHERE arquivo_id = ?)', arquivoId, arquivoId);
    if (at.data_inicio && at.dias) {
      const retorno = addDias(at.data_inicio, at.dias);
      await env(`Li aqui: início em *${brData(at.data_inicio)}*, *${at.dias} dia(s)*. Retorno previsto: *${brData(retorno)}*.\n` +
        'O RH vai conferir e eu te aviso se precisar de algo. Cuide-se! 💙');
    } else {
      await env('Não consegui ler todas as informações automaticamente, mas tudo bem: o RH vai conferir o documento. Se precisar, eu te chamo por aqui. 💙');
    }
    await salvarEstado(telefone, 'aguardando', {});
    return;
  }

  const it = intencao(texto || '');
  if (est.estado === 'humano' && it !== 'menu') {
    // Conversa com o RH: o agente fica em silêncio, a mensagem aparece no painel do DP.
    return;
  }
  switch (it) {
    case 'menu':
      await salvarEstado(telefone, 'menu');
      await env(`Oi, ${primeiroNome(f)}! ${MENU}`);
      break;
    case 'situacao':
      await env(await textoSituacao(f));
      break;
    case 'pericia':
      await env(PERICIA);
      break;
    case 'aso':
      await env(await textoAso(f));
      break;
    case 'privacidade':
      await env(PRIVACIDADE);
      break;
    case 'humano':
      await salvarEstado(telefone, 'humano');
      await q.run(`INSERT INTO tarefas (chave, funcionario_id, tipo, titulo, descricao, papel, prazo, severidade, criado_em)
          VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(chave) DO UPDATE SET status='aberta', criado_em=excluded.criado_em`,
      `atend:${f.id}`, f.id, 'atendimento', `${f.nome} pediu para falar com o RH`, 'Responda pela aba Conversas.', 'dp', hoje(), 'alta', agoraISO());
      await env('Certo! Avisei o RH e alguém vai te responder por aqui em breve. Para voltar ao menu automático, digite *menu*.');
      break;
    case 'cuidado':
      await env('Sinto muito que você esteja passando por isso. 💙 Se for uma emergência, ligue *192* (SAMU). ' +
        'Se quiser conversar com alguém agora, o *CVV* atende 24h no *188*. Procure também seu médico. Se quiser, responda 4 e o RH te procura.');
      break;
    default: {
      const llm = await respostaLivre(f, texto || '');
      await env(llm || `Desculpe, não entendi. ${MENU}`);
    }
  }
}

/** Devolve a conversa ao agente (o DP encerra o atendimento humano). */
export async function devolverAoAgente(telefone, usuario) {
  await salvarEstado(telefone, 'menu');
  const f = await q.get('SELECT id FROM funcionarios WHERE telefone = ?', telefone);
  if (f) await q.run("UPDATE tarefas SET status='concluida', concluido_em=?, concluido_por=? WHERE chave=? AND status='aberta'", agoraISO(), usuario.id, `atend:${f.id}`);
}

// ───────────────────────── mensagens proativas ─────────────────────────
async function umaVez(chave) {
  const r = await q.run('INSERT OR IGNORE INTO lembretes_enviados (chave, enviado_em) VALUES (?, ?)', chave, agoraISO());
  return r.changes > 0;
}

async function notificarAfastamento(funcionarioId) {
  const f = await q.get('SELECT * FROM funcionarios WHERE id = ?', funcionarioId);
  if (!f?.telefone) return;
  const af = await afastamentoAtual(funcionarioId);
  if (!af || af.status === 'encerrado') return;
  if (af.dias_inss > 0 && await umaVez(`inss:${af.id}`)) {
    await enviar(f.telefone, `${primeiroNome(f)}, seu atestado foi confirmado pelo RH. ✅\n` +
      `Como o afastamento passa de 15 dias, a partir de *${brData(af.inicio_inss)}* ele fica com o INSS.\n\n${PERICIA}`, { funcionarioId });
  } else if (await umaVez(`confirmado:${af.id}:${af.fim}`)) {
    await enviar(f.telefone, `${primeiroNome(f)}, seu atestado foi confirmado pelo RH. ✅ Retorno previsto: *${brData(af.retorno_previsto)}*. Desejamos melhoras! 💙`, { funcionarioId });
  }
  if (af.exige_aso && await umaVez(`aso-info:${af.id}`)) {
    await enviar(f.telefone, 'Como seu afastamento é de 30 dias ou mais, antes de voltar você fará um *exame de retorno* na clínica. Já pedimos o agendamento e te aviso a data. 🩺', { funcionarioId });
  }
}

let ouvintesRegistrados = false;

export function registrarOuvintes() {
  if (ouvintesRegistrados) return;
  ouvintesRegistrados = true;
  eventos.on('atestado:validado', ({ funcionarioId }) => notificarAfastamento(funcionarioId));
  eventos.on('atestado:rejeitado', async ({ atestado }) => {
    const f = atestado.funcionario_id && await q.get('SELECT * FROM funcionarios WHERE id = ?', atestado.funcionario_id);
    if (!f?.telefone) return;
    await enviar(f.telefone, `${primeiroNome(f)}, o RH não conseguiu aceitar o atestado enviado (${atestado.motivo_rejeicao}). ` +
      'Pode ser só uma foto ilegível ou faltando informação. Se puder, envie novamente ou responda 4 para falar com o RH. 🙏',
    { funcionarioId: f.id });
  });
  eventos.on('aso:agendado', async ({ agendamentoId }) => {
    const r = await q.get(`SELECT a.data_hora, c.nome clinica, f.id fid, f.telefone, f.nome FROM agendamentos_aso a
        JOIN clinicas c ON c.id = a.clinica_id JOIN afastamentos af ON af.id = a.afastamento_id
        JOIN funcionarios f ON f.id = af.funcionario_id WHERE a.id = ?`, agendamentoId);
    if (!r?.telefone) return;
    await enviar(r.telefone, `${r.nome.split(' ')[0]}, seu exame de retorno foi agendado: *${brData(r.data_hora)} às ${r.data_hora.slice(11, 16)}* na ${r.clinica}. ` +
      'Leve um documento com foto. Se não puder ir, responda 4. 🩺', { funcionarioId: r.fid });
  });
}

/** Lembretes diários (rodam no job agendado). Tom informativo, sem pressão. */
export async function enviarLembretes() {
  const amanha = addDias(hoje(), 1);
  let n = 0;
  const retornos = await q.all(`SELECT af.*, f.telefone, f.nome FROM afastamentos af JOIN funcionarios f ON f.id = af.funcionario_id
      WHERE af.retorno_previsto = ? AND f.telefone IS NOT NULL`, amanha);
  for (const r of retornos) {
    if (!await umaVez(`lembrete-retorno:${r.id}:${r.retorno_previsto}`)) continue;
    n++;
    await enviar(r.telefone, `Oi, ${r.nome.split(' ')[0]}! Passando para lembrar que seu retorno está previsto para amanhã (${brData(r.retorno_previsto)}). ` +
      'Se ainda não estiver se sentindo bem, procure seu médico — se receber um novo atestado, é só enviar a foto aqui. Cuide-se! 💙', { funcionarioId: r.funcionario_id });
  }
  const asos = await q.all(`SELECT a.*, f.telefone, f.nome, f.id fid, c.nome clinica FROM agendamentos_aso a
      JOIN afastamentos af ON af.id = a.afastamento_id JOIN funcionarios f ON f.id = af.funcionario_id
      JOIN clinicas c ON c.id = a.clinica_id WHERE a.status = 'agendado' AND substr(a.data_hora, 1, 10) = ?`, amanha);
  for (const a of asos) {
    if (!await umaVez(`lembrete-aso:${a.id}:${a.data_hora}`)) continue;
    n++;
    await enviar(a.telefone, `Lembrete: seu exame de retorno é amanhã, às ${a.data_hora.slice(11, 16)}, na ${a.clinica}. Leve um documento com foto. 🩺`, { funcionarioId: a.fid });
  }
  return n;
}

export { diffDias, auditar };
