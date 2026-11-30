// Configuração central. Lê .env (se existir) sem dependências externas.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const val = m[2].replace(/^["']|["']$/g, '');
    if (process.env[m[1]] === undefined) process.env[m[1]] = val;
  }
}
loadDotEnv();

export const config = {
  port: Number(process.env.PORT || 3000),
  // Na Vercel o disco e somente leitura, exceto /tmp
  dataDir: process.env.REATIV_DATA_DIR || (process.env.VERCEL ? '/tmp/reativ-data' : path.join(ROOT, 'data')),
  // Banco: TURSO_DATABASE_URL (libsql://...) na nuvem; vazio = arquivo local em dataDir
  dbUrl: process.env.TURSO_DATABASE_URL || '',
  dbToken: process.env.TURSO_AUTH_TOKEN || '',
  // Fuso usado para saber que dia e "hoje" (servidores da Vercel rodam em UTC)
  fuso: process.env.REATIV_FUSO || 'America/Sao_Paulo',
  // Chave mestre para criptografia de dados clínicos (32 bytes em hex). Gerada em data/.key se ausente.
  masterKeyHex: process.env.REATIV_MASTER_KEY || '',
  anthropicEnabled: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
  anthropicModel: process.env.REATIV_MODEL || 'claude-opus-5-5',
  whatsapp: {
    token: process.env.WHATSAPP_TOKEN || '',
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || 'reativ-verify',
    graphVersion: process.env.WHATSAPP_GRAPH_VERSION || 'v21.0',
  },
  // Parâmetros de negócio (editáveis em .env)
  minutosManuaisPorAtestado: Number(process.env.REATIV_MIN_MANUAL || 18),
  custoHoraDp: Number(process.env.REATIV_CUSTO_HORA_DP || 35),
  salarioMensalMedio: Number(process.env.REATIV_SALARIO_MEDIO || 2900),
  prazoEntregaHoras: Number(process.env.REATIV_PRAZO_ENTREGA_H || 48),
  diaFechamentoFolha: Number(process.env.REATIV_DIA_FECHAMENTO || 20),
  // Data "hoje" fixável para demos reproduzíveis (YYYY-MM-DD)
  hojeFixo: process.env.REATIV_HOJE || '',
};

if (config.dbUrl && !config.dbUrl.startsWith('file:') && !config.masterKeyHex) {
  // Sem chave fixa, cada instancia geraria a sua e os CIDs cifrados ficariam ilegiveis
  throw new Error('Defina REATIV_MASTER_KEY (64 caracteres hex) para usar o banco na nuvem.');
}

fs.mkdirSync(config.dataDir, { recursive: true });
