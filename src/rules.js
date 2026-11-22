// Motor de prazos — funções puras, sem banco, testáveis.
//
// Regras implementadas (parametrizadas; revisar com contador/jurídico antes de produção):
//  • Lei 8.213/91 art. 60 §3º: a empresa paga os 15 primeiros dias consecutivos de afastamento.
//  • Decreto 3.048/99 art. 75 §§3º-5º: novo afastamento pela MESMA doença dentro de 60 dias
//    do anterior soma-se ao anterior; o que exceder 15 dias passa a ser responsabilidade do INSS.
//  • eSocial S-2230: doença não ocupacional só é informada quando ultrapassa 15 dias
//    (prazo: até o 16º dia); acidente/doença do trabalho é sempre informado
//    (até 15 dias: dia 15 do mês seguinte; acima de 15: até o 16º dia).
//  • NR-7 (7.5.9): ASO de retorno obrigatório para afastamento ≥ 30 dias por doença ou acidente,
//    realizado antes da volta ao trabalho.
import { addDias, diffDias, maxISO, dia15MesSeguinte, brData } from './dates.js';

export const LIMITE_EMPRESA = 15;
export const JANELA_MESMA_CAUSA = 60;
export const DIAS_ASO_RETORNO = 30;

const PESO_NATUREZA = { doenca: 0, doenca_ocupacional: 1, acidente_trabalho: 2 };

export function fimAtestado(a) {
  return addDias(a.data_inicio, Math.max(1, a.dias) - 1);
}

/** Junta atestados contíguos/sobrepostos em episódios contínuos de afastamento. */
export function agruparEpisodios(atestados) {
  const ord = atestados
    .filter((a) => a.data_inicio && a.dias > 0)
    .slice()
    .sort((a, b) => (a.data_inicio < b.data_inicio ? -1 : a.data_inicio > b.data_inicio ? 1 : a.id - b.id));
  const eps = [];
  for (const a of ord) {
    const fim = fimAtestado(a);
    const ult = eps[eps.length - 1];
    if (ult && a.data_inicio <= addDias(ult.fim, 1)) {
      ult.fim = maxISO(ult.fim, fim);
      ult.atestados.push(a.id);
      if (a.causa_hash && !ult.causas.includes(a.causa_hash)) ult.causas.push(a.causa_hash);
      if (PESO_NATUREZA[a.natureza] > PESO_NATUREZA[ult.natureza]) ult.natureza = a.natureza;
    } else {
      eps.push({
        inicio: a.data_inicio,
        fim,
        atestados: [a.id],
        causas: a.causa_hash ? [a.causa_hash] : [],
        natureza: a.natureza || 'doenca',
      });
    }
  }
  return eps;
}

/**
 * Calcula, para um funcionário, os episódios com divisão empresa/INSS, vínculo de 60 dias,
 * obrigatoriedade de S-2230 e de ASO de retorno.
 */
export function calcularAfastamentos(atestados, hojeISO) {
  const eps = agruparEpisodios(atestados);
  // cadeias por causa: { acumuladoEmpresa, ultimoFim, chaveOrigem }
  const cadeias = new Map();
  return eps.map((ep) => {
    const total = diffDias(ep.inicio, ep.fim) + 1;
    let acumulado = 0;
    let vinculo = false;
    let vinculoCom = null;
    for (const c of ep.causas) {
      const cad = cadeias.get(c);
      if (cad && diffDias(cad.ultimoFim, ep.inicio) <= JANELA_MESMA_CAUSA) {
        vinculo = true;
        if (cad.acumulado >= acumulado) {
          acumulado = cad.acumulado;
          vinculoCom = cad.chave;
        }
      }
    }
    const diasEmpresa = Math.min(total, Math.max(0, LIMITE_EMPRESA - acumulado));
    const diasInss = total - diasEmpresa;
    const inicioInss = diasInss > 0 ? addDias(ep.inicio, diasEmpresa) : null;
    const chave = `${ep.inicio}#${ep.atestados[0]}`;
    for (const c of ep.causas) {
      cadeias.set(c, { acumulado: acumulado + diasEmpresa, ultimoFim: ep.fim, chave });
    }

    const ocupacional = ep.natureza !== 'doenca';
    let esocialObrigatorio = false;
    let esocialPrazo = null;
    if (ocupacional) {
      esocialObrigatorio = true;
      esocialPrazo = diasInss > 0 ? inicioInss : dia15MesSeguinte(ep.inicio);
    } else if (diasInss > 0) {
      esocialObrigatorio = true;
      esocialPrazo = inicioInss;
    }

    const retorno = addDias(ep.fim, 1);
    let status;
    if (hojeISO < ep.inicio) status = 'programado';
    else if (hojeISO <= ep.fim) status = inicioInss && hojeISO >= inicioInss ? 'inss' : 'ativo';
    else status = 'encerrado';

    return {
      chave,
      inicio: ep.inicio,
      fim: ep.fim,
      retorno_previsto: retorno,
      natureza: ep.natureza,
      atestados: ep.atestados,
      dias_total: total,
      dias_empresa: diasEmpresa,
      dias_inss: diasInss,
      inicio_inss: inicioInss,
      vinculo_60d: vinculo,
      vinculo_com: vinculoCom,
      exige_aso: total >= DIAS_ASO_RETORNO,
      esocial_obrigatorio: esocialObrigatorio,
      esocial_prazo: esocialPrazo,
      status,
      dias_para_retorno: diffDias(hojeISO, retorno),
    };
  });
}

