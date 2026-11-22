// Banco libSQL (SQLite): arquivo local no desenvolvimento, Turso na nuvem (Vercel).
// Dados clinicos ficam em tabela separada e cifrados; o DP nunca recebe essas colunas.
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { config } from './config.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS empresas (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  cnpj TEXT,
  cidade TEXT,
  preco_por_funcionario REAL NOT NULL DEFAULT 3.0
);

CREATE TABLE IF NOT EXISTS clinicas (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  cidade TEXT,
  telefone TEXT
);

CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  papel TEXT NOT NULL CHECK (papel IN ('admin','dp','saude','clinica','gestor')),
  senha_hash TEXT NOT NULL,
  empresa_id INTEGER REFERENCES empresas(id),
  clinica_id INTEGER REFERENCES clinicas(id)
);

CREATE TABLE IF NOT EXISTS sessoes (
  token TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS funcionarios (
  id INTEGER PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  nome TEXT NOT NULL,
  matricula TEXT NOT NULL,
  cpf_final TEXT,
  telefone TEXT UNIQUE,
  setor TEXT,
  turno TEXT,
  cargo TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  ciencia_lgpd_em TEXT
);

-- Base de consulta de CRM (no MVP: fictícia, simula a consulta pública do CFM)
CREATE TABLE IF NOT EXISTS crm_registro (
  crm TEXT NOT NULL,
  uf TEXT NOT NULL,
  nome TEXT NOT NULL,
  situacao TEXT NOT NULL,
  PRIMARY KEY (crm, uf)
);

CREATE TABLE IF NOT EXISTS arquivos (
  id INTEGER PRIMARY KEY,
  mime TEXT NOT NULL,
  conteudo_enc BLOB NOT NULL,
  sha256 TEXT NOT NULL,
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS afastamentos (
  id INTEGER PRIMARY KEY,
  chave TEXT NOT NULL UNIQUE,
  funcionario_id INTEGER NOT NULL REFERENCES funcionarios(id),
  inicio TEXT NOT NULL,
  fim TEXT NOT NULL,
  retorno_previsto TEXT NOT NULL,
  natureza TEXT NOT NULL,
  dias_total INTEGER NOT NULL,
  dias_empresa INTEGER NOT NULL,
  dias_inss INTEGER NOT NULL,
  inicio_inss TEXT,
  vinculo_60d INTEGER NOT NULL DEFAULT 0,
  exige_aso INTEGER NOT NULL DEFAULT 0,
  esocial_obrigatorio INTEGER NOT NULL DEFAULT 0,
  esocial_prazo TEXT,
  esocial_enviado_em TEXT,
  retorno_confirmado_em TEXT,
  status TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS atestados (
  id INTEGER PRIMARY KEY,
  funcionario_id INTEGER REFERENCES funcionarios(id),
  afastamento_id INTEGER REFERENCES afastamentos(id) ON DELETE SET NULL,
  canal TEXT NOT NULL,
  recebido_em TEXT NOT NULL,
  arquivo_id INTEGER REFERENCES arquivos(id),
  data_emissao TEXT,
  data_inicio TEXT,
  dias INTEGER,
  natureza TEXT NOT NULL DEFAULT 'doenca',
  medico_nome TEXT,
  crm TEXT,
  crm_uf TEXT,
  tem_cid INTEGER NOT NULL DEFAULT 0,
  causa_hash TEXT,
  fila TEXT NOT NULL DEFAULT 'dp',
  status TEXT NOT NULL DEFAULT 'pendente',
  extracao_fonte TEXT,
  confianca REAL,
  fraude_status TEXT,
  fraude_motivos TEXT,
  validado_por INTEGER REFERENCES usuarios(id),
  validado_em TEXT,
  tempo_validacao_s INTEGER,
  lancado_folha_em TEXT,
  motivo_rejeicao TEXT
);

-- Segregação: somente o perfil "saude" acessa esta tabela (e sempre com log de auditoria).
CREATE TABLE IF NOT EXISTS dados_clinicos (
  atestado_id INTEGER PRIMARY KEY REFERENCES atestados(id) ON DELETE CASCADE,
  cid_enc BLOB,
  observacao_enc BLOB
);

CREATE TABLE IF NOT EXISTS tarefas (
  id INTEGER PRIMARY KEY,
  chave TEXT NOT NULL UNIQUE,
  afastamento_id INTEGER REFERENCES afastamentos(id) ON DELETE CASCADE,
  atestado_id INTEGER REFERENCES atestados(id) ON DELETE CASCADE,
  funcionario_id INTEGER REFERENCES funcionarios(id),
  tipo TEXT NOT NULL,
  titulo TEXT NOT NULL,
  descricao TEXT,
  papel TEXT NOT NULL,
  prazo TEXT,
  severidade TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'aberta',
  criado_em TEXT NOT NULL,
  concluido_em TEXT,
  concluido_por INTEGER REFERENCES usuarios(id)
);

CREATE TABLE IF NOT EXISTS agendamentos_aso (
  id INTEGER PRIMARY KEY,
  afastamento_id INTEGER NOT NULL UNIQUE REFERENCES afastamentos(id) ON DELETE CASCADE,
  clinica_id INTEGER NOT NULL REFERENCES clinicas(id),
  data_hora TEXT,
  status TEXT NOT NULL DEFAULT 'solicitado',
  resultado TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mensagens (
  id INTEGER PRIMARY KEY,
  funcionario_id INTEGER REFERENCES funcionarios(id),
  telefone TEXT NOT NULL,
  direcao TEXT NOT NULL CHECK (direcao IN ('in','out')),
  texto TEXT,
  arquivo_id INTEGER REFERENCES arquivos(id),
  origem TEXT NOT NULL DEFAULT 'simulador',
  autor TEXT NOT NULL DEFAULT 'agente',
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agente_estado (
  telefone TEXT PRIMARY KEY,
  estado TEXT NOT NULL,
  contexto TEXT,
  atualizado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lembretes_enviados (
  chave TEXT PRIMARY KEY,
  enviado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  chave TEXT PRIMARY KEY,
  valor TEXT
);

CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY,
  usuario_id INTEGER,
  papel TEXT,
  acao TEXT NOT NULL,
  recurso TEXT,
  recurso_id INTEGER,
  detalhe TEXT,
  criado_em TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_atestados_func ON atestados(funcionario_id);
CREATE INDEX IF NOT EXISTS ix_afast_func ON afastamentos(funcionario_id);
CREATE INDEX IF NOT EXISTS ix_tarefas_status ON tarefas(status, papel);
CREATE INDEX IF NOT EXISTS ix_msg_tel ON mensagens(telefone, id);
`;

let client;
let pronto;
// Transacao em curso (q.* dentro de tx() usam a transacao automaticamente)
const als = new AsyncLocalStorage();

export function remoto() {
  return Boolean(config.dbUrl && !config.dbUrl.startsWith('file:'));
}

/** Conecta (uma vez por processo) e garante o schema. */
export async function getDb(file) {
  if (!client) {
    const url = file ? pathToFileURL(file).href
      : config.dbUrl || pathToFileURL(path.join(config.dataDir, 'reativ.db')).href;
    client = createClient({ url, authToken: config.dbToken || undefined });
    pronto = (async () => {
      if (url.startsWith('file:')) await client.execute('PRAGMA journal_mode = WAL');
      await client.executeMultiple(SCHEMA);
    })();
  }
  await pronto;
  return client;
}

const TABELAS = ['auditoria', 'lembretes_enviados', 'agente_estado', 'mensagens', 'agendamentos_aso', 'tarefas',
  'dados_clinicos', 'atestados', 'afastamentos', 'arquivos', 'crm_registro', 'funcionarios', 'sessoes',
  'usuarios', 'clinicas', 'empresas', 'meta'];

export async function resetDb(file) {
  const d = await getDb(file);
  // Ordem respeita as chaves estrangeiras (filhos antes dos pais)
  await d.batch(TABELAS.map((t) => `DELETE FROM ${t}`), 'write');
  return d;
}

/** Executa fn dentro de uma transacao (reaproveita a transacao atual se ja houver uma). */
export async function tx(fn) {
  if (als.getStore()) return fn();
  const d = await getDb();
  const t = await d.transaction('write');
  try {
    const r = await als.run(t, fn);
    await t.commit();
    return r;
  } catch (e) {
    try { await t.rollback(); } catch { /* conexao ja encerrada */ }
    throw e;
  } finally {
    t.close();
  }
}

function args(p) {
  return p.map((v) => (v === undefined ? null : v));
}

function linha(cols, row) {
  const o = {};
  cols.forEach((c, i) => {
    const v = row[i];
    o[c] = v instanceof ArrayBuffer ? Buffer.from(v) : v;
  });
  return o;
}

async function exec(sql, p) {
  const alvo = als.getStore() || await getDb();
  return alvo.execute({ sql, args: args(p) });
}

export const q = {
  all: async (sql, ...p) => {
    const r = await exec(sql, p);
    return r.rows.map((row) => linha(r.columns, row));
  },
  get: async (sql, ...p) => {
    const r = await exec(sql, p);
    return r.rows.length ? linha(r.columns, r.rows[0]) : undefined;
  },
  /** Varios comandos numa ida so ao banco: [[sql, ...params], ...] */
  batch: async (cmds) => {
    const d = await getDb();
    return d.batch(cmds.map(([sql, ...p]) => ({ sql, args: args(p) })), 'write');
  },
  run: async (sql, ...p) => {
    const r = await exec(sql, p);
    return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid === undefined ? undefined : Number(r.lastInsertRowid) };
  },
};

/** Percorre a lista em sequencia, aguardando cada item (seguro dentro de transacao). */
export async function mapSeq(lista, fn) {
  const out = [];
  for (const x of lista) out.push(await fn(x));
  return out;
}
