// Regras de domínio com acesso ao banco: recepção, validação, recálculo de afastamentos e tarefas.
import { q, tx } from './db.js';
import { encrypt, decrypt, decryptBuffer, causaHash, sha256 } from './crypto.js';
import { calcularAfastamentos, tarefasDoAfastamento, fimAtestado } from './rules.js';
import { checarAtestado } from './antifraud.js';
import { extrairAtestado } from './extract.js';
import { hoje, agoraISO, addDias, diffDias } from './dates.js';
import { config } from './config.js';

/**
 * Eventos de domínio (o agente de WhatsApp escuta para orientar o colaborador).
 * emit() aguarda os ouvintes: em ambiente serverless nada pode ficar rodando depois da resposta.
 */
export const eventos = {
  ativo: true,
  ouvintes: {},
  on(nome, fn) {
    (this.ouvintes[nome] ||= []).push(fn);
  },
  async emit(nome, dados) {
    if (!this.ativo) return;
    for (const fn of this.ouvintes[nome] || []) {
      try {
        await fn(dados);
      } catch (e) {
        console.error(`[evento ${nome}]`, e);
      }
    }
  },
};

const TIPOS_AUTO = ['esocial', 'inss', 'nexo60', 'aso', 'retorno'];

// ───────────────────────── auditoria ─────────────────────────
export async function auditar(usuario, acao, recurso, recursoId, detalhe) {
  await q.run('INSERT INTO auditoria (usuario_id, papel, acao, recurso, recurso_id, detalhe, criado_em) VALUES (?,?,?,?,?,?,?)',
    usuario?.id ?? null, usuario?.papel ?? 'sistema', acao, recurso ?? null, recursoId ?? null,
    detalhe ? JSON.stringify(detalhe) : null, agoraISO());
}

// ───────────────────────── arquivos ─────────────────────────
export async function salvarArquivo(buf, mime) {
  const r = await q.run('INSERT INTO arquivos (mime, conteudo_enc, sha256, criado_em) VALUES (?,?,?,?)',
    mime, encrypt(buf), sha256(buf), agoraISO());
  return Number(r.lastInsertRowid);
}

export async function lerArquivo(id) {
  const a = await q.get('SELECT * FROM arquivos WHERE id = ?', id);
  if (!a) return null;
  return { mime: a.mime, buf: decryptBuffer(a.conteudo_enc) };
}

// ───────────────────────── recepção ─────────────────────────
async function registroCrm(crm, uf) {
  const n = String(crm || '').replace(/\D/g, '');
  if (!n || !uf) return null;
  return (await q.get('SELECT * FROM crm_registro WHERE crm = ? AND uf = ?', n, String(uf).toUpperCase())) || null;
}

async function contarDuplicados(at, ignorarId) {
  let n = 0;
  if (at.sha && await q.get(`SELECT 1 FROM atestados a JOIN arquivos f ON f.id = a.arquivo_id
      WHERE f.sha256 = ? AND a.id != ? AND a.status != 'rejeitado'`, at.sha, ignorarId ?? -1)) n++;
  if (at.funcionario_id && at.data_inicio && at.dias && await q.get(`SELECT 1 FROM atestados
      WHERE funcionario_id = ? AND data_inicio = ? AND dias = ? AND IFNULL(crm,'') = IFNULL(?, '')
      AND id != ? AND status != 'rejeitado'`, at.funcionario_id, at.data_inicio, at.dias,
  String(at.crm || '').replace(/\D/g, '') || null, ignorarId ?? -1)) n++;
  return n;
}

async function avaliarFraude(campos, ctx) {
  return checarAtestado(campos, {
    registroCrm: await registroCrm(campos.crm, campos.crm_uf),
    duplicados: await contarDuplicados({ ...campos, sha: ctx.sha }, ctx.atestadoId),
    recebidoEm: ctx.recebidoEm,
    hoje: hoje(),
    sinaisEdicao: Boolean(ctx.sinaisEdicao),
  });
}

/**
 * Recebe um atestado (WhatsApp, upload web ou seed). Faz leitura automática, separa o CID,
 * roda o checklist antifraude e coloca na fila certa:
 *   fila "dp"    → atestado sem CID: o DP confere os campos administrativos com a imagem.
 *   fila "saude" → atestado com CID: a imagem contém dado clínico, só a Saúde valida.
 */
