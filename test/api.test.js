// Teste de ponta a ponta: sobe o servidor num banco temporário e verifica segregação LGPD e o fluxo principal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3999;
const BASE = `http://localhost:${PORT}`;
let proc;
let dir;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reativ-test-'));
  proc = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT: String(PORT), REATIV_DATA_DIR: dir, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', WHATSAPP_TOKEN: '' },
    stdio: 'pipe',
  });
  for (let i = 0; i < 80; i++) {
    try { await fetch(BASE + '/api/demo/contas'); return; } catch { await new Promise((r) => setTimeout(r, 150)); }
  }
  throw new Error('servidor não subiu');
});

after(() => {
  proc?.kill();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* windows pode manter o arquivo aberto */ }
});

async function login(email) {
  const r = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, senha: 'demo123' }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return (p, opts = {}) => fetch(BASE + p, { ...opts, headers: { cookie, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
}

test('DP nunca recebe CID e não abre imagem de atestado com dado clínico', async () => {
  const dp = await login('dp@reativ.demo');
  const painel = await (await dp('/api/painel')).json();
  assert.ok(painel.afastamentos.length > 0);
  assert.ok(!JSON.stringify(painel).match(/"cid"|F32|M54|M51/), 'painel não pode conter CID');
  const af = painel.afastamentos.find((a) => a.possivel_mesma_causa);
  assert.ok(af, 'cenário de 60 dias deve existir');
  const det = await (await dp(`/api/afastamentos/${af.id}`)).json();
  assert.ok(!JSON.stringify(det).includes('M54'));
  const comCid = det.atestados.find((a) => a.tem_dado_clinico);
  assert.equal(comCid.imagem_url, null);
  const img = await dp(`/api/atestados/${comCid.id}/arquivo`);
  assert.equal(img.status, 403);
  const saudeRota = await dp('/api/saude/casos');
  assert.equal(saudeRota.status, 403);
});

test('no cenário de demonstração o cliente sai no lucro e a soma das fontes bate', async () => {
  const dp = await login('dp@reativ.demo');
  const r = await (await dp('/api/relatorio-valor')).json();
  const soma = r.alavancas.reduce((s, a) => s + a.valor, 0);
  assert.ok(Math.abs(soma - r.economia_total) < 0.05);
  assert.ok(r.economia_total > r.custo_periodo, `economia ${r.economia_total} <= custo ${r.custo_periodo}`);
  assert.ok(r.alavancas.every((a) => a.valor >= 0));
});

test('Saúde vê o CID e o acesso fica auditado', async () => {
  const s = await login('saude@reativ.demo');
  const casos = await (await s('/api/saude/casos')).json();
  assert.ok(JSON.stringify(casos).includes('M54'));
  const dp = await login('dp@reativ.demo');
  const aud = await (await dp('/api/auditoria')).json();
  assert.ok(aud.some((a) => a.acao === 'saude.casos_listados'));
});

test('gestor só acessa a escala; clínica só os agendamentos', async () => {
  const g = await login('gestor@reativ.demo');
  assert.equal((await g('/api/escala')).status, 200);
  assert.equal((await g('/api/painel')).status, 403);
  const esc = await (await g('/api/escala')).json();
  assert.ok(!JSON.stringify(esc).match(/inss|cid|natureza/i));
  const c = await login('clinica@reativ.demo');
  const ags = await (await c('/api/clinica/agendamentos')).json();
  assert.ok(ags.length > 0);
  assert.equal((await c('/api/afastamentos')).status, 403);
});

test('fluxo WhatsApp → validação → orientação do agente', async () => {
  const dp = await login('dp@reativ.demo');
  const contatos = await (await dp('/api/sim/contatos')).json();
  const c = contatos.find((x) => x.nome && !x.ultimo);
  const fic = await (await dp('/api/sim/atestado-ficticio', { method: 'POST', body: JSON.stringify({ funcionario_id: c.id, cenario: 'longo' }) })).json();
  // "longo" tem CID → vai para a fila da Saúde
  await dp('/api/sim/enviar', { method: 'POST', body: JSON.stringify({ telefone: c.telefone, ...fic }) });
  const msgs = await (await dp(`/api/sim/mensagens?telefone=${encodeURIComponent(c.telefone)}`)).json();
  assert.ok(msgs.some((m) => m.direcao === 'out' && /Recebi seu atestado/.test(m.texto)));

  const s = await login('saude@reativ.demo');
  const fila = await (await s('/api/fila')).json();
  const at = fila.find((a) => a.funcionario_id === c.id);
  assert.ok(at, 'atestado com CID deve estar na fila da Saúde');
  const rDp = await dp(`/api/atestados/${at.id}/validar`, { method: 'POST', body: JSON.stringify({}) });
  assert.equal(rDp.status, 403, 'DP não valida atestado com CID');
  const r = await s(`/api/atestados/${at.id}/validar`, { method: 'POST', body: JSON.stringify({ tempo_validacao_s: 30 }) });
  assert.equal(r.status, 200);
  await new Promise((ok) => setTimeout(ok, 200));
  const depois = await (await dp(`/api/sim/mensagens?telefone=${encodeURIComponent(c.telefone)}`)).json();
  assert.ok(depois.some((m) => /perícia|INSS/.test(m.texto || '')), 'agente orienta sobre o INSS');
  assert.ok(!depois.some((m) => /F32/.test(m.texto || '')), 'agente não repete o diagnóstico');
});

test('pedido de RH pausa o agente, cria tarefa e o DP responde pela conversa', async () => {
  const dp = await login('dp@reativ.demo');
  const contatos = await (await dp('/api/sim/contatos')).json();
  const c = contatos.find((x) => !x.ultimo);
  await dp('/api/sim/enviar', { method: 'POST', body: JSON.stringify({ telefone: c.telefone, texto: '4' }) });
  const tarefas = await (await dp('/api/tarefas')).json();
  assert.ok(tarefas.some((t) => t.tipo === 'atendimento' && t.funcionario_id === c.id));
  const convs = await dp('/api/conversas');
  assert.equal(convs.status, 200);
  assert.ok((await convs.json()).some((x) => x.telefone === c.telefone && x.estado === 'humano'));
  // com o agente pausado, a mensagem não recebe resposta automática
  await dp('/api/sim/enviar', { method: 'POST', body: JSON.stringify({ telefone: c.telefone, texto: 'qual o horário do RH?' }) });
  const r = await dp(`/api/conversas/${encodeURIComponent(c.telefone)}/responder`, { method: 'POST', body: JSON.stringify({ texto: 'Das 8h às 17h.' }) });
  assert.equal(r.status, 200);
  const ms = await (await dp(`/api/conversas/${encodeURIComponent(c.telefone)}`)).json();
  assert.equal(ms[ms.length - 1].autor, 'rh');
  assert.equal(ms[ms.length - 2].direcao, 'in');
});
