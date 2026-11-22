import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcularAfastamentos, agruparEpisodios, tarefasDoAfastamento } from '../src/rules.js';
import { checarAtestado } from '../src/antifraud.js';

const H = '2026-11-22';
const at = (id, data_inicio, dias, causa_hash = null, natureza = 'doenca') => ({ id, data_inicio, dias, causa_hash, natureza });

test('atestados contíguos viram um único episódio', () => {
  const eps = agruparEpisodios([at(1, '2026-11-01', 5), at(2, '2026-11-06', 3), at(3, '2026-11-20', 2)]);
  assert.equal(eps.length, 2);
  assert.equal(eps[0].fim, '2026-11-08');
  assert.deepEqual(eps[0].atestados, [1, 2]);
});

test('até 15 dias: empresa paga tudo, sem S-2230 para doença comum', () => {
  const [a] = calcularAfastamentos([at(1, '2026-11-10', 15)], H);
  assert.equal(a.dias_empresa, 15);
  assert.equal(a.dias_inss, 0);
  assert.equal(a.esocial_obrigatorio, false);
  assert.equal(a.retorno_previsto, '2026-11-25');
});

test('acima de 15 dias: a partir do 16º dia é INSS e S-2230 vence no 16º dia', () => {
  const [a] = calcularAfastamentos([at(1, '2026-11-01', 20)], '2026-11-18');
  assert.equal(a.dias_empresa, 15);
  assert.equal(a.dias_inss, 5);
  assert.equal(a.inicio_inss, '2026-11-16');
  assert.equal(a.esocial_obrigatorio, true);
  assert.equal(a.esocial_prazo, '2026-11-16');
  assert.equal(a.status, 'inss');
});

test('regra de 60 dias: mesma causa soma e empresa paga só o que falta para 15', () => {
  const eps = calcularAfastamentos([at(1, '2026-10-01', 10, 'X'), at(2, '2026-11-15', 8, 'X')], H);
  assert.equal(eps[1].vinculo_60d, true);
  assert.equal(eps[1].dias_empresa, 5);
  assert.equal(eps[1].dias_inss, 3);
  assert.equal(eps[1].inicio_inss, '2026-11-20');
  assert.equal(eps[1].esocial_obrigatorio, true);
});

test('regra de 60 dias não se aplica a causas diferentes ou fora da janela', () => {
  const dif = calcularAfastamentos([at(1, '2026-10-01', 10, 'X'), at(2, '2026-11-15', 8, 'Y')], H);
  assert.equal(dif[1].vinculo_60d, false);
  assert.equal(dif[1].dias_empresa, 8);
  const longe = calcularAfastamentos([at(1, '2026-08-01', 10, 'X'), at(2, '2026-11-15', 8, 'X')], H);
  assert.equal(longe[1].vinculo_60d, false);
});

test('após já ter passado ao INSS, nova ocorrência da mesma causa em 60 dias é toda do INSS', () => {
  const eps = calcularAfastamentos([at(1, '2026-09-20', 20, 'X'), at(2, '2026-11-01', 4, 'X')], H);
  assert.equal(eps[1].dias_empresa, 0);
  assert.equal(eps[1].dias_inss, 4);
});

test('acidente de trabalho: S-2230 sempre obrigatório (até dia 15 do mês seguinte se ≤ 15 dias)', () => {
  const [a] = calcularAfastamentos([at(1, '2026-11-20', 5, null, 'acidente_trabalho')], H);
  assert.equal(a.esocial_obrigatorio, true);
  assert.equal(a.esocial_prazo, '2026-12-15');
});

test('≥ 30 dias exige ASO de retorno e gera tarefa', () => {
  const [a] = calcularAfastamentos([at(1, '2026-11-01', 30)], H);
  assert.equal(a.exige_aso, true);
  const t = tarefasDoAfastamento({ ...a, id: 9 }, H, {});
  assert.ok(t.some((x) => x.tipo === 'aso' && x.prazo === '2026-11-30'));
  const t2 = tarefasDoAfastamento({ ...a, id: 9 }, H, { asoStatus: 'agendado', esocialEnviado: true });
  assert.ok(!t2.some((x) => x.tipo === 'aso' || x.tipo === 'esocial'));
});

test('antifraude aponta CRM inexistente, duplicidade e entrega fora do prazo — sem acusar', () => {
  const base = { crm: '123456', crm_uf: 'SP', data_emissao: '2026-11-10', data_inicio: '2026-11-10', dias: 2 };
  const ok = checarAtestado(base, { registroCrm: { situacao: 'ativo' }, duplicados: 0, recebidoEm: '2026-11-10T10:00:00Z', hoje: H });
  assert.equal(ok.status, 'ok');
  const r = checarAtestado(base, { registroCrm: null, duplicados: 1, recebidoEm: '2026-11-20T10:00:00Z', hoje: H });
  assert.equal(r.status, 'conferir');
  assert.equal(r.motivos.length, 3);
});