export async function receberAtestado({ funcionarioId, canal, buf, mime, recebidoEm, usuario }) {
  const { campos, fonte } = await extrairAtestado(buf, mime);
  const sha = sha256(buf);
  const arquivoId = await salvarArquivo(buf, mime);
  const recebido = recebidoEm || agoraISO();
  const temCid = Boolean(campos.cid);
  const fraude = await avaliarFraude({ ...campos, funcionario_id: funcionarioId }, { sha, recebidoEm: recebido, sinaisEdicao: campos.sinais_edicao });

  const id = await tx(async () => {
    const r = await q.run(`INSERT INTO atestados (funcionario_id, canal, recebido_em, arquivo_id, data_emissao, data_inicio, dias,
        natureza, medico_nome, crm, crm_uf, tem_cid, causa_hash, fila, status, extracao_fonte, confianca, fraude_status, fraude_motivos)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    funcionarioId ?? null, canal, recebido, arquivoId, campos.data_emissao, campos.data_inicio, campos.dias,
    campos.natureza || 'doenca', campos.medico_nome, String(campos.crm || '').replace(/\D/g, '') || null,
    campos.crm_uf ? String(campos.crm_uf).toUpperCase() : null, temCid ? 1 : 0, causaHash(campos.cid),
    temCid ? 'saude' : 'dp', 'pendente', fonte, campos.confianca ?? 0, fraude.status, JSON.stringify(fraude.motivos));
    const atId = Number(r.lastInsertRowid);
    if (temCid) await q.run('INSERT INTO dados_clinicos (atestado_id, cid_enc) VALUES (?, ?)', atId, encrypt(String(campos.cid).toUpperCase()));
    return atId;
  });
  await auditar(usuario, 'atestado.recebido', 'atestado', id, { canal, fonte });
  const at = await q.get('SELECT * FROM atestados WHERE id = ?', id);
  await eventos.emit('atestado:recebido', { atestado: at, nomeLido: campos.nome_paciente });
  return at;
}

// ───────────────────────── validação ─────────────────────────
const CAMPOS_ADMIN = ['funcionario_id', 'data_emissao', 'data_inicio', 'dias', 'natureza', 'medico_nome', 'crm', 'crm_uf'];

export async function validarAtestado(id, dados, usuario) {
  const at = await q.get('SELECT * FROM atestados WHERE id = ?', id);
  if (!at) throw httpErro(404, 'Atestado não encontrado');
  if (at.fila === 'saude' && usuario.papel !== 'saude') throw httpErro(403, 'Atestado com dado clínico: validação exclusiva da Saúde');
  const novo = { ...at };
  for (const c of CAMPOS_ADMIN) if (dados[c] !== undefined) novo[c] = dados[c];
  novo.crm = String(novo.crm || '').replace(/\D/g, '') || null;
  novo.crm_uf = novo.crm_uf ? String(novo.crm_uf).toUpperCase() : null;
  novo.dias = Number(novo.dias);
  if (!novo.funcionario_id || !novo.data_inicio || !(novo.dias > 0)) {
    throw httpErro(400, 'Informe colaborador, data de início e dias');
  }
  // CID editável apenas pela Saúde
  let cHash = at.causa_hash;
  let temCid = at.tem_cid;
  if (usuario.papel === 'saude' && dados.cid !== undefined) {
    const cid = String(dados.cid || '').trim().toUpperCase();
    cHash = causaHash(cid);
    temCid = cid ? 1 : 0;
    await q.run('INSERT INTO dados_clinicos (atestado_id, cid_enc) VALUES (?, ?) ON CONFLICT(atestado_id) DO UPDATE SET cid_enc = excluded.cid_enc',
      id, cid ? encrypt(cid) : null);
  }
  const arq = await q.get('SELECT sha256 FROM arquivos WHERE id = ?', at.arquivo_id);
  const fraude = await avaliarFraude(novo, { sha: arq?.sha256, recebidoEm: at.recebido_em, atestadoId: id });
  await q.run(`UPDATE atestados SET funcionario_id=?, data_emissao=?, data_inicio=?, dias=?, natureza=?, medico_nome=?, crm=?, crm_uf=?,
      tem_cid=?, causa_hash=?, status='validado', validado_por=?, validado_em=?, tempo_validacao_s=?, fraude_status=?, fraude_motivos=?
      WHERE id=?`,
  novo.funcionario_id, novo.data_emissao, novo.data_inicio, novo.dias, novo.natureza || 'doenca', novo.medico_nome,
  novo.crm, novo.crm_uf, temCid, cHash, usuario.id, agoraISO(), dados.tempo_validacao_s ?? null,
  fraude.status, JSON.stringify(fraude.motivos), id);
  await auditar(usuario, 'atestado.validado', 'atestado', id);
  await recalcularFuncionario(novo.funcionario_id);
  await eventos.emit('atestado:validado', { atestadoId: id, funcionarioId: novo.funcionario_id });
  return q.get('SELECT * FROM atestados WHERE id = ?', id);
}

export async function rejeitarAtestado(id, motivo, usuario) {
  const at = await q.get('SELECT * FROM atestados WHERE id = ?', id);
  if (!at) throw httpErro(404, 'Atestado não encontrado');
  if (at.fila === 'saude' && usuario.papel !== 'saude') throw httpErro(403, 'Validação exclusiva da Saúde');
  await q.run("UPDATE atestados SET status='rejeitado', motivo_rejeicao=?, validado_por=?, validado_em=? WHERE id=?",
    motivo || 'não informado', usuario.id, agoraISO(), id);
  await auditar(usuario, 'atestado.rejeitado', 'atestado', id, { motivo });
  if (at.funcionario_id) await recalcularFuncionario(at.funcionario_id);
  await eventos.emit('atestado:rejeitado', { atestado: { ...at, motivo_rejeicao: motivo } });
}

// ───────────────────────── recálculo ─────────────────────────
async function clinicaPadrao() {
  return (await q.get('SELECT id FROM clinicas ORDER BY id LIMIT 1'))?.id;
}

async function upsertTarefa(t, ref) {
  const ex = await q.get('SELECT * FROM tarefas WHERE chave = ?', t.chave);
  if (!ex) {
    await q.run(`INSERT INTO tarefas (chave, afastamento_id, atestado_id, funcionario_id, tipo, titulo, descricao, papel, prazo, severidade, criado_em)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`, t.chave, ref.afastamentoId ?? null, ref.atestadoId ?? null, ref.funcionarioId,
    t.tipo, t.titulo, t.descricao ?? null, t.papel, t.prazo ?? null, t.severidade || 'normal', agoraISO());
  } else if (ex.status !== 'concluida') {
    await q.run("UPDATE tarefas SET titulo=?, descricao=?, prazo=?, severidade=?, status='aberta', concluido_em=NULL WHERE id=?",
      t.titulo, t.descricao ?? null, t.prazo ?? null, t.severidade || 'normal', ex.id);
  }
}

/** Recalcula afastamentos, ASO e tarefas de um colaborador a partir dos atestados validados. */
export async function recalcularFuncionario(funcionarioId) {
  const h = hoje();
  const clinica = await clinicaPadrao();
  await tx(async () => {
    const ats = await q.all("SELECT * FROM atestados WHERE funcionario_id = ? AND status = 'validado'", funcionarioId);
    const eps = calcularAfastamentos(ats, h);
    const existentes = await q.all('SELECT * FROM afastamentos WHERE funcionario_id = ? ORDER BY inicio', funcionarioId);
    const usados = new Set();
    const manter = [];

    for (const ep of eps) {
      // Reaproveita o registro existente que se sobrepõe ao episódio (preserva ASO e tarefas concluídas)
      let row = existentes.find((e) => !usados.has(e.id) && e.chave === ep.chave)
        || existentes.find((e) => !usados.has(e.id) && e.inicio <= ep.fim && e.fim >= ep.inicio);
      if (row) {
        usados.add(row.id);
        await q.run(`UPDATE afastamentos SET chave=?, inicio=?, fim=?, retorno_previsto=?, natureza=?, dias_total=?, dias_empresa=?,
            dias_inss=?, inicio_inss=?, vinculo_60d=?, exige_aso=?, esocial_obrigatorio=?, esocial_prazo=?, atualizado_em=? WHERE id=?`,
        ep.chave, ep.inicio, ep.fim, ep.retorno_previsto, ep.natureza, ep.dias_total, ep.dias_empresa, ep.dias_inss,
        ep.inicio_inss, ep.vinculo_60d ? 1 : 0, ep.exige_aso ? 1 : 0, ep.esocial_obrigatorio ? 1 : 0, ep.esocial_prazo, agoraISO(), row.id);
        row = await q.get('SELECT * FROM afastamentos WHERE id = ?', row.id);
      } else {
        const r = await q.run(`INSERT INTO afastamentos (chave, funcionario_id, inicio, fim, retorno_previsto, natureza, dias_total, dias_empresa,
            dias_inss, inicio_inss, vinculo_60d, exige_aso, esocial_obrigatorio, esocial_prazo, status, atualizado_em)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ep.chave, funcionarioId, ep.inicio, ep.fim, ep.retorno_previsto, ep.natureza, ep.dias_total, ep.dias_empresa,
        ep.dias_inss, ep.inicio_inss, ep.vinculo_60d ? 1 : 0, ep.exige_aso ? 1 : 0, ep.esocial_obrigatorio ? 1 : 0,
        ep.esocial_prazo, ep.status, agoraISO());
        row = await q.get('SELECT * FROM afastamentos WHERE id = ?', Number(r.lastInsertRowid));
      }
      for (const aid of ep.atestados) await q.run('UPDATE atestados SET afastamento_id = ? WHERE id = ?', row.id, aid);

      // ASO de retorno: solicita automaticamente à clínica (sem integração — a clínica vê no portal)
      let aso = await q.get('SELECT * FROM agendamentos_aso WHERE afastamento_id = ?', row.id);
      if (ep.exige_aso && !aso && clinica) {
        await q.run("INSERT INTO agendamentos_aso (afastamento_id, clinica_id, status, criado_em, atualizado_em) VALUES (?,?,'solicitado',?,?)",
          row.id, clinica, agoraISO(), agoraISO());
        aso = await q.get('SELECT * FROM agendamentos_aso WHERE afastamento_id = ?', row.id);
        await eventos.emit('aso:solicitado', { afastamentoId: row.id });
      }

      // Status operacional
      let status = ep.status;
      if (row.retorno_confirmado_em) status = 'encerrado';
      else if (ep.status === 'encerrado') {
        if (ep.exige_aso && !(aso?.status === 'realizado' && aso?.resultado !== 'inapto')) status = 'aguardando_aso';
        else if (diffDias(ep.retorno_previsto, h) <= 7) status = 'retorno_pendente';
      }
      await q.run('UPDATE afastamentos SET status = ? WHERE id = ?', status, row.id);

      // Tarefas automáticas
      const geradas = tarefasDoAfastamento({ ...ep, id: row.id, status }, h, {
        esocialEnviado: Boolean(row.esocial_enviado_em),
        asoStatus: aso?.status,
        retornoConfirmado: Boolean(row.retorno_confirmado_em) || (diffDias(ep.retorno_previsto, h) > 7 && !ep.exige_aso),
      });
      for (const t of geradas) await upsertTarefa(t, { afastamentoId: row.id, funcionarioId });
      const chaves = geradas.map((t) => t.chave);
      const abertas = await q.all(`SELECT id, chave FROM tarefas WHERE afastamento_id = ? AND status = 'aberta' AND tipo IN (${TIPOS_AUTO.map(() => '?').join(',')})`,
        row.id, ...TIPOS_AUTO);
      for (const t of abertas) {
        if (!chaves.includes(t.chave)) await q.run("UPDATE tarefas SET status='resolvida', concluido_em=? WHERE id=?", agoraISO(), t.id);
      }
      manter.push(row.id);
    }
    for (const e of existentes) {
      if (!manter.includes(e.id)) await apagarAfastamento(e.id);
    }

    // Tarefas por atestado: conferir (antifraude) e lançar no ponto/folha
    for (const a of ats) {
      if (a.fraude_status === 'conferir') {
        await upsertTarefa({
          chave: `at:${a.id}:conferir`, tipo: 'conferir', papel: a.fila === 'saude' ? 'saude' : 'dp',
          titulo: 'Conferir pontos do atestado', descricao: JSON.parse(a.fraude_motivos || '[]').join(' • '),
          prazo: addDias(a.recebido_em.slice(0, 10), 2), severidade: 'normal',
        }, { atestadoId: a.id, funcionarioId });
      } else {
        await q.run("UPDATE tarefas SET status='resolvida', concluido_em=? WHERE chave=? AND status='aberta'", agoraISO(), `at:${a.id}:conferir`);
      }
      if (!a.lancado_folha_em) {
        await upsertTarefa({
          chave: `at:${a.id}:folha`, tipo: 'folha', papel: 'dp',
          titulo: 'Lançar ausência no ponto e na folha',
          descricao: `${a.dias} dia(s) a partir de ${a.data_inicio}. Use a exportação para ponto/folha.`,
          prazo: prazoFolha(a.data_inicio), severidade: 'baixa',
        }, { atestadoId: a.id, funcionarioId });
      } else {
        await q.run("UPDATE tarefas SET status='resolvida', concluido_em=? WHERE chave=? AND status='aberta'", agoraISO(), `at:${a.id}:folha`);
      }
    }
  });
}

