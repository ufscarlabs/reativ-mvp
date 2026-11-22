// Rotas HTTP. Cada perfil recebe uma PROJEÇÃO própria dos dados:
//   dp/admin → administrativo (datas, dias, prazos) — sem CID
//   saude    → inclui CID (decifrado sob demanda, com auditoria)
//   clinica  → somente os agendamentos de ASO da própria clínica
//   gestor   → somente a escala (quem está fora e quando volta)
import { q, mapSeq, resetDb } from './db.js';
import { config } from './config.js';
import { verifyPassword, randomToken, decrypt } from './crypto.js';
import { hoje, addDias, diffDias, agoraISO, brData } from './dates.js';
import * as S from './services.js';
import { processarEntrada, devolverAoAgente, enviarLembretes } from './agent.js';
import { enviar, parseWebhook, baixarMidia, whatsappReal } from './whatsapp.js';
import { atestadoSVG } from './demo-docs.js';
import { alertaQuinzeDias } from './rules.js';

const { httpErro } = S;
const routes = [];
function rota(method, pattern, papeis, handler) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, papeis, handler });
}

// ───────────────────────── autenticação ─────────────────────────
function lerCookie(req, nome) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|; )${nome}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

async function usuarioDaSessao(req) {
  const tok = lerCookie(req, 'reativ_sessao');
  if (!tok) return null;
  const s = await q.get(`SELECT u.id, u.email, u.nome, u.papel, u.empresa_id, u.clinica_id, s.expira_em FROM sessoes s
      JOIN usuarios u ON u.id = s.usuario_id WHERE s.token = ?`, tok);
  if (!s || s.expira_em < agoraISO()) return null;
  return s;
}

