// reativ.ai: servidor local do MVP (na Vercel quem atende e api/index.js).
import http from 'node:http';
import { config } from './src/config.js';
import { handler, iniciar, rotina } from './src/app.js';

await iniciar();

// Rotina de prazos e lembretes a cada hora (idempotente)
async function job() {
  try {
    await rotina();
  } catch (e) {
    console.error('[job]', e);
  }
}
await job();
setInterval(job, 60 * 60 * 1000).unref();

http.createServer(handler).listen(config.port, () => {
  console.log(`\nreativ.ai MVP rodando em http://localhost:${config.port}`);
  console.log(`  Banco: ${config.dbUrl ? 'Turso (' + config.dbUrl.replace(/\?.*/, '') + ')' : 'arquivo local em ' + config.dataDir}`);
  console.log(`  Leitura por IA: ${config.anthropicEnabled ? 'ATIVA (' + config.anthropicModel + ')' : 'modo demo (defina ANTHROPIC_API_KEY para fotos reais)'}`);
  console.log(`  WhatsApp: ${config.whatsapp.token ? 'Meta Cloud API configurada' : 'simulador web (defina WHATSAPP_TOKEN para o real)'}\n`);
});