/** Apaga um afastamento e o que depende dele (sem depender de PRAGMA foreign_keys no servidor). */
async function apagarAfastamento(id) {
  await q.run('DELETE FROM tarefas WHERE afastamento_id = ?', id);
  await q.run('DELETE FROM agendamentos_aso WHERE afastamento_id = ?', id);
  await q.run('UPDATE atestados SET afastamento_id = NULL WHERE afastamento_id = ?', id);
  await q.run('DELETE FROM afastamentos WHERE id = ?', id);
}

export function prazoFolha(dataInicio) {
  const d = dataInicio.slice(0, 8) + String(config.diaFechamentoFolha).padStart(2, '0');
  return d >= dataInicio ? d : addDias(d, 30);
}

export async function recalcularTudo() {
  const ids = await q.all("SELECT DISTINCT funcionario_id AS id FROM atestados WHERE status='validado' AND funcionario_id IS NOT NULL");
  for (const { id } of ids) await recalcularFuncionario(id);
  return ids.length;
}

// ───────────────────────── ações do DP / clínica ─────────────────────────
export async function marcarEsocialEnviado(afastamentoId, usuario) {
  const af = await q.get('SELECT * FROM afastamentos WHERE id = ?', afastamentoId);
  if (!af) throw httpErro(404, 'Afastamento não encontrado');
  await q.run('UPDATE afastamentos SET esocial_enviado_em = ? WHERE id = ?', agoraISO(), afastamentoId);
  await auditar(usuario, 'esocial.marcado_enviado', 'afastamento', afastamentoId);
  await recalcularFuncionario(af.funcionario_id);
}