rota('POST', '/api/login', null, async ({ body, res }) => {
  const u = await q.get('SELECT * FROM usuarios WHERE email = ?', String(body.email || '').toLowerCase().trim());
  if (!u || !verifyPassword(String(body.senha || ''), u.senha_hash)) throw httpErro(401, 'E-mail ou senha inválidos');
  const tok = randomToken();
  await q.run('INSERT INTO sessoes (token, usuario_id, expira_em) VALUES (?,?,?)', tok, u.id, new Date(Date.now() + 12 * 3600e3).toISOString());
  res.setHeader('Set-Cookie', `reativ_sessao=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
  await S.auditar(u, 'login', 'usuario', u.id);
  return { id: u.id, nome: u.nome, papel: u.papel };
});

rota('POST', '/api/logout', [], async ({ req, res }) => {
  const tok = lerCookie(req, 'reativ_sessao');
  if (tok) await q.run('DELETE FROM sessoes WHERE token = ?', tok);
  res.setHeader('Set-Cookie', 'reativ_sessao=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  return { ok: true };
});

rota('GET', '/api/me', [], async ({ user }) => {
  const emp = user.empresa_id ? await q.get('SELECT nome, cidade FROM empresas WHERE id = ?', user.empresa_id) : null;
  const cli = user.clinica_id ? await q.get('SELECT nome FROM clinicas WHERE id = ?', user.clinica_id) : null;
  return { ...user, empresa: emp?.nome, clinica: cli?.nome, hoje: hoje(), ia: config.anthropicEnabled, whatsapp_real: whatsappReal() };
});

rota('GET', '/api/demo/contas', null, async () => {
  if (process.env.REATIV_DEMO === '0') return [];
  return await q.all('SELECT email, nome, papel FROM usuarios ORDER BY id');
});

// ───────────────────────── projeções ─────────────────────────
const DP = ['dp', 'admin'];

async function afDP(af) {
  const f = await q.get('SELECT nome, matricula, setor, turno, telefone FROM funcionarios WHERE id = ?', af.funcionario_id);
  const aso = await q.get('SELECT id, status, data_hora, resultado FROM agendamentos_aso WHERE afastamento_id = ?', af.id);
  const h = hoje();
  return {
    id: af.id, funcionario_id: af.funcionario_id, funcionario: f?.nome, matricula: f?.matricula, setor: f?.setor, turno: f?.turno,
    inicio: af.inicio, fim: af.fim, retorno_previsto: af.retorno_previsto, natureza: af.natureza,
    dias_total: af.dias_total, dias_empresa: af.dias_empresa, dias_inss: af.dias_inss, inicio_inss: af.inicio_inss,
    // Para o DP, o vínculo de 60 dias aparece SEM o diagnóstico:
    possivel_mesma_causa: Boolean(af.vinculo_60d),
    exige_aso: Boolean(af.exige_aso), aso,
    esocial_obrigatorio: Boolean(af.esocial_obrigatorio), esocial_prazo: af.esocial_prazo, esocial_enviado_em: af.esocial_enviado_em,
    retorno_confirmado_em: af.retorno_confirmado_em, status: af.status,
    dias_para_retorno: diffDias(h, af.retorno_previsto),
    dia_do_afastamento: af.inicio <= h ? Math.min(diffDias(af.inicio, h) + 1, af.dias_total) : 0,
    alerta_15: alertaQuinzeDias(af, h),
  };
}

async function atDP(a, user) {
  const f = a.funcionario_id ? await q.get('SELECT nome, matricula FROM funcionarios WHERE id = ?', a.funcionario_id) : null;
  const podeVerImagem = !a.tem_cid || user.papel === 'saude';
  return {
    id: a.id, funcionario_id: a.funcionario_id, funcionario: f?.nome, matricula: f?.matricula, canal: a.canal,
    recebido_em: a.recebido_em, data_emissao: a.data_emissao, data_inicio: a.data_inicio, dias: a.dias,
    data_fim: a.data_inicio && a.dias ? addDias(a.data_inicio, a.dias - 1) : null,
    natureza: a.natureza, medico_nome: a.medico_nome, crm: a.crm, crm_uf: a.crm_uf,
    tem_dado_clinico: Boolean(a.tem_cid), fila: a.fila, status: a.status, extracao_fonte: a.extracao_fonte,
    confianca: a.confianca, fraude_status: a.fraude_status, fraude_motivos: JSON.parse(a.fraude_motivos || '[]'),
    validado_em: a.validado_em, lancado_folha_em: a.lancado_folha_em, motivo_rejeicao: a.motivo_rejeicao,
    afastamento_id: a.afastamento_id,
    imagem_url: podeVerImagem && a.arquivo_id ? `/api/atestados/${a.id}/arquivo` : null,
  };
}

// ───────────────────────── painel DP ─────────────────────────
rota('GET', '/api/painel', DP, async ({ user }) => {
  const h = hoje();
  const afs = await q.all(`SELECT af.* FROM afastamentos af JOIN funcionarios f ON f.id = af.funcionario_id
      WHERE f.empresa_id = ? AND (af.status != 'encerrado' OR af.retorno_previsto >= ?) ORDER BY af.retorno_previsto`,
  user.empresa_id, addDias(h, -3)).then((rows) => mapSeq(rows, afDP));
  const tarefas = await q.all(`SELECT t.*, f.nome funcionario FROM tarefas t LEFT JOIN funcionarios f ON f.id = t.funcionario_id
      WHERE t.status = 'aberta' AND t.papel = 'dp' ORDER BY (t.prazo IS NULL), t.prazo LIMIT 200`);
  const fila = (await q.get("SELECT COUNT(*) n FROM atestados WHERE status = 'pendente' AND fila = 'dp'")).n;
  const filaSaude = (await q.get("SELECT COUNT(*) n FROM atestados WHERE status = 'pendente' AND fila = 'saude'")).n;
  const ativos = afs.filter((a) => ['ativo', 'inss', 'aguardando_aso'].includes(a.status));
  return {
    hoje: h,
    kpis: {
      afastados_hoje: ativos.length,
      retornos_7_dias: afs.filter((a) => a.dias_para_retorno >= 0 && a.dias_para_retorno <= 7 && a.status !== 'encerrado').length,
      fila_validacao: fila,
      fila_saude: filaSaude,
      tarefas_atrasadas: tarefas.filter((t) => t.prazo && t.prazo < h).length,
      tarefas_abertas: tarefas.length,
      no_inss: afs.filter((a) => a.status === 'inss').length,
      alertas_15: afs.filter((a) => a.alerta_15).length,
    },
    afastamentos: afs,
    tarefas: tarefas.slice(0, 12),
  };
});

rota('GET', '/api/afastamentos', DP, async ({ user, query }) => {
  const st = query.get('status');
  let rows = await q.all(`SELECT af.* FROM afastamentos af JOIN funcionarios f ON f.id = af.funcionario_id
      WHERE f.empresa_id = ? ORDER BY af.inicio DESC`, user.empresa_id).then((r) => mapSeq(r, afDP));
  if (st === 'abertos') rows = rows.filter((a) => a.status !== 'encerrado');
  else if (st) rows = rows.filter((a) => a.status === st);
  return rows;
});

rota('GET', '/api/afastamentos/:id', DP, async ({ params, user }) => {
  const af = await q.get('SELECT * FROM afastamentos WHERE id = ?', params.id);
  if (!af) throw httpErro(404, 'Afastamento não encontrado');
  const f = await q.get('SELECT id, nome, matricula, setor, turno, cargo, telefone, empresa_id FROM funcionarios WHERE id = ?', af.funcionario_id);
  if (f.empresa_id !== user.empresa_id) throw httpErro(403, 'Outra empresa');
  const historico = await mapSeq(await q.all('SELECT * FROM afastamentos WHERE funcionario_id = ? AND id != ? ORDER BY inicio DESC', af.funcionario_id, af.id), afDP);
  return {
    afastamento: await afDP(af),
    funcionario: f,
    atestados: await mapSeq(await q.all('SELECT * FROM atestados WHERE afastamento_id = ? ORDER BY data_inicio', af.id), (a) => atDP(a, user)),
    tarefas: await q.all('SELECT * FROM tarefas WHERE afastamento_id = ? OR atestado_id IN (SELECT id FROM atestados WHERE afastamento_id = ?) ORDER BY status, prazo', af.id, af.id),
    historico,
  };
});

rota('POST', '/api/afastamentos/:id/esocial-enviado', DP, async ({ params, user }) => { await S.marcarEsocialEnviado(Number(params.id), user); return { ok: true }; });
rota('POST', '/api/afastamentos/:id/confirmar-retorno', DP, async ({ params, user }) => { await S.confirmarRetorno(Number(params.id), user); return { ok: true }; });

// ───────────────────────── atestados ─────────────────────────
rota('GET', '/api/fila', ['dp', 'admin', 'saude'], async ({ user }) => {
  const fila = user.papel === 'saude' ? 'saude' : 'dp';
  return mapSeq(await q.all("SELECT * FROM atestados WHERE status = 'pendente' AND fila = ? ORDER BY recebido_em", fila), (a) => atDP(a, user));
});

rota('GET', '/api/atestados', DP, async ({ user, query }) => {
  const st = query.get('status') || 'validado';
  return mapSeq(await q.all(`SELECT a.* FROM atestados a LEFT JOIN funcionarios f ON f.id = a.funcionario_id
      WHERE a.status = ? AND (f.empresa_id = ? OR a.funcionario_id IS NULL) ORDER BY a.recebido_em DESC LIMIT 300`, st, user.empresa_id),
  (a) => atDP(a, user));
});

rota('GET', '/api/atestados/:id', ['dp', 'admin', 'saude'], async ({ params, user }) => {
  const a = await q.get('SELECT * FROM atestados WHERE id = ?', params.id);
  if (!a) throw httpErro(404, 'Atestado não encontrado');
  const out = await atDP(a, user);
  if (user.papel === 'saude') out.cid = await S.lerCid(a.id, user);
  if (a.funcionario_id) {
    out.anteriores = await q.all(`SELECT id, data_inicio, dias, status FROM atestados WHERE funcionario_id = ? AND id != ?
        AND status = 'validado' AND data_inicio >= ? ORDER BY data_inicio DESC`, a.funcionario_id, a.id, addDias(hoje(), -90));
  }
  return out;
});

rota('GET', '/api/atestados/:id/arquivo', ['dp', 'admin', 'saude'], async ({ params, user, res }) => {
  const a = await q.get('SELECT * FROM atestados WHERE id = ?', params.id);
  if (!a?.arquivo_id) throw httpErro(404, 'Arquivo não encontrado');
  if (a.tem_cid && user.papel !== 'saude') {
    await S.auditar(user, 'arquivo.acesso_negado', 'atestado', a.id);
    throw httpErro(403, 'Imagem contém dado clínico — acesso restrito à Saúde');
  }
  const f = await S.lerArquivo(a.arquivo_id);
  await S.auditar(user, 'arquivo.visualizado', 'atestado', a.id);
  res.writeHead(200, { 'Content-Type': f.mime, 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
  res.end(f.buf);
  return undefined;
});

rota('POST', '/api/atestados', ['dp', 'admin', 'saude'], async ({ body, user }) => {
  if (!body.arquivo_base64 || !body.mime) throw httpErro(400, 'Envie o arquivo do atestado');
  const buf = Buffer.from(body.arquivo_base64, 'base64');
  if (buf.length > 10 * 1024 * 1024) throw httpErro(413, 'Arquivo maior que 10 MB');
  const at = await S.receberAtestado({ funcionarioId: body.funcionario_id ? Number(body.funcionario_id) : null, canal: 'web', buf, mime: body.mime, usuario: user });
  return atDP(at, user);
});

rota('POST', '/api/atestados/:id/validar', ['dp', 'admin', 'saude'], async ({ params, body, user }) => atDP(await S.validarAtestado(Number(params.id), body, user), user));
rota('POST', '/api/atestados/:id/rejeitar', ['dp', 'admin', 'saude'], async ({ params, body, user }) => { await S.rejeitarAtestado(Number(params.id), body.motivo, user); return { ok: true }; });

// ───────────────────────── tarefas ─────────────────────────
rota('GET', '/api/tarefas', ['dp', 'admin', 'saude'], async ({ user, query }) => {
  const papel = user.papel === 'admin' ? (query.get('papel') || 'dp') : user.papel;
  const st = query.get('status') || 'aberta';
  return await q.all(`SELECT t.*, f.nome funcionario FROM tarefas t LEFT JOIN funcionarios f ON f.id = t.funcionario_id
      WHERE t.papel = ? AND t.status = ? ORDER BY (t.prazo IS NULL), t.prazo LIMIT 500`, papel, st);
});
rota('POST', '/api/tarefas/:id/concluir', ['dp', 'admin', 'saude'], async ({ params, user }) => { await S.concluirTarefa(Number(params.id), user); return { ok: true }; });

// ───────────────────────── escala (DP e gestor) ─────────────────────────
rota('GET', '/api/escala', ['dp', 'admin', 'gestor'], async ({ user, query }) => {
  const dias = Math.min(Number(query.get('dias') || 14), 31);
  const h = hoje();
  const fim = addDias(h, dias - 1);
  const afs = await q.all(`SELECT af.inicio, af.fim, af.retorno_previsto, af.status, f.nome, f.setor, f.turno, f.matricula
      FROM afastamentos af JOIN funcionarios f ON f.id = af.funcionario_id
      WHERE f.empresa_id = ? AND af.inicio <= ? AND (af.fim >= ? OR af.status IN ('aguardando_aso'))
      ORDER BY f.turno, f.setor, f.nome`, user.empresa_id, fim, h);
  const turnos = await q.all('SELECT turno, COUNT(*) n FROM funcionarios WHERE empresa_id = ? AND ativo = 1 GROUP BY turno ORDER BY turno', user.empresa_id);
  const datas = Array.from({ length: dias }, (_, i) => addDias(h, i));
  const porTurno = turnos.map((t) => ({
    turno: t.turno,
    efetivo: t.n,
    ausentes_por_dia: datas.map((d) => afs.filter((a) => a.turno === t.turno && a.inicio <= d && (a.fim >= d || (a.status === 'aguardando_aso' && d === h))).length),
  }));
  return {
    datas,
    turnos: porTurno,
    // Gestor vê apenas nome, setor, turno e datas — nada sobre motivo, INSS ou saúde.
    pessoas: afs.map((a) => ({
      nome: a.nome, matricula: a.matricula, setor: a.setor, turno: a.turno, inicio: a.inicio,
      retorno_previsto: a.retorno_previsto, aguardando_exame: a.status === 'aguardando_aso',
    })),
  };
});

// ───────────────────────── colaboradores ─────────────────────────
rota('GET', '/api/funcionarios', DP, async ({ user, query }) => {
  const b = `%${(query.get('busca') || '').trim()}%`;
  return await q.all(`SELECT id, nome, matricula, setor, turno, cargo, telefone FROM funcionarios
      WHERE empresa_id = ? AND ativo = 1 AND (nome LIKE ? OR matricula LIKE ?) ORDER BY nome LIMIT 50`, user.empresa_id, b, b);
});

// ───────────────────────── exportações ─────────────────────────
function csv(rows, cols) {
  const e = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '﻿' + [cols.map((c) => c[1]).join(';'), ...rows.map((r) => cols.map((c) => e(r[c[0]])).join(';'))].join('\r\n');
}

async function linhasFolha(user, de, ate, pendentes) {
  return (await q.all(`SELECT a.*, f.nome, f.matricula, f.setor FROM atestados a JOIN funcionarios f ON f.id = a.funcionario_id
      WHERE f.empresa_id = ? AND a.status = 'validado' AND a.data_inicio <= ? AND date(a.data_inicio, '+' || (a.dias - 1) || ' days') >= ?
      ${pendentes ? 'AND a.lancado_folha_em IS NULL' : ''} ORDER BY f.nome, a.data_inicio`, user.empresa_id, ate, de))
    .map((a) => ({
      id: a.id, matricula: a.matricula, nome: a.nome, setor: a.setor, inicio: a.data_inicio,
      fim: addDias(a.data_inicio, a.dias - 1), dias: a.dias, codigo: a.natureza === 'doenca' ? 'ATESTADO_MEDICO' : 'ACIDENTE_TRABALHO',
      lancado: a.lancado_folha_em ? 'sim' : 'não',
    }));
}

rota('GET', '/api/exportar/folha', DP, async ({ user, query }) => {
  const de = query.get('de') || addDias(hoje(), -30);
  const ate = query.get('ate') || hoje();
  return linhasFolha(user, de, ate, query.get('pendentes') === '1');
});

rota('GET', '/api/exportar/folha.csv', DP, async ({ user, query, res }) => {
  const de = query.get('de') || addDias(hoje(), -30);
  const ate = query.get('ate') || hoje();
  const rows = await linhasFolha(user, de, ate, query.get('pendentes') === '1');
  await S.auditar(user, 'exportacao.folha', null, null, { de, ate, n: rows.length });
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="ausencias_${de}_${ate}.csv"` });
  res.end(csv(rows, [['matricula', 'Matrícula'], ['nome', 'Nome'], ['setor', 'Setor'], ['inicio', 'Início'], ['fim', 'Fim'],
    ['dias', 'Dias'], ['codigo', 'Código ausência'], ['lancado', 'Já lançado']]));
});

