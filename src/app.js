// Handler HTTP unico: usado pelo servidor local (server.js) e pela funcao da Vercel (api/index.js).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { getDb, q } from './db.js';
import { despachar } from './api.js';
import { registrarOuvintes, enviarLembretes } from './agent.js';
import { recalcularTudo } from './services.js';
import { seed } from './seed.js';
import { waitUntil } from '@vercel/functions';

const PUBLIC = path.join(ROOT, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const SEC = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

let iniciando;

/** Conecta ao banco e, se ele estiver vazio, cria a base ficticia (uma vez por instancia). */
export function iniciar() {
  iniciando ||= (async () => {
    await getDb();
    // A trava em "meta" evita que duas instancias criem a base ao mesmo tempo
    const vazio = !(await q.get('SELECT 1 FROM usuarios LIMIT 1'));
    if (vazio && (await q.run("INSERT OR IGNORE INTO meta (chave, valor) VALUES ('seed', ?)", new Date().toISOString())).changes) {
      console.log('Banco vazio, carregando dados FICTÍCIOS de demonstração...');
      try {
        await seed();
      } catch (e) {
        // Libera a trava para a proxima tentativa nao ficar presa
        await q.run("DELETE FROM meta WHERE chave = 'seed'").catch(() => {});
        throw e;
      }
    }
    registrarOuvintes();
  })().catch((e) => {
    iniciando = null;
    throw e;
  });
  return iniciando;
}

/** Rotina de prazos e lembretes (idempotente). */
export async function rotina() {
  const n = await recalcularTudo();
  const l = await enviarLembretes();
  if (l) console.log(`[rotina] ${n} colaboradores recalculados, ${l} lembrete(s) enviados`);
  return { funcionarios: n, lembretes: l };
}

let ultimaRotina = 0;

/** Na Vercel nao existe processo sempre ligado: a rotina roda no maximo 1x por hora, puxada pelos acessos. */
async function rotinaSeVencida() {
  const agora = Date.now();
  if (agora - ultimaRotina < 60 * 60 * 1000) return;
  ultimaRotina = agora;
  const r = await q.get("SELECT valor FROM meta WHERE chave = 'rotina'");
  if (r && agora - Date.parse(r.valor) < 60 * 60 * 1000) return;
  await q.run("INSERT INTO meta (chave, valor) VALUES ('rotina', ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor", new Date(agora).toISOString());
  await rotina();
}

function servirEstatico(url, res) {
  let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  if (!p || p === '.') p = 'index.html';
  const file = path.join(PUBLIC, p);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    const idx = path.join(PUBLIC, 'index.html');
    res.writeHead(200, { ...SEC, 'Content-Type': MIME['.html'] });
    return fs.createReadStream(idx).pipe(res);
  }
  res.writeHead(200, { ...SEC, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

export async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
  try {
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/webhooks/')) {
      await iniciar();
      if (process.env.VERCEL) {
        // Roda depois da resposta, sem atrasar quem esta usando o painel
        waitUntil(rotinaSeVencida().catch((e) => console.error('[rotina]', e)));
      }
      const ok = await despachar(req, res, url);
      if (!ok) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ erro: 'Rota não encontrada' }));
      }
      return;
    }
    servirEstatico(url, res);
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ erro: status >= 500 ? 'Erro interno' : e.message }));
  }
}
