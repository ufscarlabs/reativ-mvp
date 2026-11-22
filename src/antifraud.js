// Checklist antifraude básico. Resultado: "ok" ou "conferir" — nunca uma acusação.
// O objetivo é dizer ao DP *o que* conferir, não julgar o colaborador.
import { diffDias } from './dates.js';
import { config } from './config.js';

export const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];

/**
 * @param at   campos administrativos extraídos/confirmados
 * @param ctx  { registroCrm: {situacao}|null, duplicados: number, recebidoEm: ISO datetime, hoje: ISO, sinaisEdicao: bool }
 */
export function checarAtestado(at, ctx) {
  const motivos = [];
  const crm = String(at.crm || '').replace(/\D/g, '');
  const uf = String(at.crm_uf || '').toUpperCase();

  if (!crm || crm.length < 4 || crm.length > 7) motivos.push('CRM ausente ou com formato inválido');
  else if (!UFS.includes(uf)) motivos.push('UF do CRM ausente ou inválida');
  else if (!ctx.registroCrm) motivos.push('CRM não encontrado na base de consulta');
  else if (ctx.registroCrm.situacao !== 'ativo') motivos.push(`CRM com situação "${ctx.registroCrm.situacao}" na base de consulta`);

  if (!at.data_emissao) motivos.push('Data de emissão não identificada');
  else {
    if (at.data_emissao > ctx.hoje) motivos.push('Data de emissão no futuro');
    if (at.data_inicio && diffDias(at.data_inicio, at.data_emissao) > 3) {
      motivos.push('Atestado retroativo: emitido mais de 3 dias após o início do afastamento');
    }
    if (ctx.recebidoEm) {
      const horas = (new Date(ctx.recebidoEm) - new Date(at.data_emissao + 'T23:59:59')) / 3600000;
      if (horas > config.prazoEntregaHoras) {
        motivos.push(`Entregue fora do prazo da política interna (${config.prazoEntregaHoras}h após a emissão)`);
      }
    }
  }
  if (!at.dias || at.dias < 1) motivos.push('Quantidade de dias não identificada');
  else if (at.dias > 90) motivos.push('Período muito longo para um único atestado (> 90 dias)');

  if (ctx.duplicados > 0) motivos.push('Possível duplicidade: mesmo arquivo ou mesmo período/médico já recebido');
  if (ctx.sinaisEdicao) motivos.push('A leitura automática indicou possível rasura ou edição na imagem');

  return { status: motivos.length ? 'conferir' : 'ok', motivos };
}