rota('POST', '/api/exportar/folha/marcar', DP, async ({ body, user }) => ({ ok: true, funcionarios: await S.marcarLancados((body.ids || []).map(Number), user) }));

async function linhasS2230(user) {
  return (await q.all(`SELECT af.*, f.nome, f.matricula, f.cpf_final FROM afastamentos af JOIN funcionarios f ON f.id = af.funcionario_id
      WHERE f.empresa_id = ? AND af.esocial_obrigatorio = 1 ORDER BY af.esocial_prazo`, user.empresa_id))
    .map((a) => ({
      afastamento_id: a.id, matricula: a.matricula, nome: a.nome, cpf: `***.***.***-${a.cpf_final}`,
      // Tabela 18 do eSocial: 01 = acidente/doença do trabalho; 03 = acidente/doença não relacionada ao trabalho
      codMotAfast: a.natureza === 'doenca' ? '03' : '01',
      dtIniAfast: a.natureza === 'doenca' && a.inicio_inss ? a.inicio_inss : a.inicio,
      dtTermAfast: a.fim < hoje() ? a.fim : '',
      prazo: a.esocial_prazo, enviado_em: a.esocial_enviado_em || '',
      situacao: a.esocial_enviado_em ? 'enviado' : a.esocial_prazo < hoje() ? 'ATRASADO' : 'pendente',
      observacao: a.vinculo_60d ? 'Somatória de afastamentos (60 dias) — conferir com a Saúde' : '',
    }));
}