export async function confirmarRetorno(afastamentoId, usuario) {
  const af = await q.get('SELECT * FROM afastamentos WHERE id = ?', afastamentoId);
  if (!af) throw httpErro(404, 'Afastamento não encontrado');
  if (af.exige_aso) {
    const aso = await q.get('SELECT * FROM agendamentos_aso WHERE afastamento_id = ?', afastamentoId);
    if (!(aso?.status === 'realizado' && aso.resultado !== 'inapto')) {
      throw httpErro(409, 'Afastamento ≥ 30 dias: o retorno só pode ser confirmado após ASO de retorno apto (NR-7).');
    }
  }
  await q.run('UPDATE afastamentos SET retorno_confirmado_em = ? WHERE id = ?', agoraISO(), afastamentoId);
  await auditar(usuario, 'retorno.confirmado', 'afastamento', afastamentoId);
  await recalcularFuncionario(af.funcionario_id);
}

export async function marcarLancados(atestadoIds, usuario) {
  const agora = agoraISO();
  const funcs = new Set();
  for (const id of atestadoIds) {
    const a = await q.get("SELECT * FROM atestados WHERE id = ? AND status='validado'", id);
    if (!a) continue;
    await q.run('UPDATE atestados SET lancado_folha_em = ? WHERE id = ?', agora, id);
    funcs.add(a.funcionario_id);
  }
  await auditar(usuario, 'folha.lancados', 'atestado', null, { ids: atestadoIds });
  for (const f of funcs) await recalcularFuncionario(f);
  return funcs.size;
}

