// Base 100% FICTÍCIA para demonstrar o fluxo de ponta a ponta (empresa, pessoas, médicos e atestados inventados).
// Uso: npm run seed   (apaga o banco e recria)
import { getDb, resetDb, q } from './db.js';
import { hashPassword } from './crypto.js';
import { hoje, addDias, agoraISO } from './dates.js';
import { receberAtestado, validarAtestado, marcarEsocialEnviado, agendarAso, confirmarRetorno, marcarLancados, recalcularTudo, registrarResultadoAso, rejeitarAtestado, lerArquivo, eventos } from './services.js';
import { atestadoSVG } from './demo-docs.js';

export const SENHA_DEMO = 'demo123';

function prng(seed) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

const NOMES = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eduarda', 'Felipe', 'Gabriela', 'Henrique', 'Isabela', 'João', 'Karina', 'Lucas',
  'Mariana', 'Nicolas', 'Olívia', 'Paulo', 'Rafaela', 'Samuel', 'Tatiane', 'Vinícius', 'Wellington', 'Yasmin', 'André', 'Beatriz',
  'Caio', 'Daniela', 'Everton', 'Fernanda', 'Gustavo', 'Helena', 'Igor', 'Juliana', 'Leandro', 'Michele', 'Natália', 'Otávio',
  'Patrícia', 'Renato', 'Sabrina', 'Thiago', 'Vanessa', 'Washington', 'Aline', 'Rodrigo', 'Jéssica', 'Marcos', 'Priscila', 'Cristiano'];
const SOBRENOMES = ['Almeida', 'Barbosa', 'Cardoso', 'Duarte', 'Esteves', 'Ferraz', 'Gonçalves', 'Hidalgo', 'Ibrahim', 'Junqueira',
  'Klein', 'Lacerda', 'Macedo', 'Nogueira', 'Oliveira', 'Pacheco', 'Quintana', 'Rezende', 'Siqueira', 'Toledo', 'Uchôa', 'Vasconcelos',
  'Xavier', 'Zanetti', 'Moraes', 'Prado', 'Ribeiro', 'Teixeira', 'Fontes', 'Bueno'];
const SETORES = ['Estamparia', 'Solda', 'Montagem', 'Logística', 'Pintura', 'Manutenção', 'Qualidade', 'Expedição'];
const CARGOS = ['Operador(a) de produção', 'Auxiliar de logística', 'Soldador(a)', 'Montador(a)', 'Conferente', 'Técnico(a) de manutenção', 'Inspetor(a) de qualidade', 'Empilhadeirista'];
const TURNOS = ['A', 'B', 'C'];

const MEDICOS = [
  ['123456', 'SP', 'Dra. Helena Prado', 'ativo'],
  ['234567', 'SP', 'Dr. Marcelo Antunes', 'ativo'],
  ['345678', 'SP', 'Dra. Sofia Rangel', 'ativo'],
  ['456789', 'SP', 'Dr. Paulo Vieira', 'ativo'],
  ['567890', 'SP', 'Dra. Lívia Campos', 'ativo'],
  ['678901', 'PR', 'Dr. Tiago Mendes', 'ativo'],
  ['789012', 'SP', 'Dr. Roberto Saldanha', 'cancelado'],
  ['890123', 'MG', 'Dra. Cecília Borges', 'ativo'],
];

function svgBuf(d) {
  return Buffer.from(atestadoSVG(d));
}

export async function seed({ quiet = false } = {}) {
  // Sem notificacoes de WhatsApp enquanto a base ficticia e montada
  const ativo = eventos.ativo;
  eventos.ativo = false;
  try {
    await montar(quiet);
  } finally {
    eventos.ativo = ativo;
  }
}