rota('GET', '/api/exportar/s2230', DP, async ({ user }) => linhasS2230(user));
rota('GET', '/api/exportar/s2230.csv', DP, async ({ user, res }) => {
  const rows = await linhasS2230(user);
  await S.auditar(user, 'exportacao.s2230', null, null, { n: rows.length });
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="checklist_S-2230.csv"' });
  res.end(csv(rows, [['matricula', 'Matrícula'], ['nome', 'Nome'], ['cpf', 'CPF'], ['codMotAfast', 'codMotAfast'], ['dtIniAfast', 'dtIniAfast'],
    ['dtTermAfast', 'dtTermAfast'], ['prazo', 'Prazo de envio'], ['situacao', 'Situação'], ['observacao', 'Observação']]));
});

rota('GET', '/api/relatorio-valor', DP, async ({ user }) => await S.relatorioValor(user.empresa_id));

// ───────────────────────── conversas (atendimento humano) ─────────────────────────
rota('GET', '/api/conversas', DP, async () => await q.all(`SELECT u.telefone, f.id funcionario_id, f.nome, u.ultimo_id, m.texto ultima, m.criado_em quando,
    (SELECT estado FROM agente_estado WHERE telefone = u.telefone) estado
    FROM (SELECT telefone, MAX(id) ultimo_id FROM mensagens GROUP BY telefone) u
    JOIN mensagens m ON m.id = u.ultimo_id LEFT JOIN funcionarios f ON f.telefone = u.telefone
    ORDER BY u.ultimo_id DESC LIMIT 100`));

