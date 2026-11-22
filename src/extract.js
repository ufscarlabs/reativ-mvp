// Leitura automática de atestados.
//  • Atestados fictícios da demo (SVG gerado pelo seed) trazem os dados embutidos em <metadata>.
//  • Fotos/PDFs reais usam a API da Anthropic (visão + saída estruturada) quando ANTHROPIC_API_KEY existe.
//  • Sem chave, o atestado entra na fila com campos vazios para preenchimento manual.
import { config } from './config.js';

const SYSTEM = `Você extrai campos de atestados médicos brasileiros para o departamento pessoal.
Regras:
- Responda apenas com os campos pedidos. Use null quando não estiver legível ou não existir.
- Datas no formato YYYY-MM-DD. "dias" é a quantidade de dias de afastamento concedidos.
- "cid" somente se o código CID-10 estiver escrito no documento (nunca deduza a doença).
- "natureza": "acidente_trabalho" se o documento mencionar acidente de trabalho/CAT, "doenca_ocupacional" se mencionar doença relacionada ao trabalho, senão "doenca".
- "sinais_edicao": true apenas se houver rasura, sobreposição de texto, números reescritos ou sinais visíveis de edição digital.
- "confianca": de 0 a 1, sua confiança geral na leitura.`;

const SCHEMA = {
  type: 'object',
  properties: {
    nome_paciente: { type: ['string', 'null'] },
    data_emissao: { type: ['string', 'null'] },
    data_inicio: { type: ['string', 'null'] },
    dias: { type: ['integer', 'null'] },
    medico_nome: { type: ['string', 'null'] },
    crm: { type: ['string', 'null'] },
    crm_uf: { type: ['string', 'null'] },
    cid: { type: ['string', 'null'] },
    natureza: { type: 'string', enum: ['doenca', 'acidente_trabalho', 'doenca_ocupacional'] },
    sinais_edicao: { type: 'boolean' },
    confianca: { type: 'number' },
  },
  required: ['nome_paciente', 'data_emissao', 'data_inicio', 'dias', 'medico_nome', 'crm', 'crm_uf', 'cid',
    'natureza', 'sinais_edicao', 'confianca'],
  additionalProperties: false,
};

const VAZIO = {
  nome_paciente: null, data_emissao: null, data_inicio: null, dias: null, medico_nome: null,
  crm: null, crm_uf: null, cid: null, natureza: 'doenca', sinais_edicao: false, confianca: 0,
};

function lerMetadataDemo(buf, mime) {
  if (mime !== 'image/svg+xml') return null;
  const m = buf.toString('utf8').match(/<metadata id="reativ-demo">([\s\S]*?)<\/metadata>/);
  if (!m) return null;
  try {
    return { ...VAZIO, ...JSON.parse(m[1]), confianca: 0.97 };
  } catch {
    return null;
  }
}

let clientPromise;
async function getClient() {
  if (!clientPromise) {
    clientPromise = import('@anthropic-ai/sdk').then(({ default: Anthropic }) => new Anthropic());
  }
  return clientPromise;
}

async function extrairComClaude(buf, mime) {
  const client = await getClient();
  const { jsonSchemaOutputFormat } = await import('@anthropic-ai/sdk/helpers/json-schema');
  const data = buf.toString('base64');
  const bloco = mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: mime, data } };

  const resp = await client.beta.messages.parse({
    model: config.anthropicModel,
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: jsonSchemaOutputFormat(SCHEMA) },
    system: SYSTEM,
    messages: [{ role: 'user', content: [bloco, { type: 'text', text: 'Extraia os campos deste atestado.' }] }],
  });
  if (resp.stop_reason === 'refusal' || !resp.parsed_output) {
    return { ...VAZIO, _erro: 'leitura recusada ou vazia — preencher manualmente' };
  }
  return { ...VAZIO, ...resp.parsed_output };
}

export const MIMES_IA = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];

/** Retorna { campos, fonte } — campos inclui `cid` (que o chamador separa e cifra). */
export async function extrairAtestado(buf, mime) {
  const demo = lerMetadataDemo(buf, mime);
  if (demo) return { campos: demo, fonte: 'demo' };
  if (config.anthropicEnabled && MIMES_IA.includes(mime)) {
    try {
      return { campos: await extrairComClaude(buf, mime), fonte: 'claude' };
    } catch (e) {
      console.error('[extração] falha na API:', e?.status || '', e?.message);
      return { campos: { ...VAZIO, _erro: 'falha na leitura automática' }, fonte: 'erro' };
    }
  }
  return { campos: { ...VAZIO }, fonte: 'manual' };
}