export async function concluirTarefa(id, usuario) {
  const t = await q.get('SELECT * FROM tarefas WHERE id = ?', id);
  if (!t) throw httpErro(404, 'Tarefa não encontrada');
  if (usuario.papel !== 'admin' && t.papel !== usuario.papel) throw httpErro(403, 'Tarefa de outro perfil');
  await q.run("UPDATE tarefas SET status='concluida', concluido_em=?, concluido_por=? WHERE id=?", agoraISO(), usuario.id, id);
  await auditar(usuario, 'tarefa.concluida', 'tarefa', id);
}

export async function agendarAso(agendamentoId, dataHora, usuario) {
  const ag = await q.get('SELECT * FROM agendamentos_aso WHERE id = ?', agendamentoId);
  if (!ag) throw httpErro(404, 'Agendamento não encontrado');
  if (usuario.papel === 'clinica' && ag.clinica_id !== usuario.clinica_id) throw httpErro(403, 'Agendamento de outra clínica');
  await q.run("UPDATE agendamentos_aso SET data_hora=?, status='agendado', atualizado_em=? WHERE id=?", dataHora, agoraISO(), agendamentoId);
  await auditar(usuario, 'aso.agendado', 'agendamento_aso', agendamentoId, { dataHora });
  const af = await q.get('SELECT * FROM afastamentos WHERE id = ?', ag.afastamento_id);
  await recalcularFuncionario(af.funcionario_id);
  await eventos.emit('aso:agendado', { agendamentoId });
}