rota('GET', '/api/conversas/:tel', DP, async ({ params }) => mensagensDe(decodeURIComponent(params.tel), 0));
rota('POST', '/api/conversas/:tel/responder', DP, async ({ params, body, user }) => {
  const tel = decodeURIComponent(params.tel);
  const f = await q.get('SELECT id FROM funcionarios WHERE telefone = ?', tel);
  if (!body.texto?.trim()) throw httpErro(400, 'Mensagem vazia');
  await enviar(tel, body.texto.trim(), { funcionarioId: f?.id, autor: 'rh' });
  await S.auditar(user, 'conversa.resposta', 'funcionario', f?.id);
  return { ok: true };
});
rota('POST', '/api/conversas/:tel/devolver', DP, async ({ params, user }) => { await devolverAoAgente(decodeURIComponent(params.tel), user); return { ok: true }; });

async function mensagensDe(tel, depois) {
  return (await q.all('SELECT id, direcao, texto, arquivo_id, autor, criado_em FROM mensagens WHERE telefone = ? AND id > ? ORDER BY id', tel, depois))
    .map((m) => ({ ...m, tem_anexo: Boolean(m.arquivo_id), arquivo_id: undefined }));
}

// ───────────────────────── Saúde (médico do trabalho) ─────────────────────────
rota('GET', '/api/saude/casos', ['saude'], async ({ user }) => {
  const afs = await q.all(`SELECT af.*, f.nome, f.matricula, f.setor FROM afastamentos af JOIN funcionarios f ON f.id = af.funcionario_id
      WHERE af.status != 'encerrado' OR af.vinculo_60d = 1 OR af.retorno_previsto >= ? ORDER BY af.inicio DESC LIMIT 100`, addDias(hoje(), -60));
  await S.auditar(user, 'saude.casos_listados', 'afastamento', null, { n: afs.length });
  return mapSeq(afs, async (af) => {
    const ats = await q.all('SELECT a.id, a.data_inicio, a.dias, d.cid_enc FROM atestados a LEFT JOIN dados_clinicos d ON d.atestado_id = a.id WHERE a.afastamento_id = ?', af.id);
    return {
      id: af.id, nome: af.nome, matricula: af.matricula, setor: af.setor, inicio: af.inicio, fim: af.fim, dias_total: af.dias_total,
      dias_inss: af.dias_inss, vinculo_60d: Boolean(af.vinculo_60d), exige_aso: Boolean(af.exige_aso), status: af.status, natureza: af.natureza,
      atestados: ats.map((a) => ({ id: a.id, data_inicio: a.data_inicio, dias: a.dias, cid: a.cid_enc ? decrypt(a.cid_enc) : null })),
    };
  });
});