async function montar(quiet) {
  const log = quiet ? () => {} : console.log;
  const rnd = prng(42);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const H = hoje();

  await q.run("INSERT INTO empresas (id, nome, cnpj, cidade, preco_por_funcionario) VALUES (1, 'Metalúrgica Horizonte Ltda (fictícia)', '00.000.000/0001-00', 'Sorocaba/SP', 3.0)");
  await q.run("INSERT INTO clinicas (id, nome, cidade, telefone) VALUES (1, 'Clínica Ocupacional Sorocaba (fictícia)', 'Sorocaba/SP', '(15) 0000-0000')");
  const senha = hashPassword(SENHA_DEMO);
  const usuarios = [
    ['dp@reativ.demo', 'Ana Souza (DP)', 'dp', 1, null],
    ['saude@reativ.demo', 'Dr. Ricardo Lima (Médico do Trabalho)', 'saude', 1, null],
    ['clinica@reativ.demo', 'Recepção — Clínica Ocupacional', 'clinica', null, 1],
    ['gestor@reativ.demo', 'Carlos Mota (Gestor de Turno)', 'gestor', 1, null],
    ['admin@reativ.demo', 'Administrador reativ.ai', 'admin', 1, null],
  ];
  await q.batch([
    ...usuarios.map((u) => ['INSERT INTO usuarios (email, nome, papel, senha_hash, empresa_id, clinica_id) VALUES (?,?,?,?,?,?)', u[0], u[1], u[2], senha, u[3], u[4]]),
    ...MEDICOS.map((m) => ['INSERT INTO crm_registro (crm, uf, nome, situacao) VALUES (?,?,?,?)', ...m]),
  ]);

  // 300 colaboradores fictícios
  const usados = new Set();
  const insercoes = [];
  for (let i = 1; i <= 300; i++) {
    let nome;
    do nome = `${pick(NOMES)} ${pick(SOBRENOMES)} ${pick(SOBRENOMES)}`; while (usados.has(nome));
    usados.add(nome);
    insercoes.push(['INSERT INTO funcionarios (id, empresa_id, nome, matricula, cpf_final, telefone, setor, turno, cargo) VALUES (?,?,?,?,?,?,?,?,?)',
      i, 1, nome, String(10000 + i), String(Math.floor(rnd() * 90) + 10), `+55159900${String(i).padStart(5, '0')}`,
      SETORES[i % SETORES.length], TURNOS[i % 3], pick(CARGOS)]);
  }
  // Uma ida ao banco em vez de 300 (faz diferenca com o banco na nuvem)
  await q.batch(insercoes);
  const func = (id) => q.get('SELECT * FROM funcionarios WHERE id = ?', id);
  const dp = await q.get("SELECT * FROM usuarios WHERE papel='dp'");
  const saude = await q.get("SELECT * FROM usuarios WHERE papel='saude'");
  const clinica = await q.get("SELECT * FROM usuarios WHERE papel='clinica'");

  /** Cria um atestado fictício; valida se `validar` for true. */
  async function at(fid, { inicio, dias, cid = null, natureza = 'doenca', emissao, recebido, canal = 'whatsapp_sim', medico = 0, validar = true, crm, rasura, buf }) {
    const m = MEDICOS[medico];
    const emi = emissao || inicio;
    const b = buf || svgBuf({ paciente: (await func(fid)).nome, emissao: emi, inicio, dias, cid, natureza, medico: m[2], crm: crm || m[0], uf: m[1], rasura });
    const recebidoEm = recebido || `${addDias(emi, rnd() < 0.7 ? 0 : 1)}T${String(8 + Math.floor(rnd() * 9)).padStart(2, '0')}:${String(Math.floor(rnd() * 60)).padStart(2, '0')}:00.000Z`;
    const a = await receberAtestado({ funcionarioId: fid, canal, buf: b, mime: 'image/svg+xml', recebidoEm });
    if (validar) await validarAtestado(a.id, { tempo_validacao_s: 15 + Math.floor(rnd() * 50) }, cid ? saude : dp);
    return a;
  }

  // ── histórico: atestados curtos já encerrados nos últimos 75 dias ──
  for (let k = 0; k < 22; k++) {
    const fid = 50 + k * 7;
    const ini = addDias(H, -(20 + Math.floor(rnd() * 55)));
    await at(fid, { inicio: ini, dias: 1 + Math.floor(rnd() * 3), cid: rnd() < 0.4 ? pick(['J06.9', 'A09', 'K52.9', 'R51', 'J11.1']) : null, medico: Math.floor(rnd() * 6) });
  }

  // ── volume realista: ~130 atestados em 80 dias para 300 pessoas (≈ 5 dias de ausência/ano por pessoa) ──
  for (let k = 0; k < 75; k++) {
    const fid = 36 + Math.floor(rnd() * 264);
    const ini = addDias(H, -(8 + Math.floor(rnd() * 70)));
    await at(fid, { inicio: ini, dias: 1 + Math.floor(rnd() * 4), cid: rnd() < 0.35 ? pick(['J06.9', 'A09', 'K52.9', 'R51', 'J11.1', 'M54.5']) : null, medico: Math.floor(rnd() * 6) });
  }
  // Atestados irregulares que o checklist sinalizou e o DP rejeitou (CRM inexistente, CRM cancelado, rasura)
  const irregulares = [
    ['999999', true, 3], ['789012', false, 5], ['999999', false, 2], ['789012', true, 4], ['111111', true, 3], ['999999', true, 5],
    ['789012', false, 3], ['111111', false, 4], ['999999', true, 2], ['789012', true, 5], ['111111', false, 3], ['999999', false, 4],
  ];
  for (const [crm, rasura, dias] of irregulares) {
    const fid = 36 + Math.floor(rnd() * 264);
    const a = await at(fid, { inicio: addDias(H, -(10 + Math.floor(rnd() * 65))), dias, crm, rasura, validar: false, medico: crm === '789012' ? 6 : 0 });
    await rejeitarAtestado(a.id, crm === '789012' ? 'CRM com registro cancelado' : 'CRM não encontrado e sinais de edição — colaborador orientado a reenviar', dp);
  }

  // ── cenários-chave da demonstração ──
  // A) Chegando ao 15º dia — alerta e orientação de perícia
  await at(11, { inicio: addDias(H, -13), dias: 20, cid: 'F32.1', medico: 2 });
  // B) Já no INSS, afastamento longo — exige ASO de retorno (ainda sem data na clínica)
  await at(12, { inicio: addDias(H, -25), dias: 45, cid: 'M51.1', medico: 3 });
  // C) Mesma causa em 60 dias — soma: empresa paga só o que falta para 15
  await at(13, { inicio: addDias(H, -40), dias: 10, cid: 'M54.5', medico: 0 });
  await at(13, { inicio: addDias(H, -3), dias: 8, cid: 'M54.5', medico: 1 });
  // C2) Segundo caso de mesma causa em 60 dias (já encerrado)
  await at(29, { inicio: addDias(H, -50), dias: 12, cid: 'M54.5', medico: 2 });
  await at(29, { inicio: addDias(H, -20), dias: 7, cid: 'M54.5', medico: 3 });
  // D) 30 dias, termina hoje — ASO de retorno agendado para hoje à tarde, retorno amanhã
  await at(14, { inicio: addDias(H, -29), dias: 30, cid: 'S62.5', natureza: 'acidente_trabalho', medico: 4 });
  // E) Terminou há 2 dias, aguardando ASO de retorno (agendado para amanhã)
  await at(15, { inicio: addDias(H, -33), dias: 32, cid: 'K40.9', medico: 1 });
  // F) Acidente de trabalho curto — S-2230 obrigatório mesmo com poucos dias
  await at(16, { inicio: addDias(H, -2), dias: 5, cid: 'S93.4', natureza: 'acidente_trabalho', medico: 0 });
  // G) Voltou hoje — confirmar retorno
  await at(17, { inicio: addDias(H, -5), dias: 5, medico: 2 });
  // H) Programado (cirurgia eletiva) começa daqui 2 dias
  await at(18, { inicio: addDias(H, 2), dias: 10, cid: 'K80.2', emissao: addDias(H, -1), medico: 3 });
  // I) S-2230 atrasado — 25 dias, já encerrado, evento nunca enviado
  await at(19, { inicio: addDias(H, -45), dias: 25, cid: 'J18.9', medico: 4 });
  // J) Longo encerrado, tudo em ordem
  await at(20, { inicio: addDias(H, -80), dias: 40, cid: 'S82.6', natureza: 'acidente_trabalho', medico: 0 });
  // K) Afastamentos curtos ativos hoje (turnos variados)
  for (const [fid, ini, d] of [[21, -1, 3], [22, 0, 2], [23, -2, 4], [24, 0, 1], [25, -1, 5], [26, 0, 3], [27, -3, 7], [28, 1, 2]]) {
    await at(fid, { inicio: addDias(H, ini), dias: d, medico: fid % 5, cid: fid % 2 ? 'J06.9' : null });
  }

  // ── fila de validação (pendentes) ──
  await at(31, { inicio: H, dias: 2, validar: false, recebido: `${H}T08:12:00.000Z`, medico: 0 }); // limpo
  await at(32, { inicio: addDias(H, -1), dias: 3, cid: 'J11.1', validar: false, recebido: `${H}T07:40:00.000Z`, medico: 1 }); // com CID → Saúde
  await at(33, { inicio: H, dias: 5, validar: false, crm: '999999', rasura: true, recebido: `${H}T09:05:00.000Z`, medico: 2 }); // suspeito
  await at(34, { inicio: addDias(H, -6), dias: 1, emissao: addDias(H, -6), validar: false, recebido: `${H}T10:30:00.000Z`, medico: 3 }); // fora do prazo
  await at(35, { inicio: H, dias: 2, validar: false, recebido: `${H}T11:00:00.000Z`, medico: 6 }); // CRM cancelado
  // duplicado: reenvio do mesmo arquivo do cenário G
  const g = await q.get('SELECT a.arquivo_id FROM atestados a WHERE a.funcionario_id = 17');
  await at(17, { inicio: addDias(H, -5), dias: 5, validar: false, recebido: `${H}T11:20:00.000Z`, buf: (await lerArquivo(g.arquivo_id)).buf });

  // ── estado operacional ──
  const af = (fid) => q.get('SELECT * FROM afastamentos WHERE funcionario_id = ? ORDER BY inicio DESC LIMIT 1', fid);
  const aso = async (fid) => q.get('SELECT * FROM agendamentos_aso WHERE afastamento_id = ?', (await af(fid)).id);
  await agendarAso((await aso(14)).id, `${H}T14:00`, clinica);
  await agendarAso((await aso(15)).id, `${addDias(H, 1)}T08:00`, clinica);
  await marcarEsocialEnviado((await af(20)).id, dp);
  await marcarEsocialEnviado((await af(12)).id, dp);
  await agendarAso((await aso(20)).id, `${addDias(H, -41)}T09:00`, clinica);
  await registrarResultadoAso((await aso(20)).id, 'apto', clinica);
  await confirmarRetorno((await af(20)).id, dp);
  await confirmarRetorno((await af(19)).id, dp);
  // Ausências antigas já lançadas na folha
  const antigos = (await q.all("SELECT id FROM atestados WHERE status='validado' AND data_inicio < ?", addDias(H, -15))).map((r) => r.id);
  await marcarLancados(antigos, dp);
  // Ciência LGPD de quem já conversou
  await q.run('UPDATE funcionarios SET ciencia_lgpd_em = ? WHERE id BETWEEN 11 AND 35', agoraISO());

  // Conversas de exemplo
  const msg = async (fid, dir, texto, autor, minAtras) => q.run(
    'INSERT INTO mensagens (funcionario_id, telefone, direcao, texto, origem, autor, criado_em) VALUES (?,?,?,?,?,?,?)',
    fid, (await func(fid)).telefone, dir, texto, 'simulador', autor, new Date(Date.now() - minAtras * 60000).toISOString());
  await msg(12, 'in', 'Oi, preciso ir no INSS? Como faço?', 'colaborador', 300);
  await msg(12, 'out', 'Sobre a perícia do INSS: agende pelo app Meu INSS ou pelo telefone 135. Leve documento com foto, CPF, carteira de trabalho e o atestado. Já avisamos o RH para emitir a declaração do último dia trabalhado. 💙', 'agente', 299);
  await msg(13, 'in', '[foto do atestado]', 'colaborador', 4000);
  await msg(13, 'out', 'Recebi seu atestado, obrigado! 📄 Li aqui: 8 dia(s). O RH vai conferir e eu te aviso se precisar de algo. Cuide-se! 💙', 'agente', 3999);
  await msg(15, 'in', 'Quando é meu exame de retorno?', 'colaborador', 120);
  await msg(15, 'out', `Seu exame está marcado para amanhã às 08:00 na Clínica Ocupacional Sorocaba (fictícia). Leve um documento com foto.`, 'agente', 119);

  await recalcularTudo();
  const conta = async (t) => (await q.get(`SELECT COUNT(*) n FROM ${t}`)).n;
  log(`Seed concluído: ${await conta('funcionarios')} colaboradores, ${await conta('atestados')} atestados, ${await conta('afastamentos')} afastamentos.`);
  log(`Contas de demonstração (senha "${SENHA_DEMO}"): ${usuarios.map((u) => u[0]).join(', ')}`);
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('src/seed.js')) {
  await getDb();
  if (process.argv.includes('--reset')) await resetDb();
  await seed();
  process.exit(0);
}
