// Gera imagens de atestados FICTÍCIOS (SVG) para a demonstração.
// Os dados vão embutidos em <metadata> para que a "leitura automática" funcione sem API externa.
import { brData } from './dates.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function atestadoSVG(d) {
  const meta = {
    nome_paciente: d.paciente, data_emissao: d.emissao, data_inicio: d.inicio, dias: d.dias,
    medico_nome: d.medico, crm: d.crm, crm_uf: d.uf, cid: d.cid || null,
    natureza: d.natureza || 'doenca', sinais_edicao: Boolean(d.rasura),
  };
  const extenso = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez',
    'onze', 'doze', 'treze', 'catorze', 'quinze'][d.dias] || String(d.dias);
  const natTxt = d.natureza === 'acidente_trabalho' ? 'em decorrência de acidente de trabalho (CAT emitida)' : 'por motivo de saúde';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="620" height="820" viewBox="0 0 620 820">
<metadata id="reativ-demo">${JSON.stringify(meta)}</metadata>
<rect width="620" height="820" fill="#fbfaf6"/>
<rect x="18" y="18" width="584" height="784" fill="none" stroke="#c9c3b5" stroke-width="2"/>
<text x="310" y="70" text-anchor="middle" font-family="Georgia,serif" font-size="22" fill="#2b3a4a">${esc(d.clinica || 'Clínica Saúde Viva (fictícia)')}</text>
<text x="310" y="94" text-anchor="middle" font-family="Arial" font-size="12" fill="#6b6b6b">Rua Exemplo, 100 — Sorocaba/SP — DOCUMENTO FICTÍCIO PARA DEMONSTRAÇÃO</text>
<line x1="60" y1="115" x2="560" y2="115" stroke="#c9c3b5"/>
<text x="310" y="165" text-anchor="middle" font-family="Georgia,serif" font-size="30" letter-spacing="6" fill="#1d2833">ATESTADO MÉDICO</text>
<foreignObject x="60" y="200" width="500" height="260">
<div xmlns="http://www.w3.org/1999/xhtml" style="font-family:Georgia,serif;font-size:19px;line-height:1.7;color:#1d2833">
Atesto, para os devidos fins, que <b>${esc(d.paciente)}</b> esteve sob meus cuidados ${natTxt}, necessitando de afastamento de suas atividades por <b>${d.dias} (${extenso}) dia(s)</b>, a partir de <b>${brData(d.inicio)}</b>.
</div></foreignObject>
${d.cid ? `<text x="60" y="500" font-family="Georgia,serif" font-size="18" fill="#1d2833">CID-10: <tspan font-weight="bold">${esc(d.cid)}</tspan></text>
<text x="60" y="522" font-family="Arial" font-size="11" fill="#6b6b6b">(informado com autorização do paciente)</text>` : ''}
<text x="60" y="590" font-family="Georgia,serif" font-size="17" fill="#1d2833">Sorocaba, ${brData(d.emissao)}</text>
<path d="M330 655 q30 -40 60 -5 t60 -10 t50 5" stroke="#23406b" stroke-width="2" fill="none"/>
<line x1="310" y1="670" x2="560" y2="670" stroke="#1d2833"/>
<text x="435" y="692" text-anchor="middle" font-family="Georgia,serif" font-size="16" fill="#1d2833">${esc(d.medico)}</text>
<text x="435" y="712" text-anchor="middle" font-family="Arial" font-size="13" fill="#1d2833">CRM ${esc(d.crm)}/${esc(d.uf)}</text>
<circle cx="140" cy="680" r="48" fill="none" stroke="#3b6aa8" stroke-width="2" opacity="0.6"/>
<text x="140" y="676" text-anchor="middle" font-family="Arial" font-size="10" fill="#3b6aa8" opacity="0.8">CARIMBO</text>
<text x="140" y="690" text-anchor="middle" font-family="Arial" font-size="10" fill="#3b6aa8" opacity="0.8">FICTÍCIO</text>
${d.rasura ? '<rect x="250" y="262" width="70" height="26" fill="#1d2833" opacity="0.35" transform="rotate(-4 285 275)"/>' : ''}
<text x="310" y="780" text-anchor="middle" font-family="Arial" font-size="10" fill="#a33">Gerado pela reativ.ai para demonstração — sem validade legal</text>
</svg>`;
}