// ───────────────────────── Clínica ─────────────────────────
rota('GET', '/api/clinica/agendamentos', ['clinica', 'admin'], async ({ user }) => {
  const filtro = user.papel === 'clinica' ? 'AND a.clinica_id = ?' : '';
  const args = user.papel === 'clinica' ? [user.clinica_id] : [];
  // A clínica recebe só o necessário para agendar: nome, empresa, data prevista de retorno, telefone.
  return await q.all(`SELECT a.id, a.status, a.data_hora, a.resultado, a.criado_em, af.retorno_previsto, af.inicio, af.dias_total,
      f.nome, f.matricula, f.telefone, f.cargo, f.setor, e.nome empresa FROM agendamentos_aso a
      JOIN afastamentos af ON af.id = a.afastamento_id JOIN funcionarios f ON f.id = af.funcionario_id
      JOIN empresas e ON e.id = f.empresa_id WHERE 1=1 ${filtro} ORDER BY (a.status = 'realizado'), af.retorno_previsto`, ...args);
});
rota('POST', '/api/clinica/agendamentos/:id/agendar', ['clinica', 'admin', 'dp'], async ({ params, body, user }) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(body.data_hora || '')) throw httpErro(400, 'Data/hora inválida');
  await S.agendarAso(Number(params.id), body.data_hora.slice(0, 16), user);
  return { ok: true };
});
rota('POST', '/api/clinica/agendamentos/:id/resultado', ['clinica', 'admin'], async ({ params, body, user }) => {
  await S.registrarResultadoAso(Number(params.id), body.resultado, user);
  return { ok: true };
});