export async function registrarResultadoAso(agendamentoId, resultado, usuario) {
  if (!['apto', 'apto_restricao', 'inapto'].includes(resultado)) throw httpErro(400, 'Resultado inválido');
  const ag = await q.get('SELECT * FROM agendamentos_aso WHERE id = ?', agendamentoId);
  if (!ag) throw httpErro(404, 'Agendamento não encontrado');
  if (usuario.papel === 'clinica' && ag.clinica_id !== usuario.clinica_id) throw httpErro(403, 'Agendamento de outra clínica');
  await q.run("UPDATE agendamentos_aso SET status='realizado', resultado=?, atualizado_em=? WHERE id=?", resultado, agoraISO(), agendamentoId);
  await auditar(usuario, 'aso.resultado', 'agendamento_aso', agendamentoId, { resultado });
  const af = await q.get('SELECT * FROM afastamentos WHERE id = ?', ag.afastamento_id);
  await recalcularFuncionario(af.funcionario_id);
}

// ───────────────────────── dados clínicos (somente Saúde) ─────────────────────────
export async function lerCid(atestadoId, usuario) {
  if (usuario.papel !== 'saude') throw httpErro(403, 'Acesso restrito ao perfil Saúde');
  const d = await q.get('SELECT cid_enc FROM dados_clinicos WHERE atestado_id = ?', atestadoId);
  await auditar(usuario, 'cid.lido', 'atestado', atestadoId);
  return d?.cid_enc ? decrypt(d.cid_enc) : null;
}

