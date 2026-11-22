// Canal WhatsApp. Toda mensagem é gravada; se houver credenciais da Meta Cloud API e a conversa
// veio do WhatsApp real, ela também é enviada pela Graph API. Sem credenciais, o simulador web é o canal.
import { q } from './db.js';
import { config } from './config.js';
import { agoraISO } from './dates.js';

export function whatsappReal() {
  return Boolean(config.whatsapp.token && config.whatsapp.phoneNumberId);
}

export async function registrarEntrada({ telefone, funcionarioId, texto, arquivoId, origem }) {
  await q.run('INSERT INTO mensagens (funcionario_id, telefone, direcao, texto, arquivo_id, origem, autor, criado_em) VALUES (?,?,?,?,?,?,?,?)',
    funcionarioId ?? null, telefone, 'in', texto ?? null, arquivoId ?? null, origem, 'colaborador', agoraISO());
}

async function origemDoTelefone(telefone) {
  return (await q.get("SELECT origem FROM mensagens WHERE telefone = ? AND direcao = 'in' ORDER BY id DESC LIMIT 1", telefone))?.origem || 'simulador';
}

export async function enviar(telefone, texto, { funcionarioId, autor = 'agente' } = {}) {
  const origem = await origemDoTelefone(telefone);
  await q.run('INSERT INTO mensagens (funcionario_id, telefone, direcao, texto, origem, autor, criado_em) VALUES (?,?,?,?,?,?,?)',
    funcionarioId ?? null, telefone, 'out', texto, origem, autor, agoraISO());
  if (origem === 'whatsapp' && whatsappReal()) {
    try {
      const r = await fetch(`https://graph.facebook.com/${config.whatsapp.graphVersion}/${config.whatsapp.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.whatsapp.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: telefone.replace(/\D/g, ''), type: 'text', text: { body: texto } }),
      });
      if (!r.ok) console.error('[whatsapp] envio falhou', r.status, await r.text());
    } catch (e) {
      console.error('[whatsapp] envio falhou', e.message);
    }
  }
}

/** Baixa mídia recebida pelo webhook da Meta (imagem/documento). */
export async function baixarMidia(mediaId) {
  const h = { Authorization: `Bearer ${config.whatsapp.token}` };
  const meta = await (await fetch(`https://graph.facebook.com/${config.whatsapp.graphVersion}/${mediaId}`, { headers: h })).json();
  const bin = await fetch(meta.url, { headers: h });
  return { buf: Buffer.from(await bin.arrayBuffer()), mime: meta.mime_type?.split(';')[0] || 'application/octet-stream' };
}

/** Normaliza o payload do webhook da Meta em mensagens simples. */
export function parseWebhook(body) {
  const out = [];
  for (const entry of body?.entry || []) {
    for (const ch of entry.changes || []) {
      for (const m of ch.value?.messages || []) {
        const telefone = '+' + String(m.from).replace(/\D/g, '');
        if (m.type === 'text') out.push({ telefone, texto: m.text?.body });
        else if (m.type === 'image') out.push({ telefone, mediaId: m.image.id, texto: m.image.caption });
        else if (m.type === 'document') out.push({ telefone, mediaId: m.document.id, texto: m.document.caption });
        else out.push({ telefone, texto: '' });
      }
    }
  }
  return out;
}