// ───────────────────────── auditoria ─────────────────────────
rota('GET', '/api/auditoria', ['admin', 'dp'], async () => await q.all(`SELECT a.*, u.nome usuario FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
    ORDER BY a.id DESC LIMIT 300`));

// ───────────────────────── simulador de WhatsApp ─────────────────────────
// Simulador só existe em modo demonstração (REATIV_DEMO != 0) e para perfis internos.
const SIM = ['dp', 'admin', 'saude'];
function exigirDemo() { if (process.env.REATIV_DEMO === '0') throw httpErro(404, 'Simulador desativado'); }
rota('GET', '/api/sim/contatos', SIM, async ({ user }) => {
  const emp = user.empresa_id || (await q.get('SELECT id FROM empresas LIMIT 1'))?.id;
  return await q.all(`SELECT f.id, f.nome, f.telefone, f.setor, f.turno,
      (SELECT MAX(id) FROM mensagens WHERE telefone = f.telefone) ultimo
      FROM funcionarios f WHERE f.empresa_id = ? AND f.telefone IS NOT NULL ORDER BY (ultimo IS NULL), ultimo DESC, f.nome LIMIT 60`, emp);
});
rota('GET', '/api/sim/mensagens', SIM, async ({ query }) => mensagensDe(query.get('telefone'), Number(query.get('depois') || 0)));
rota('POST', '/api/sim/enviar', SIM, async ({ body }) => {
  exigirDemo();
  if (!body.telefone) throw httpErro(400, 'Telefone obrigatório');
  const midia = body.arquivo_base64 ? { buf: Buffer.from(body.arquivo_base64, 'base64'), mime: body.mime } : null;
  await processarEntrada({ telefone: body.telefone, texto: body.texto || '', midia, origem: 'simulador' });
  return { ok: true };
});
/** Gera um atestado fictício para o colaborador escolhido no simulador. */
rota('POST', '/api/sim/atestado-ficticio', SIM, async ({ body }) => {
  exigirDemo();
  const f = await q.get('SELECT * FROM funcionarios WHERE id = ?', body.funcionario_id);
  if (!f) throw httpErro(404, 'Colaborador não encontrado');
  const cenarios = {
    curto: { dias: 2, cid: null },
    medio: { dias: 7, cid: 'M54.5' },
    longo: { dias: 20, cid: 'F32.1' },
    aso: { dias: 35, cid: 'S82.6' },
    suspeito: { dias: 5, cid: null, crm: '999999', rasura: true },
  };
  const c = cenarios[body.cenario] || cenarios.curto;
  const h = hoje();
  const svg = atestadoSVG({
    paciente: f.nome, emissao: h, inicio: h, dias: c.dias, cid: c.cid, medico: 'Dra. Helena Prado (fictícia)',
    crm: c.crm || '123456', uf: 'SP', rasura: c.rasura,
  });
  return { mime: 'image/svg+xml', arquivo_base64: Buffer.from(svg).toString('base64') };
});