/**
 * Tarefas derivadas de um afastamento. Cada tarefa tem chave estável (idempotência).
 * ctx: { esocialEnviado, asoStatus, retornoConfirmado, nome }
 */
export function tarefasDoAfastamento(af, hojeISO, ctx = {}) {
  const t = [];
  const base = `af:${af.id ?? af.chave}`;
  if (af.esocial_obrigatorio && !ctx.esocialEnviado) {
    t.push({
      chave: `${base}:s2230`,
      tipo: 'esocial',
      papel: 'dp',
      titulo: 'Enviar evento S-2230 (afastamento temporário) ao eSocial',
      descricao: af.natureza === 'doenca'
        ? 'Afastamento por doença superior a 15 dias (considerando a soma de 60 dias). Prazo: até o 16º dia.'
        : 'Afastamento por acidente/doença do trabalho: envio obrigatório independentemente da duração.',
      prazo: af.esocial_prazo,
      severidade: 'alta',
    });
  }
  if (af.dias_inss > 0 && hojeISO <= af.fim) {
    t.push({
      chave: `${base}:inss`,
      tipo: 'inss',
      papel: 'dp',
      titulo: `Encaminhar ao INSS a partir de ${brData(af.inicio_inss)}`,
      descricao: `A empresa paga ${af.dias_empresa} dia(s); ${af.dias_inss} dia(s) passam ao INSS. ` +
        'Orientar o colaborador a agendar a perícia (Meu INSS / 135) e emitir a declaração do último dia trabalhado. ' +
        'O agente de WhatsApp já enviou a orientação.',
      prazo: af.inicio_inss,
      severidade: 'alta',
    });
  }
  if (af.vinculo_60d) {
    t.push({
      chave: `${base}:nexo60`,
      tipo: 'nexo60',
      papel: 'saude',
      titulo: 'Avaliar soma de atestados da mesma causa (60 dias)',
      descricao: 'Novo afastamento com possível mesma causa dentro de 60 dias. Confirmar o vínculo clínico; os dias excedentes a 15 são do INSS.',
      prazo: af.inicio_inss || addDias(af.inicio, 2),
      severidade: 'alta',
    });
  }
  if (af.exige_aso && ctx.asoStatus !== 'agendado' && ctx.asoStatus !== 'realizado') {
    t.push({
      chave: `${base}:aso`,
      tipo: 'aso',
      papel: 'dp',
      titulo: 'Garantir ASO de retorno antes da volta (NR-7)',
      descricao: 'Afastamento ≥ 30 dias. Solicitação enviada à clínica pelo portal; acompanhe o agendamento.',
      prazo: addDias(af.retorno_previsto, -1),
      severidade: 'alta',
    });
  }
  if (!ctx.retornoConfirmado && af.status !== 'programado' && diffDias(hojeISO, af.retorno_previsto) <= 2) {
    t.push({
      chave: `${base}:retorno`,
      tipo: 'retorno',
      papel: 'dp',
      titulo: 'Confirmar retorno ao trabalho',
      descricao: af.exige_aso
        ? 'Confirme o retorno somente com ASO de retorno "apto".'
        : 'Confirme com o gestor do turno se o colaborador retornou.',
      prazo: af.retorno_previsto,
      severidade: 'normal',
    });
  }
  return t;
}

/** Chega ao limite de 15 dias nos próximos N dias? (alerta antecipado) */
export function alertaQuinzeDias(af, hojeISO, antecedencia = 3) {
  if (!af.inicio_inss) return false;
  const d = diffDias(hojeISO, af.inicio_inss);
  return d >= 0 && d <= antecedencia;
}