// ───────────────────────── relatório de valor ─────────────────────────
export async function relatorioValor(empresaId) {
  const emp = await q.get('SELECT * FROM empresas WHERE id = ?', empresaId);
  const nFunc = (await q.get('SELECT COUNT(*) n FROM funcionarios WHERE empresa_id = ? AND ativo = 1', empresaId)).n;
  const ats = await q.all(`SELECT a.* FROM atestados a JOIN funcionarios f ON f.id = a.funcionario_id
      WHERE f.empresa_id = ? AND a.status = 'validado'`, empresaId);
  const afs = await q.all(`SELECT af.* FROM afastamentos af JOIN funcionarios f ON f.id = af.funcionario_id WHERE f.empresa_id = ?`, empresaId);
  const tempos = ats.map((a) => a.tempo_validacao_s).filter((x) => x > 0);
  const tempoMedio = tempos.length ? tempos.reduce((s, x) => s + x, 0) / tempos.length : 45;
  const minutosManual = config.minutosManuaisPorAtestado;
  const minutosComReativ = tempoMedio / 60 + 2; // conferência + lançamento assistido
  const horasEconomizadas = (ats.length * (minutosManual - minutosComReativ)) / 60;
  const esocial = afs.filter((a) => a.esocial_obrigatorio);
  const esocialNoPrazo = esocial.filter((a) => a.esocial_enviado_em && a.esocial_enviado_em.slice(0, 10) <= a.esocial_prazo).length;
  const esocialAtrasados = esocial.filter((a) => !a.esocial_enviado_em && a.esocial_prazo < hoje()).length;
  const vinculados = afs.filter((a) => a.vinculo_60d);
  const diasTransferidos60 = vinculados.reduce((s, a) => s + a.dias_inss, 0);
  const asoExigidos = afs.filter((a) => a.exige_aso);
  let asoAntes = 0;
  for (const a of asoExigidos) {
    const ag = await q.get('SELECT * FROM agendamentos_aso WHERE afastamento_id = ?', a.id);
    if (ag?.data_hora && ag.data_hora.slice(0, 10) <= a.retorno_previsto) asoAntes++;
  }
  const msgs = (await q.get(`SELECT COUNT(*) n FROM mensagens m JOIN funcionarios f ON f.id = m.funcionario_id
      WHERE f.empresa_id = ? AND m.direcao = 'out' AND m.autor = 'agente'`, empresaId)).n;
  const fraudes = ats.filter((a) => a.fraude_status === 'conferir').length;
  const rej = await q.all(`SELECT a.* FROM atestados a JOIN funcionarios f ON f.id = a.funcionario_id
      WHERE f.empresa_id = ? AND a.status = 'rejeitado'`, empresaId);
  const rejeitados = rej.length;
  // Atestado rejeitado = dias de ausência que deixam de ser abonados (pagos sem trabalho).
  const diasNaoAbonados = rej.reduce((s, a) => s + (a.dias > 0 ? a.dias : 0), 0);
  const salarioDiaMedio = config.salarioMensalMedio / 30; // premissa (editar no piloto)
  const primeiro = [...ats, ...rej].reduce((m, a) => (a.recebido_em < m ? a.recebido_em : m), hoje());
  const periodoDias = Math.max(30, diffDias(primeiro.slice(0, 10), hoje()));
  const custoMensal = nFunc * emp.preco_por_funcionario;
  const custoPeriodo = custoMensal * (periodoDias / 30);
  const alavancas = [
    { chave: 'horas_dp', nome: 'Horas de DP economizadas', detalhe: `${horasEconomizadas.toFixed(1)} h × R$ ${config.custoHoraDp}/h`,
      valor: +(Math.max(0, horasEconomizadas) * config.custoHoraDp).toFixed(2) },
    { chave: 'regra_60', nome: 'Dias repassados ao INSS (regra dos 60 dias)', detalhe: `${diasTransferidos60} dia(s) × salário-dia`,
      valor: +(diasTransferidos60 * salarioDiaMedio).toFixed(2) },
    { chave: 'fraude', nome: 'Atestados irregulares barrados', detalhe: `${rejeitados} atestado(s), ${diasNaoAbonados} dia(s) não abonados × salário-dia`,
      valor: +(diasNaoAbonados * salarioDiaMedio).toFixed(2) },
  ];
  const economia = alavancas.reduce((s, x) => s + x.valor, 0);
  return {
    periodo_dias: periodoDias,
    custo_periodo: +custoPeriodo.toFixed(2),
    economia_total: +economia.toFixed(2),
    resultado_cliente: +(economia - custoPeriodo).toFixed(2),
    retorno_sobre_custo: custoPeriodo ? +(economia / custoPeriodo).toFixed(2) : 0,
    alavancas,
    custo_hora_dp: config.custoHoraDp,
    dias_nao_abonados: diasNaoAbonados,
    empresa: emp.nome,
    funcionarios_ativos: nFunc,
    custo_mensal: +custoMensal.toFixed(2),
    preco_por_funcionario: emp.preco_por_funcionario,
    atestados_processados: ats.length,
    tempo_medio_validacao_s: Math.round(tempoMedio),
    minutos_manuais_premissa: minutosManual,
    horas_economizadas: +horasEconomizadas.toFixed(1),
    esocial_obrigatorios: esocial.length,
    esocial_no_prazo: esocialNoPrazo,
    esocial_atrasados: esocialAtrasados,
    casos_60_dias: vinculados.length,
    dias_transferidos_inss_60d: diasTransferidos60,
    valor_transferido_inss_60d: +(diasTransferidos60 * salarioDiaMedio).toFixed(2),
    aso_exigidos: asoExigidos.length,
    aso_antes_do_retorno: asoAntes,
    mensagens_agente: msgs,
    atestados_para_conferir: fraudes,
    atestados_rejeitados: rejeitados,
    premissa_salario_dia: +salarioDiaMedio.toFixed(2),
  };
}

export function httpErro(status, mensagem) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

export { fimAtestado };