// ───────────────────────── administração / jobs ─────────────────────────
rota('POST', '/api/admin/recalcular', ['admin', 'dp'], async () => ({ funcionarios: await S.recalcularTudo(), lembretes: await enviarLembretes() }));

/** Apaga tudo e recria a base ficticia com datas a partir de hoje (so em modo demonstracao). */
rota('POST', '/api/admin/reset-demo', ['admin', 'dp'], async ({ res }) => {
  exigirDemo();
  const { seed } = await import('./seed.js');
  await resetDb();
  await q.run("INSERT OR IGNORE INTO meta (chave, valor) VALUES ('seed', ?)", agoraISO());
  await seed({ quiet: true });
  // As sessoes foram apagadas junto: o navegador precisa entrar de novo
  res.setHeader('Set-Cookie', 'reativ_sessao=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  return { ok: true };
});

// ───────────────────────── webhook WhatsApp (Meta Cloud API) ─────────────────────────
rota('GET', '/webhooks/whatsapp', null, async ({ query, res }) => {
  if (query.get('hub.mode') === 'subscribe' && query.get('hub.verify_token') === config.whatsapp.verifyToken) {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(query.get('hub.challenge'));
    return undefined;
  }
  throw httpErro(403, 'Token de verificação inválido');
});
rota('POST', '/webhooks/whatsapp', null, async ({ body }) => {
  for (const m of parseWebhook(body)) {
    try {
      const midia = m.mediaId && whatsappReal() ? await baixarMidia(m.mediaId) : null;
      await processarEntrada({ telefone: m.telefone, texto: m.texto, midia, origem: 'whatsapp' });
    } catch (e) {
      console.error('[webhook]', e);
    }
  }
  return { ok: true };
});

// ───────────────────────── despacho ─────────────────────────
export async function despachar(req, res, url) {
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = url.pathname.match(r.re);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
    const user = await usuarioDaSessao(req);
    if (r.papeis !== null) {
      if (!user) throw httpErro(401, 'Faça login');
      if (r.papeis.length && !r.papeis.includes(user.papel)) {
        await S.auditar(user, 'acesso.negado', url.pathname);
        throw httpErro(403, 'Seu perfil não tem acesso a este recurso');
      }
    }
    let body = {};
    if (req.method === 'POST') body = await lerJson(req);
    const out = await r.handler({ req, res, params, query: url.searchParams, body, user });
    if (out !== undefined && !res.headersSent) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out));
    }
    return true;
  }
  return false;
}

function lerJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > 16 * 1024 * 1024) { reject(httpErro(413, 'Requisição muito grande')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(httpErro(400, 'JSON inválido')); }
    });
    req.on('error', reject);
  });
}

export { brData };
