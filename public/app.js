// reativ.ai — front-end (SPA sem build). Cada perfil vê só o que precisa.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = { me: null, timers: [] };

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (r.status === 401 && path !== '/api/login') { state.me = null; renderLogin(); throw new Error('Sessão expirada'); }
  if (!r.ok) throw new Error(data?.erro || `Erro ${r.status}`);
  return data;
}

function toast(msg, err = false) {
  const el = document.createElement('div');
  el.className = 't' + (err ? ' err' : '');
  el.textContent = msg;
  $('#toast').append(el);
  setTimeout(() => el.remove(), 3800);
}

async function act(fn, ok) {
  try { const r = await fn(); if (ok) toast(ok); return r; } catch (e) { toast(e.message, true); throw e; }
}

// ───────────── formatação ─────────────
const br = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '—');
const brFull = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '—');
const brDT = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso.length <= 16 ? iso + ':00' : iso);
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};
const moeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const num = (v) => Number(v || 0).toLocaleString('pt-BR');

const STATUS = {
  programado: ['Programado', 'info'], ativo: ['Afastado', 'warn'], inss: ['No INSS', 'violet'],
  aguardando_aso: ['Aguardando ASO', 'danger'], retorno_pendente: ['Confirmar retorno', 'info'], encerrado: ['Encerrado', ''],
};
const statusB = (s) => { const [l, c] = STATUS[s] || [s, '']; return `<span class="b ${c}">${esc(l)}</span>`; };
const NAT = { doenca: 'Doença', acidente_trabalho: 'Acidente de trabalho', doenca_ocupacional: 'Doença ocupacional' };
const TIPO_T = { esocial: ['eSocial', 'info'], inss: ['INSS', 'violet'], nexo60: ['60 dias', 'violet'], aso: ['ASO', 'danger'], retorno: ['Retorno', 'brand'],
  folha: ['Ponto/folha', ''], conferir: ['Conferir', 'warn'], atendimento: ['Atendimento', 'danger'] };
const tipoB = (t) => { const [l, c] = TIPO_T[t] || [t, '']; return `<span class="b ${c}">${esc(l)}</span>`; };

function countdown(af) {
  if (af.status === 'encerrado') return '<span class="muted">—</span>';
  const d = af.dias_para_retorno;
  if (d > 0) return `<span class="cd ${d <= 2 ? 'soon' : ''}"><b>${d}</b><span>dia${d > 1 ? 's' : ''}</span></span>`;
  if (d === 0) return '<span class="cd soon"><b>Hoje</b><span>retorno</span></span>';
  return `<span class="cd late"><b>+${-d}</b><span>atraso</span></span>`;
}

function barra(af) {
  const t = af.dias_total || 1;
  const e = (af.dias_empresa / t) * 100;
  return `<div class="bar" title="Empresa: ${af.dias_empresa} dia(s) · INSS: ${af.dias_inss} dia(s)"><div class="e" style="width:${e}%"></div><div class="i" style="width:${100 - e}%"></div></div>`;
}

function tagsAf(af) {
  const t = [];
  if (af.alerta_15) t.push('<span class="b danger">15º dia chegando</span>');
  if (af.possivel_mesma_causa) t.push('<span class="b violet">Soma 60 dias</span>');
  if (af.exige_aso) t.push(`<span class="b ${af.aso?.status === 'agendado' || af.aso?.status === 'realizado' ? 'ok' : 'danger'}">ASO ${af.aso?.status === 'agendado' ? br(af.aso.data_hora) : af.aso?.status === 'realizado' ? 'ok' : 'pendente'}</span>`);
  if (af.esocial_obrigatorio && !af.esocial_enviado_em) t.push(`<span class="b ${af.esocial_prazo < state.me.hoje ? 'danger' : 'info'}">S-2230 até ${br(af.esocial_prazo)}</span>`);
  if (af.natureza !== 'doenca') t.push('<span class="b warn">Acidente/ocupacional</span>');
  return `<div class="tags">${t.join('')}</div>`;
}

function modal(html, onMount) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal">${html}</div>`;
  bg.addEventListener('click', (e) => { if (e.target === bg) bg.remove(); });
  document.body.append(bg);
  const close = () => bg.remove();
  onMount?.(bg, close);
  return close;
}

function fileToBase64(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = rej;
    r.readAsDataURL(file);
  });
}

// ───────────── navegação ─────────────
const NAV = {
  dp: [['painel', 'Painel'], ['validacao', 'Validação de atestados', 'fila'], ['afastamentos', 'Afastamentos'], ['tarefas', 'Tarefas e prazos', 'atrasadas'],
    ['escala', 'Escala de turnos'], ['conversas', 'Conversas'], ['exportar', 'Ponto, folha e eSocial'], ['valor', 'Relatório de valor'],
    ['-', 'Demonstração'], ['simulador', 'Simulador WhatsApp'], ['auditoria', 'Auditoria LGPD']],
  saude: [['saude-fila', 'Validação clínica', 'fila'], ['saude-casos', 'Casos e CID'], ['tarefas', 'Tarefas'], ['-', 'Demonstração'], ['simulador', 'Simulador WhatsApp']],
  clinica: [['clinica', 'Exames de retorno']],
  gestor: [['escala', 'Escala de turnos']],
};
NAV.admin = NAV.dp;
const PAPEL = { dp: 'Departamento Pessoal', saude: 'Saúde ocupacional', clinica: 'Clínica parceira', gestor: 'Gestor de turno', admin: 'Administrador' };

function rotaAtual() {
  const [p, id] = location.hash.replace(/^#\/?/, '').split('/');
  return { p: p || NAV[state.me.papel][0][0], id };
}

function clearTimers() {
  state.timers.forEach(clearInterval);
  state.timers = [];
}

async function render() {
  clearTimers();
  if (!state.me) return renderLogin();
  const { p, id } = rotaAtual();
  const nav = NAV[state.me.papel];
  $('#app').innerHTML = `<div class="shell">
    <aside class="side">
      <div class="brand"><img src="/logo.svg" alt=""><div>reativ.ai<small>${esc(state.me.empresa || state.me.clinica || '')}</small></div></div>
      <nav class="nav">${nav.map(([k, l, c]) => (k === '-' ? `<div class="sep">${esc(l)}</div>`
        : `<a href="#/${k}" class="${p === k || (p === 'afastamento' && k === 'afastamentos') ? 'on' : ''}">${esc(l)}${c ? `<span class="count" data-count="${c}" hidden></span>` : ''}</a>`)).join('')}</nav>
      <div class="foot">${esc(state.me.nome)}<br><span>${esc(PAPEL[state.me.papel])}</span><br>
        <span>${state.me.ia ? '● Leitura por IA ativa' : '○ Leitura IA: modo demo'}</span><br>
        <button class="btn sm" id="sair">Sair</button></div>
    </aside>
    <main class="main" id="view"><div class="spin"></div></main></div>`;
  $('#sair').onclick = async () => { await api('/api/logout', { method: 'POST' }); state.me = null; location.hash = ''; renderLogin(); };
  atualizarContadores();
  const page = PAGES[p];
  try {
    if (page) await page(id);
    else $('#view').innerHTML = '<div class="empty">Página não encontrada.</div>';
  } catch (e) {
    $('#view').innerHTML = `<div class="card empty">${esc(e.message)}</div>`;
  }
}

async function atualizarContadores() {
  const set = (k, n) => { const el = $(`[data-count="${k}"]`); if (el) { el.textContent = n; el.hidden = !n; } };
  try {
    if (['dp', 'admin', 'saude'].includes(state.me.papel)) set('fila', (await api('/api/fila')).length);
    if (['dp', 'admin'].includes(state.me.papel)) {
      const t = await api('/api/tarefas');
      set('atrasadas', t.filter((x) => x.prazo && x.prazo < state.me.hoje).length);
    }
  } catch { /* silencioso */ }
}

window.addEventListener('hashchange', render);

// ───────────── login ─────────────
async function renderLogin() {
  clearTimers();
  let contas = [];
  try { contas = await api('/api/demo/contas'); } catch { /* */ }
  $('#app').innerHTML = `<div class="login">
    <section class="hero">
      <img src="/logo.svg" alt="" width="48">
      <h1>Seu atestado entra.<br>Seu processo sai resolvido.</h1>
      <p>A reativ.ai coordena atestados e afastamentos do primeiro documento até o retorno efetivo do colaborador — prazos, INSS, eSocial e exame de retorno em um só lugar.</p>
      <ul><li>Recebimento por WhatsApp e web, com leitura automática</li><li>Alertas de 15 dias e soma de 60 dias pela mesma causa</li>
      <li>Sigilo médico: o DP nunca vê o diagnóstico</li><li>Agente que orienta o afastado — sem pressão</li></ul>
      <p class="small" style="color:#8fb3aa">MVP de demonstração · todos os dados são fictícios · UFSCar Labs</p>
    </section>
    <section class="formbox"><div class="card">
      <h2>Entrar</h2>
      <form id="lf" class="grid">
        <div><label for="em">E-mail</label><input class="input" id="em" type="email" autocomplete="username" required></div>
        <div><label for="pw">Senha</label><input class="input" id="pw" type="password" autocomplete="current-password" required></div>
        <button class="btn primary" type="submit">Entrar</button>
      </form>
      ${contas.length ? `<div class="demo-acc"><div class="muted small" style="margin-top:6px">Contas de demonstração (acesso rápido):</div>
        ${contas.map((c) => `<button class="btn" data-em="${esc(c.email)}"><span>${esc(c.nome)}</span><span class="b brand">${esc(PAPEL[c.papel])}</span></button>`).join('')}</div>` : ''}
    </div></section></div>`;
  const entrar = async (email, senha) => {
    try {
      await api('/api/login', { method: 'POST', body: { email, senha } });
      state.me = await api('/api/me');
      location.hash = '';
      render();
    } catch (e) { toast(e.message, true); }
  };
  $('#lf').onsubmit = (e) => { e.preventDefault(); entrar($('#em').value, $('#pw').value); };
  $$('[data-em]').forEach((b) => { b.onclick = () => entrar(b.dataset.em, 'demo123'); });
}

// ───────────── páginas ─────────────
const PAGES = {};

PAGES.painel = async () => {
  const d = await api('/api/painel');
  const k = d.kpis;
  const ativos = d.afastamentos.filter((a) => a.status !== 'encerrado');
  $('#view').innerHTML = `
    <div class="top"><div><h1>Painel do DP</h1><div class="muted">Hoje, ${brFull(d.hoje)} · ${esc(state.me.empresa)}</div></div>
      <div class="row"><button class="btn" id="resetDemo" title="Apaga tudo e recria os dados fictícios com datas a partir de hoje">⟲ Recriar demonstração</button><button class="btn" id="job">↻ Rodar rotina diária</button><button class="btn primary" id="novo">+ Receber atestado</button></div></div>
    <div class="grid g4" style="grid-template-columns:repeat(6,1fr)">
      ${kpi(k.afastados_hoje, 'Afastados hoje')}${kpi(k.retornos_7_dias, 'Retornos em 7 dias')}
      ${kpi(k.fila_validacao, 'Atestados para validar', k.fila_validacao ? 'warn' : '', '#/validacao')}
      ${kpi(k.tarefas_atrasadas, 'Prazos atrasados', k.tarefas_atrasadas ? 'alert' : '', '#/tarefas')}
      ${kpi(k.no_inss, 'No INSS')}${kpi(k.alertas_15, 'Chegando ao 15º dia', k.alertas_15 ? 'alert' : '')}
    </div>
    <div class="grid" style="grid-template-columns:1fr 380px;margin-top:14px;align-items:start">
      <div class="card flush"><div class="head"><h2>Afastamentos em curso</h2>
        <div class="legend"><span><i style="background:var(--brand)"></i>Empresa (até 15 dias)</span><span><i style="background:#7c9cf5"></i>INSS</span></div></div>
        <div class="tablewrap"><table><thead><tr><th>Colaborador</th><th>Turno</th><th>Período</th><th>Responsabilidade</th><th>Retorno</th><th>Pendências</th></tr></thead>
        <tbody>${ativos.map((a) => `<tr class="click" data-af="${a.id}">
          <td><b>${esc(a.funcionario)}</b><div class="small muted">${esc(a.setor)} · mat. ${esc(a.matricula)}</div></td>
          <td>${esc(a.turno)}</td>
          <td class="mono">${br(a.inicio)} → ${br(a.fim)}<div class="small muted">${a.dia_do_afastamento ? `dia ${a.dia_do_afastamento} de ${a.dias_total}` : `${a.dias_total} dias`}</div></td>
          <td>${barra(a)}<div class="small muted">${a.dias_empresa}d empresa${a.dias_inss ? ` · ${a.dias_inss}d INSS` : ''}</div></td>
          <td>${countdown(a)}<div class="small muted">${br(a.retorno_previsto)}</div></td>
          <td>${statusB(a.status)} ${tagsAf(a)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Nenhum afastamento em curso.</td></tr>'}</tbody></table></div></div>
      <div class="card flush"><div class="head"><h2>Atenção</h2><a href="#/tarefas" class="small">ver todas</a></div>
        <div class="list">${d.tarefas.map(tarefaItem).join('') || '<div class="empty">Nada pendente. 🎉</div>'}</div></div>
    </div>`;
  $$('[data-af]').forEach((tr) => { tr.onclick = () => { location.hash = `#/afastamento/${tr.dataset.af}`; }; });
  bindTarefas(() => PAGES.painel());
  $('#novo').onclick = modalNovoAtestado;
  $('#resetDemo').onclick = async () => {
    if (!window.confirm('Apagar todos os dados e recriar a demonstração com datas a partir de hoje? Leva alguns segundos e você precisará entrar de novo.')) return;
    const btn = $('#resetDemo');
    btn.disabled = true;
    btn.textContent = 'Recriando…';
    try {
      await act(() => api('/api/admin/reset-demo', { method: 'POST' }));
    } catch {
      btn.disabled = false;
      btn.textContent = '⟲ Recriar demonstração';
      return;
    }
    location.hash = '';
    location.reload();
  };
  $('#job').onclick = async () => {
    const r = await act(() => api('/api/admin/recalcular', { method: 'POST' }));
    toast(`Rotina executada: ${r.funcionarios} colaboradores recalculados, ${r.lembretes} lembrete(s) enviados.`);
    PAGES.painel();
  };
};

function kpi(v, l, cls = '', href) {
  const inner = `<div class="v">${typeof v === 'number' ? num(v) : esc(v)}</div><div class="l">${esc(l)}</div>`;
  return href ? `<a class="card kpi ${cls}" href="${href}" style="color:inherit;text-decoration:none">${inner}</a>` : `<div class="card kpi ${cls}">${inner}</div>`;
}

function tarefaItem(t) {
  const atras = t.prazo && t.prazo < state.me.hoje;
  const link = t.afastamento_id ? `#/afastamento/${t.afastamento_id}` : t.tipo === 'atendimento' ? '#/conversas' : t.atestado_id ? '#/validacao' : '';
  return `<div class="it sev-${esc(t.severidade)}"><div style="min-width:0">
      <div class="row" style="gap:6px">${tipoB(t.tipo)}<b>${esc(t.titulo)}</b></div>
      <div class="small muted">${esc(t.funcionario || '')}${t.prazo ? ` · prazo <b style="color:${atras ? 'var(--danger)' : 'inherit'}">${brFull(t.prazo)}${atras ? ' (atrasado)' : ''}</b>` : ''}</div>
      ${t.descricao ? `<div class="small" style="margin-top:3px">${esc(t.descricao)}</div>` : ''}
    </div><div class="row" style="gap:4px;flex-wrap:nowrap">${link ? `<a class="btn sm" href="${link}">Abrir</a>` : ''}
      ${['folha', 'esocial', 'aso', 'retorno'].includes(t.tipo) ? '' : `<button class="btn sm" data-done="${t.id}">Concluir</button>`}</div></div>`;
}

function bindTarefas(reload) {
  $$('[data-done]').forEach((b) => {
    b.onclick = async (e) => {
      e.stopPropagation();
      await act(() => api(`/api/tarefas/${b.dataset.done}/concluir`, { method: 'POST' }), 'Tarefa concluída');
      reload();
      atualizarContadores();
    };
  });
}

// Recebimento pelo painel web
function modalNovoAtestado() {
  modal(`<h2>Receber atestado</h2>
    <p class="muted small">Envie a foto/PDF recebida por e-mail ou entregue em papel. A leitura automática preenche os campos e você só confere.</p>
    <div class="grid">
      <div><label>Colaborador</label><input class="input" id="busca" placeholder="Buscar por nome ou matrícula" autocomplete="off"><div id="res" class="list"></div>
        <input type="hidden" id="fid"></div>
      <div><label>Arquivo (JPG, PNG, PDF)</label><input class="input" type="file" id="arq" accept="image/*,application/pdf"></div>
      <div class="notice">Sem foto à mão? <button class="btn sm" id="fict">Gerar atestado fictício</button> para o colaborador selecionado.</div>
      <div class="row" style="justify-content:flex-end"><button class="btn" id="cx">Cancelar</button><button class="btn primary" id="ok">Enviar para leitura</button></div>
    </div>`, (root, close) => {
    let ficticio = null;
    const busca = $('#busca', root);
    let tmr;
    busca.oninput = () => {
      clearTimeout(tmr);
      tmr = setTimeout(async () => {
        const r = await api(`/api/funcionarios?busca=${encodeURIComponent(busca.value)}`);
        $('#res', root).innerHTML = r.slice(0, 6).map((f) => `<div class="it click" data-f="${f.id}" data-n="${esc(f.nome)}"><span>${esc(f.nome)}</span><span class="small muted">${esc(f.matricula)} · ${esc(f.setor)}</span></div>`).join('');
        $$('[data-f]', root).forEach((it) => { it.onclick = () => { $('#fid', root).value = it.dataset.f; busca.value = it.dataset.n; $('#res', root).innerHTML = ''; }; });
      }, 200);
    };
    $('#cx', root).onclick = close;
    $('#fict', root).onclick = async () => {
      if (!$('#fid', root).value) return toast('Selecione o colaborador primeiro', true);
      ficticio = await api('/api/sim/atestado-ficticio', { method: 'POST', body: { funcionario_id: Number($('#fid', root).value), cenario: 'medio' } });
      toast('Atestado fictício gerado — clique em "Enviar para leitura".');
    };
    $('#ok', root).onclick = async () => {
      const f = $('#arq', root).files[0];
      let body;
      if (f) body = { arquivo_base64: await fileToBase64(f), mime: f.type || 'application/octet-stream' };
      else if (ficticio) body = ficticio;
      else return toast('Escolha um arquivo', true);
      body.funcionario_id = $('#fid', root).value || null;
      $('#ok', root).disabled = true;
      $('#ok', root).innerHTML = '<span class="spin"></span> Lendo…';
      try {
        const at = await api('/api/atestados', { method: 'POST', body });
        close();
        toast(at.fila === 'saude' ? 'Atestado com dado clínico: enviado à fila da Saúde.' : 'Atestado lido. Confira os campos.');
        location.hash = at.fila === 'saude' ? '#/validacao' : `#/validacao/${at.id}`;
      } catch (e) { toast(e.message, true); $('#ok', root).disabled = false; $('#ok', root).textContent = 'Enviar para leitura'; }
    };
  });
}

// ───────────── validação (DP e Saúde) ─────────────
const MOTIVOS_REJ = ['Imagem ilegível', 'Atestado de outra pessoa', 'Sem assinatura/carimbo do médico', 'Documento não é atestado', 'Duplicado'];

async function paginaValidacao(id, saude) {
  const fila = await api('/api/fila');
  const sel = id ? Number(id) : fila[0]?.id;
  $('#view').innerHTML = `<div class="top"><div><h1>${saude ? 'Validação clínica' : 'Validação de atestados'}</h1>
      <div class="muted">${saude ? 'Atestados com CID: só a Saúde vê a imagem e o diagnóstico. Cada acesso é registrado.' : 'Confira os campos lidos automaticamente. Atestados com CID vão direto para a Saúde.'}</div></div>
      ${saude ? '' : '<button class="btn primary" id="novo">+ Receber atestado</button>'}</div>
    <div class="split"><div class="card flush"><div class="head"><h2>Na fila (${fila.length})</h2></div><div class="list">
      ${fila.map((a) => `<a class="it click ${a.id === sel ? 'sel' : ''}" href="#/${saude ? 'saude-fila' : 'validacao'}/${a.id}" style="color:inherit;text-decoration:none">
        <div><b>${esc(a.funcionario || 'Colaborador não identificado')}</b><div class="small muted">${esc(canalTxt(a.canal))} · ${brDT(a.recebido_em)}</div></div>
        ${a.fraude_status === 'conferir' ? '<span class="b warn">conferir</span>' : '<span class="b ok">ok</span>'}</a>`).join('') || '<div class="empty">Fila vazia. 🎉</div>'}
    </div></div><div id="det">${sel ? '<div class="spin"></div>' : '<div class="card empty">Selecione um atestado.</div>'}</div></div>`;
  $('#novo') && ($('#novo').onclick = modalNovoAtestado);
  if (sel) await detalheAtestado(sel, saude);
}

const canalTxt = (c) => ({ whatsapp: 'WhatsApp', whatsapp_sim: 'WhatsApp (simulador)', web: 'Painel web' }[c] || c);

async function detalheAtestado(id, saude) {
  const a = await api(`/api/atestados/${id}`);
  const inicio = Date.now();
  const fonte = { demo: 'Leitura automática (demo)', claude: 'Leitura automática por IA', manual: 'Preenchimento manual', erro: 'Leitura falhou — preencha' }[a.extracao_fonte] || a.extracao_fonte;
  $('#det').innerHTML = `<div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:12px">
      <div><h2 style="margin:0">${esc(a.funcionario || 'Colaborador não identificado')}</h2>
        <div class="small muted">Recebido via ${esc(canalTxt(a.canal))} em ${brDT(a.recebido_em)} · ${esc(fonte)}${a.confianca ? ` (${Math.round(a.confianca * 100)}% confiança)` : ''}</div></div>
      ${a.status !== 'pendente' ? `<span class="b">${esc(a.status)}</span>` : ''}</div>
    <div class="grid g2">
      <div>${a.imagem_url ? `<div class="doc"><img src="${a.imagem_url}" alt="Imagem do atestado"></div>`
        : `<div class="doc lock"><div>🔒<b>Imagem restrita</b>O documento contém dado clínico (CID). Apenas a Saúde ocupacional visualiza.</div></div>`}</div>
      <div class="grid" style="align-content:start">
        ${saude ? '<div class="notice violet">Você está acessando dado clínico sigiloso. Este acesso foi registrado na auditoria.</div>' : ''}
        <div class="form">
          <div class="full"><label>Colaborador</label><input class="input" id="v_busca" value="${esc(a.funcionario || '')}" autocomplete="off" placeholder="Buscar colaborador"><div id="v_res" class="list"></div><input type="hidden" id="v_fid" value="${a.funcionario_id || ''}"></div>
          <div><label>Data de emissão</label><input class="input" type="date" id="v_emi" value="${esc(a.data_emissao || '')}"></div>
          <div><label>Início do afastamento</label><input class="input" type="date" id="v_ini" value="${esc(a.data_inicio || '')}"></div>
          <div><label>Dias</label><input class="input" type="number" min="1" id="v_dias" value="${esc(a.dias || '')}"></div>
          <div><label>Natureza</label><select class="input" id="v_nat">${Object.entries(NAT).map(([k, l]) => `<option value="${k}" ${a.natureza === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          <div class="full"><label>Médico</label><input class="input" id="v_med" value="${esc(a.medico_nome || '')}"></div>
          <div><label>CRM</label><input class="input" id="v_crm" value="${esc(a.crm || '')}"></div>
          <div><label>UF</label><input class="input" id="v_uf" maxlength="2" value="${esc(a.crm_uf || '')}"></div>
          ${saude ? `<div class="full"><label>CID-10 (sigiloso)</label><input class="input" id="v_cid" value="${esc(a.cid || '')}" placeholder="ex.: M54.5"></div>` : ''}
        </div>
        <div id="calc" class="notice"></div>
        <div><h3>Checklist antifraude</h3><ul class="checks">${a.fraude_motivos.length ? a.fraude_motivos.map((m) => `<li>⚠ ${esc(m)}</li>`).join('')
          : '<li class="ok">✓ CRM ativo, datas coerentes, sem duplicidade e sem sinais de edição</li>'}</ul>
          <div class="small muted" style="margin-top:4px">O checklist indica o que conferir — não é acusação. Em caso de dúvida, fale com o colaborador.</div></div>
        ${a.anteriores?.length ? `<div class="small muted">Atestados validados nos últimos 90 dias: ${a.anteriores.map((x) => `${br(x.data_inicio)} (${x.dias}d)`).join(', ')}</div>` : ''}
        ${a.status === 'pendente' ? `<div class="row" style="justify-content:flex-end"><button class="btn danger" id="rej">Rejeitar</button><button class="btn primary" id="val">✓ Validar e gerar prazos</button></div>` : ''}
      </div></div></div>`;

  const recalc = () => {
    const ini = $('#v_ini').value;
    const dias = Number($('#v_dias').value);
    if (!ini || !dias) { $('#calc').textContent = 'Informe início e dias para ver o cálculo.'; return; }
    const d = new Date(ini + 'T00:00:00Z');
    const fim = new Date(d); fim.setUTCDate(fim.getUTCDate() + dias - 1);
    const ret = new Date(d); ret.setUTCDate(ret.getUTCDate() + dias);
    $('#calc').innerHTML = `Afastamento de <b>${brFull(ini)}</b> a <b>${brFull(fim.toISOString())}</b> · retorno em <b>${brFull(ret.toISOString())}</b>.
      ${dias > 15 ? ' Passa de 15 dias: a partir do 16º dia é INSS (perícia).' : ''}${dias >= 30 ? ' Exige ASO de retorno (NR-7).' : ''}
      <span class="muted">A soma com atestados anteriores da mesma causa (60 dias) é calculada ao validar.</span>`;
  };
  ['v_ini', 'v_dias'].forEach((i) => { $('#' + i).oninput = recalc; });
  recalc();

  let tmr;
  $('#v_busca').oninput = () => {
    clearTimeout(tmr);
    tmr = setTimeout(async () => {
      const r = await api(`/api/funcionarios?busca=${encodeURIComponent($('#v_busca').value)}`).catch(() => []);
      $('#v_res').innerHTML = r.slice(0, 5).map((f) => `<div class="it click" data-f="${f.id}" data-n="${esc(f.nome)}"><span>${esc(f.nome)}</span><span class="small muted">${esc(f.matricula)}</span></div>`).join('');
      $$('#v_res [data-f]').forEach((it) => { it.onclick = () => { $('#v_fid').value = it.dataset.f; $('#v_busca').value = it.dataset.n; $('#v_res').innerHTML = ''; }; });
    }, 200);
  };

  $('#val') && ($('#val').onclick = async () => {
    const body = {
      funcionario_id: Number($('#v_fid').value) || null, data_emissao: $('#v_emi').value || null, data_inicio: $('#v_ini').value,
      dias: Number($('#v_dias').value), natureza: $('#v_nat').value, medico_nome: $('#v_med').value, crm: $('#v_crm').value, crm_uf: $('#v_uf').value,
      tempo_validacao_s: Math.round((Date.now() - inicio) / 1000),
    };
    if (saude) body.cid = $('#v_cid').value;
    const r = await act(() => api(`/api/atestados/${id}/validar`, { method: 'POST', body }), 'Atestado validado — prazos e tarefas gerados');
    atualizarContadores();
    if (!saude && r.afastamento_id) location.hash = `#/afastamento/${r.afastamento_id}`;
    else location.hash = saude ? '#/saude-fila' : '#/validacao';
  });
  $('#rej') && ($('#rej').onclick = () => {
    modal(`<h2>Rejeitar atestado</h2><p class="small muted">O colaborador recebe uma mensagem gentil pedindo reenvio. Evite termos acusatórios.</p>
      <div class="grid">${MOTIVOS_REJ.map((m) => `<label style="color:var(--text);font-size:14px"><input type="radio" name="mr" value="${esc(m)}"> ${esc(m)}</label>`).join('')}
      <input class="input" id="mr_o" placeholder="Outro motivo"><div class="row" style="justify-content:flex-end"><button class="btn" id="c">Cancelar</button><button class="btn danger" id="o">Rejeitar</button></div></div>`,
    (root, close) => {
      $('#c', root).onclick = close;
      $('#o', root).onclick = async () => {
        const motivo = $('#mr_o', root).value || $('input[name=mr]:checked', root)?.value;
        if (!motivo) return toast('Escolha um motivo', true);
        await act(() => api(`/api/atestados/${id}/rejeitar`, { method: 'POST', body: { motivo } }), 'Atestado rejeitado — colaborador avisado');
        close();
        atualizarContadores();
        location.hash = saude ? '#/saude-fila' : '#/validacao';
        render();
      };
    });
  });
}

PAGES.validacao = (id) => paginaValidacao(id, false);
PAGES['saude-fila'] = (id) => paginaValidacao(id, true);

// ───────────── afastamentos ─────────────
PAGES.afastamentos = async () => {
  const filtros = [['abertos', 'Em aberto'], ['', 'Todos'], ['inss', 'No INSS'], ['aguardando_aso', 'Aguardando ASO'], ['retorno_pendente', 'Confirmar retorno'], ['encerrado', 'Encerrados']];
  const f = sessionStorage.getItem('filtroAf') ?? 'abertos';
  const rows = await api(`/api/afastamentos?status=${f}`);
  $('#view').innerHTML = `<div class="top"><div><h1>Afastamentos</h1><div class="muted">Cada afastamento junta atestados contínuos e aplica as regras de 15 e 60 dias.</div></div>
    <div class="pill-tabs">${filtros.map(([k, l]) => `<button data-f="${k}" class="${k === f ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="card flush"><div class="tablewrap"><table><thead><tr><th>Colaborador</th><th>Período</th><th>Dias</th><th>Natureza</th><th>Retorno</th><th>Status</th><th>Pendências</th></tr></thead>
    <tbody>${rows.map((a) => `<tr class="click" data-af="${a.id}"><td><b>${esc(a.funcionario)}</b><div class="small muted">${esc(a.setor)} · turno ${esc(a.turno)}</div></td>
      <td class="mono">${brFull(a.inicio)} → ${brFull(a.fim)}</td><td class="mono">${a.dias_total} <span class="small muted">(${a.dias_empresa}E${a.dias_inss ? `/${a.dias_inss}I` : ''})</span></td>
      <td>${esc(NAT[a.natureza])}</td><td>${countdown(a)}</td><td>${statusB(a.status)}</td><td>${tagsAf(a)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Nenhum registro.</td></tr>'}</tbody></table></div></div>`;
  $$('[data-f]').forEach((b) => { b.onclick = () => { sessionStorage.setItem('filtroAf', b.dataset.f); PAGES.afastamentos(); }; });
  $$('[data-af]').forEach((tr) => { tr.onclick = () => { location.hash = `#/afastamento/${tr.dataset.af}`; }; });
};

PAGES.afastamento = async (id) => {
  const d = await api(`/api/afastamentos/${id}`);
  const a = d.afastamento;
  const h = state.me.hoje;
  const pts = [
    ['Início', a.inicio, a.inicio <= h, ''],
    ...(a.inicio_inss ? [['16º dia · INSS', a.inicio_inss, a.inicio_inss <= h, 'inss']] : []),
    ['Fim do atestado', a.fim, a.fim <= h, ''],
    ...(a.exige_aso ? [['ASO de retorno', a.aso?.data_hora?.slice(0, 10), a.aso?.status === 'realizado', '']] : []),
    ['Retorno', a.retorno_previsto, Boolean(a.retorno_confirmado_em), ''],
  ];
  $('#view').innerHTML = `<div class="top"><div><a href="#/afastamentos" class="small">← Afastamentos</a><h1>${esc(d.funcionario.nome)}</h1>
      <div class="muted">${esc(d.funcionario.cargo)} · ${esc(d.funcionario.setor)} · turno ${esc(d.funcionario.turno)} · mat. ${esc(d.funcionario.matricula)}</div></div>
      <div class="row">${statusB(a.status)} ${countdown(a)}</div></div>
    ${a.possivel_mesma_causa ? `<div class="notice violet" style="margin-bottom:14px"><b>Possível mesma causa em 60 dias.</b> Há afastamento anterior que pode ter a mesma causa. Por sigilo, o diagnóstico não é exibido ao DP; a Saúde ocupacional foi acionada para confirmar. Pela regra, a empresa paga só o que falta para completar 15 dias (${a.dias_empresa} dia(s) aqui) e o restante é do INSS.</div>` : ''}
    <div class="grid g2">
      <div class="card"><h2>Linha do tempo</h2><div class="tl">${pts.map(([l, dt, done, c]) => `<div class="p ${done ? 'done' : ''} ${c}"><i></i><b>${esc(l)}</b><div class="muted mono">${dt ? brFull(dt) : 'a definir'}</div></div>`).join('')}</div>
        <h3 style="margin-top:20px">Quem paga</h3>${barra(a)}<div class="legend" style="margin-top:6px"><span><i style="background:var(--brand)"></i>Empresa: ${a.dias_empresa} dia(s)</span><span><i style="background:#7c9cf5"></i>INSS: ${a.dias_inss} dia(s)${a.inicio_inss ? ` a partir de ${brFull(a.inicio_inss)}` : ''}</span></div>
        <div class="small muted" style="margin-top:8px">Natureza: ${esc(NAT[a.natureza])} · ${a.dias_total} dias no total</div></div>
      <div class="card"><h2>Obrigações</h2><div class="list">
        <div class="it"><div><b>eSocial S-2230</b><div class="small muted">${a.esocial_obrigatorio ? (a.esocial_enviado_em ? `Enviado em ${brDT(a.esocial_enviado_em)}` : `Prazo: ${brFull(a.esocial_prazo)}${a.esocial_prazo < h ? ' — ATRASADO' : ''}`) : 'Não obrigatório (doença até 15 dias)'}</div></div>
          ${a.esocial_obrigatorio && !a.esocial_enviado_em ? '<button class="btn sm" id="esoc">Marcar enviado</button>' : a.esocial_obrigatorio ? '<span class="b ok">ok</span>' : ''}</div>
        <div class="it"><div><b>ASO de retorno (NR-7)</b><div class="small muted">${!a.exige_aso ? 'Não exigido (menos de 30 dias)' : a.aso?.status === 'realizado' ? `Realizado — resultado: ${esc(a.aso.resultado)}` : a.aso?.status === 'agendado' ? `Agendado: ${brDT(a.aso.data_hora)}` : 'Solicitado à clínica — aguardando data'}</div></div>
          ${a.exige_aso && a.aso && a.aso.status !== 'realizado' ? `<button class="btn sm" id="aso">${a.aso.status === 'agendado' ? 'Reagendar' : 'Agendar'}</button>` : ''}</div>
        <div class="it"><div><b>Retorno ao trabalho</b><div class="small muted">${a.retorno_confirmado_em ? `Confirmado em ${brDT(a.retorno_confirmado_em)}` : `Previsto para ${brFull(a.retorno_previsto)}`}</div></div>
          ${!a.retorno_confirmado_em && a.status !== 'programado' ? '<button class="btn sm primary" id="ret">Confirmar retorno</button>' : ''}</div>
      </div></div>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card flush"><div class="head"><h2>Tarefas</h2></div><div class="list">${d.tarefas.map((t) => `<div class="it"><div>${tipoB(t.tipo)} <b>${esc(t.titulo)}</b><div class="small muted">${t.prazo ? `prazo ${brFull(t.prazo)} · ` : ''}${esc(t.status)}</div></div>
        ${t.status === 'aberta' && !['folha', 'esocial', 'aso', 'retorno', 'nexo60'].includes(t.tipo) ? `<button class="btn sm" data-done="${t.id}">Concluir</button>` : t.status !== 'aberta' ? '<span class="b ok">✓</span>' : ''}</div>`).join('') || '<div class="empty">Sem tarefas.</div>'}</div></div>
      <div class="card flush"><div class="head"><h2>Atestados</h2></div><div class="list">${d.atestados.map((t) => `<div class="it"><div><b class="mono">${brFull(t.data_inicio)} · ${t.dias} dia(s)</b>
        <div class="small muted">${esc(t.medico_nome || '')} · CRM ${esc(t.crm || '?')}/${esc(t.crm_uf || '')} · ${esc(canalTxt(t.canal))}${t.tem_dado_clinico ? ' · 🔒 contém CID' : ''}</div>
        ${t.fraude_motivos.length ? `<div class="small" style="color:var(--warn)">⚠ ${esc(t.fraude_motivos.join(' • '))}</div>` : ''}</div>
        ${t.imagem_url ? `<a class="btn sm" href="${t.imagem_url}" target="_blank" rel="noopener">Ver</a>` : ''}</div>`).join('')}</div></div>
    </div>
    ${d.historico.length ? `<div class="card flush" style="margin-top:14px"><div class="head"><h2>Histórico do colaborador</h2></div><table><tbody>${d.historico.map((x) => `<tr class="click" data-af="${x.id}"><td class="mono">${brFull(x.inicio)} → ${brFull(x.fim)}</td><td>${x.dias_total} dias</td><td>${statusB(x.status)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  const reload = () => PAGES.afastamento(id);
  bindTarefas(reload);
  $$('[data-af]').forEach((tr) => { tr.onclick = () => { location.hash = `#/afastamento/${tr.dataset.af}`; }; });
  $('#esoc') && ($('#esoc').onclick = async () => { await act(() => api(`/api/afastamentos/${id}/esocial-enviado`, { method: 'POST' }), 'S-2230 marcado como enviado'); reload(); });
  $('#ret') && ($('#ret').onclick = async () => { await act(() => api(`/api/afastamentos/${id}/confirmar-retorno`, { method: 'POST' }), 'Retorno confirmado'); reload(); });
  $('#aso') && ($('#aso').onclick = () => modalAgendar(a.aso.id, reload));
};

function modalAgendar(agId, reload) {
  const amanha = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  modal(`<h2>Agendar ASO de retorno</h2><p class="small muted">O colaborador recebe a data por WhatsApp e um lembrete na véspera.</p>
    <div class="grid"><input class="input" type="datetime-local" id="dt" value="${amanha}T08:00"><div class="row" style="justify-content:flex-end"><button class="btn" id="c">Cancelar</button><button class="btn primary" id="o">Agendar</button></div></div>`,
  (root, close) => {
    $('#c', root).onclick = close;
    $('#o', root).onclick = async () => {
      await act(() => api(`/api/clinica/agendamentos/${agId}/agendar`, { method: 'POST', body: { data_hora: $('#dt', root).value } }), 'ASO agendado e colaborador avisado');
      close();
      reload();
    };
  });
}

// ───────────── tarefas ─────────────
PAGES.tarefas = async () => {
  const papel = state.me.papel === 'admin' ? (sessionStorage.getItem('papelT') || 'dp') : state.me.papel;
  const ts = await api(`/api/tarefas?papel=${papel}`);
  const h = state.me.hoje;
  const em7 = new Date(new Date(h).getTime() + 7 * 86400000).toISOString().slice(0, 10);
  const grupos = [
    ['Atrasadas', ts.filter((t) => t.prazo && t.prazo < h)],
    ['Hoje', ts.filter((t) => t.prazo === h)],
    ['Próximos 7 dias', ts.filter((t) => t.prazo > h && t.prazo <= em7)],
    ['Depois / sem prazo', ts.filter((t) => !t.prazo || t.prazo > em7)],
  ];
  $('#view').innerHTML = `<div class="top"><div><h1>Tarefas e prazos</h1><div class="muted">Geradas automaticamente pelas regras (eSocial, INSS, ASO, retorno, folha). Elas se resolvem sozinhas quando a ação é registrada.</div></div>
    ${state.me.papel === 'admin' ? `<div class="pill-tabs"><button data-p="dp" class="${papel === 'dp' ? 'on' : ''}">DP</button><button data-p="saude" class="${papel === 'saude' ? 'on' : ''}">Saúde</button></div>` : ''}</div>
    <div class="grid g2">${grupos.map(([l, arr]) => `<div class="card flush"><div class="head"><h2>${l}</h2><span class="b ${l === 'Atrasadas' && arr.length ? 'danger' : ''}">${arr.length}</span></div>
      <div class="list">${arr.map(tarefaItem).join('') || '<div class="empty">Nada aqui.</div>'}</div></div>`).join('')}</div>`;
  bindTarefas(() => PAGES.tarefas());
  $$('[data-p]').forEach((b) => { b.onclick = () => { sessionStorage.setItem('papelT', b.dataset.p); PAGES.tarefas(); }; });
};

// ───────────── escala ─────────────
PAGES.escala = async () => {
  const dias = Number(sessionStorage.getItem('escDias') || 14);
  const e = await api(`/api/escala?dias=${dias}`);
  const sem = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const nivel = (n, ef) => { const p = n / ef; return n === 0 ? 'h0' : p < 0.02 ? 'h1' : p < 0.04 ? 'h2' : 'h3'; };
  $('#view').innerHTML = `<div class="top"><div><h1>Escala de turnos</h1><div class="muted">Quem está fora e quando volta — para montar a escala com antecedência. Sem informações de saúde.</div></div>
    <div class="pill-tabs"><button data-d="7" class="${dias === 7 ? 'on' : ''}">7 dias</button><button data-d="14" class="${dias === 14 ? 'on' : ''}">14 dias</button><button data-d="28" class="${dias === 28 ? 'on' : ''}">28 dias</button></div></div>
    <div class="card flush"><div class="head"><h2>Ausências previstas por turno</h2><span class="small muted">número de pessoas afastadas no dia</span></div>
      <div class="tablewrap"><table class="heat"><thead><tr><th class="t">Turno</th>${e.datas.map((d) => `<th>${sem[new Date(d + 'T12:00:00').getDay()]}<br>${br(d)}</th>`).join('')}</tr></thead>
      <tbody>${e.turnos.map((t) => `<tr><th class="t">Turno ${esc(t.turno)}<div class="small muted" style="text-transform:none">${t.efetivo} pessoas</div></th>
        ${t.ausentes_por_dia.map((n) => `<td class="${nivel(n, t.efetivo)}">${n}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>
    <div class="card flush" style="margin-top:14px"><div class="head"><h2>Pessoas fora no período</h2></div><div class="tablewrap"><table><thead><tr><th>Nome</th><th>Turno</th><th>Setor</th><th>Saiu em</th><th>Volta em</th></tr></thead>
      <tbody>${e.pessoas.map((p) => `<tr><td><b>${esc(p.nome)}</b></td><td>${esc(p.turno)}</td><td>${esc(p.setor)}</td><td class="mono">${brFull(p.inicio)}</td>
        <td class="mono">${brFull(p.retorno_previsto)} ${p.aguardando_exame ? '<span class="b warn">aguarda exame de retorno</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">Ninguém fora no período.</td></tr>'}</tbody></table></div></div>`;
  $$('[data-d]').forEach((b) => { b.onclick = () => { sessionStorage.setItem('escDias', b.dataset.d); PAGES.escala(); }; });
};

// ───────────── conversas ─────────────
PAGES.conversas = async (tel) => {
  const cs = await api('/api/conversas');
  const sel = tel ? decodeURIComponent(tel) : cs[0]?.telefone;
  $('#view').innerHTML = `<div class="top"><div><h1>Conversas</h1><div class="muted">Mensagens do agente com os colaboradores. Quando alguém pede o RH, o agente pausa e você responde por aqui.</div></div></div>
    <div class="split"><div class="card flush"><div class="list" style="max-height:600px;overflow-y:auto">${cs.map((c) => `<a class="it click ${c.telefone === sel ? 'sel' : ''}" style="color:inherit;text-decoration:none" href="#/conversas/${encodeURIComponent(c.telefone)}">
      <div style="min-width:0"><b>${esc(c.nome || c.telefone)}</b><div class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px">${esc(c.ultima || '📎 anexo')}</div></div>
      ${c.estado === 'humano' ? '<span class="b danger">aguarda RH</span>' : ''}</a>`).join('') || '<div class="empty">Nenhuma conversa ainda. Use o Simulador.</div>'}</div></div>
      <div class="card flush convo">${sel ? `<div class="head"><h2>${esc(cs.find((c) => c.telefone === sel)?.nome || sel)}</h2>
        ${cs.find((c) => c.telefone === sel)?.estado === 'humano' ? '<button class="btn sm" id="dev">Devolver ao agente</button>' : '<span class="small muted">agente automático ativo</span>'}</div>
        <div class="chat" id="chat"></div><form class="chat-in" id="rf"><input id="rt" placeholder="Responder como RH…" autocomplete="off"><button class="btn primary" title="Enviar">➤</button></form>` : '<div class="empty">Selecione uma conversa.</div>'}</div></div>`;
  if (!sel) return;
  let ult = 0;
  const carregar = async () => {
    const ms = await api(`/api/conversas/${encodeURIComponent(sel)}`);
    if (ms.length && ms[ms.length - 1].id === ult) return;
    ult = ms.length ? ms[ms.length - 1].id : 0;
    $('#chat').innerHTML = ms.map(bolha).join('');
    $('#chat').scrollTop = 1e9;
  };
  await carregar();
  state.timers.push(setInterval(carregar, 3000));
  $('#rf').onsubmit = async (e) => {
    e.preventDefault();
    const texto = $('#rt').value.trim();
    if (!texto) return;
    $('#rt').value = '';
    await act(() => api(`/api/conversas/${encodeURIComponent(sel)}/responder`, { method: 'POST', body: { texto } }));
    carregar();
  };
  $('#dev') && ($('#dev').onclick = async () => { await act(() => api(`/api/conversas/${encodeURIComponent(sel)}/devolver`, { method: 'POST' }), 'Conversa devolvida ao agente'); PAGES.conversas(tel); });
};

function bolha(m) {
  const who = m.direcao === 'out' ? (m.autor === 'rh' ? 'RH' : 'Agente reativ.ai') : '';
  const txt = esc(m.texto || '').replace(/\*(.+?)\*/g, '<b>$1</b>');
  return `<div class="msg ${m.direcao} ${m.autor === 'rh' ? 'rh' : ''}">${who ? `<span class="who">${who}</span>` : ''}${m.tem_anexo ? '📎 <i>atestado enviado</i>\n' : ''}${txt}<span class="t">${new Date(m.criado_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span></div>`;
}

// ───────────── exportações ─────────────
PAGES.exportar = async () => {
  const h = state.me.hoje;
  const de = sessionStorage.getItem('expDe') || new Date(new Date(h).getTime() - 30 * 86400000).toISOString().slice(0, 10);
  const ate = sessionStorage.getItem('expAte') || h;
  const pend = sessionStorage.getItem('expPend') !== '0';
  const qs = `de=${de}&ate=${ate}&pendentes=${pend ? 1 : 0}`;
  const [folha, s2230] = await Promise.all([api(`/api/exportar/folha?${qs}`), api('/api/exportar/s2230')]);
  $('#view').innerHTML = `<div class="top"><div><h1>Ponto, folha e eSocial</h1><div class="muted">Sem integração no MVP: exporte os dados prontos e marque o que já foi lançado. Nada de digitar três vezes.</div></div></div>
    <div class="card flush"><div class="head"><h2>Ausências para ponto e folha</h2>
      <div class="row"><input class="input" type="date" id="de" value="${de}" style="width:auto"><input class="input" type="date" id="ate" value="${ate}" style="width:auto">
      <label style="margin:0;color:var(--text)"><input type="checkbox" id="pend" ${pend ? 'checked' : ''}> só não lançados</label>
      <a class="btn" href="/api/exportar/folha.csv?${qs}">⬇ CSV</a><button class="btn primary" id="marcar" ${folha.some((f) => f.lancado === 'não') ? '' : 'disabled'}>Marcar ${folha.filter((f) => f.lancado === 'não').length} como lançados</button></div></div>
      <div class="tablewrap"><table><thead><tr><th>Matrícula</th><th>Nome</th><th>Setor</th><th>Início</th><th>Fim</th><th>Dias</th><th>Código</th><th>Lançado</th></tr></thead>
      <tbody>${folha.map((f) => `<tr><td class="mono">${esc(f.matricula)}</td><td>${esc(f.nome)}</td><td>${esc(f.setor)}</td><td class="mono">${brFull(f.inicio)}</td><td class="mono">${brFull(f.fim)}</td>
        <td>${f.dias}</td><td><span class="b">${esc(f.codigo)}</span></td><td>${f.lancado === 'sim' ? '<span class="b ok">sim</span>' : '<span class="b warn">não</span>'}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">Nada no período.</td></tr>'}</tbody></table></div></div>
    <div class="card flush" style="margin-top:14px"><div class="head"><h2>Checklist eSocial — S-2230 (afastamento temporário)</h2><a class="btn" href="/api/exportar/s2230.csv">⬇ CSV</a></div>
      <div class="tablewrap"><table><thead><tr><th>Colaborador</th><th>codMotAfast</th><th>dtIniAfast</th><th>dtTermAfast</th><th>Prazo</th><th>Situação</th><th></th></tr></thead>
      <tbody>${s2230.map((s) => `<tr><td><b>${esc(s.nome)}</b><div class="small muted">${esc(s.matricula)} · CPF ${esc(s.cpf)}</div>${s.observacao ? `<div class="small" style="color:var(--violet)">${esc(s.observacao)}</div>` : ''}</td>
        <td class="mono">${esc(s.codMotAfast)}</td><td class="mono">${brFull(s.dtIniAfast)}</td><td class="mono">${s.dtTermAfast ? brFull(s.dtTermAfast) : '—'}</td><td class="mono">${brFull(s.prazo)}</td>
        <td>${s.situacao === 'enviado' ? '<span class="b ok">enviado</span>' : s.situacao === 'ATRASADO' ? '<span class="b danger">atrasado</span>' : '<span class="b info">pendente</span>'}</td>
        <td>${s.situacao !== 'enviado' ? `<button class="btn sm" data-es="${s.afastamento_id}">Marcar enviado</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Nenhum evento obrigatório.</td></tr>'}</tbody></table></div>
      <div class="small muted" style="padding:10px 16px">codMotAfast (Tabela 18): 01 = acidente/doença do trabalho · 03 = acidente/doença não relacionada ao trabalho. Para doença comum, o início informado é o 16º dia.</div></div>`;
  const salvar = () => { sessionStorage.setItem('expDe', $('#de').value); sessionStorage.setItem('expAte', $('#ate').value); sessionStorage.setItem('expPend', $('#pend').checked ? '1' : '0'); PAGES.exportar(); };
  ['de', 'ate', 'pend'].forEach((i) => { $('#' + i).onchange = salvar; });
  $('#marcar').onclick = async () => {
    const ids = folha.filter((f) => f.lancado === 'não').map((f) => f.id);
    await act(() => api('/api/exportar/folha/marcar', { method: 'POST', body: { ids } }), `${ids.length} ausência(s) marcadas como lançadas`);
    PAGES.exportar();
  };
  $$('[data-es]').forEach((b) => { b.onclick = async () => { await act(() => api(`/api/afastamentos/${b.dataset.es}/esocial-enviado`, { method: 'POST' }), 'S-2230 marcado como enviado'); PAGES.exportar(); }; });
};

// ───────────── relatório de valor ─────────────
PAGES.valor = async () => {
  const r = await api('/api/relatorio-valor');
  const roi = r.retorno_sobre_custo;
  const lucro = r.resultado_cliente >= 0;
  $('#view').innerHTML = `<div class="top"><div><h1>Relatório de valor</h1><div class="muted">O que a reativ.ai entregou para a ${esc(r.empresa)} nos últimos ${r.periodo_dias} dias — base para a decisão de preço do piloto.</div></div></div>
    <div class="grid g4">
      <div class="card"><div class="muted">Economia estimada no período</div><div class="roi">${moeda(r.economia_total)}</div>
        <div class="small muted">soma das ${r.alavancas.length} fontes de economia abaixo</div></div>
      <div class="card"><div class="muted">Custo da ferramenta no período</div><div class="roi" style="color:var(--text)">${moeda(r.custo_periodo)}</div>
        <div class="small muted">${num(r.funcionarios_ativos)} funcionários × ${moeda(r.preco_por_funcionario)}/mês × ${(r.periodo_dias / 30).toFixed(1)} mês(es)</div></div>
      <div class="card"><div class="muted">${lucro ? 'Ganho líquido do cliente' : 'Prejuízo do cliente'}</div><div class="roi" style="color:${lucro ? 'var(--brand)' : 'var(--danger)'}">${moeda(r.resultado_cliente)}</div>
        <div class="small muted">economia − custo no mesmo período</div></div>
      <div class="card"><div class="muted">Retorno sobre o custo</div><div class="roi" style="color:${roi >= 1 ? 'var(--brand)' : 'var(--warn)'}">${roi.toFixed(1)}×</div>
        <div class="small muted">cada R$ 1 pago volta como R$ ${roi.toFixed(2).replace('.', ',')}</div></div>
    </div>
    <div class="card flush" style="margin-top:14px"><div class="head"><h2>De onde vem a economia</h2></div>
      <table><thead><tr><th>Fonte</th><th>Cálculo</th><th style="text-align:right">Valor</th><th style="text-align:right">% do total</th></tr></thead>
      <tbody>${r.alavancas.map((a) => `<tr><td><b>${esc(a.nome)}</b></td><td class="small muted">${esc(a.detalhe)}</td><td class="mono" style="text-align:right">${moeda(a.valor)}</td>
        <td class="mono" style="text-align:right">${r.economia_total ? Math.round((a.valor / r.economia_total) * 100) : 0}%</td></tr>`).join('')}
      <tr><td><b>Total</b></td><td></td><td class="mono" style="text-align:right"><b>${moeda(r.economia_total)}</b></td><td></td></tr></tbody></table></div>
    <div class="grid g4" style="margin-top:14px">
      ${kpi(r.atestados_processados, 'Atestados processados')}${kpi(r.horas_economizadas, 'Horas de DP economizadas')}
      ${kpi(r.tempo_medio_validacao_s + 's', 'Tempo médio de conferência')}${kpi(r.mensagens_agente, 'Mensagens enviadas pelo agente')}
      ${kpi(`${r.esocial_no_prazo}/${r.esocial_obrigatorios}`, 'S-2230 enviados no prazo')}${kpi(r.esocial_atrasados, 'S-2230 atrasados', r.esocial_atrasados ? 'alert' : '')}
      ${kpi(`${r.aso_antes_do_retorno}/${r.aso_exigidos}`, 'ASO agendado antes do retorno')}${kpi(r.casos_60_dias, 'Casos da regra de 60 dias')}
      ${kpi(r.dias_transferidos_inss_60d, 'Dias transferidos ao INSS (60d)')}${kpi(r.atestados_para_conferir, 'Atestados sinalizados p/ conferir')}${kpi(r.atestados_rejeitados, 'Atestados rejeitados')}
    </div>
    <div class="card" style="margin-top:14px"><h2>Premissas (ajustar com dados reais do piloto)</h2><ul class="small">
      <li>Processo manual: ${r.minutos_manuais_premissa} min por atestado (receber, conferir, digitar em ponto/folha/eSocial, avisar gestor, acompanhar). Medir no "antes" do piloto.</li>
      <li>Com a reativ.ai: tempo real de conferência medido na tela de validação + 2 min de lançamento assistido.</li>
      <li>Custo da hora do DP: ${moeda(r.custo_hora_dp)} (salário + encargos). Salário-dia médio do colaborador: ${moeda(r.premissa_salario_dia)}. Substituir pela folha real.</li>
      <li>Atestado irregular barrado: os dias que ele cobriria deixam de ser abonados (${r.dias_nao_abonados} dia(s) no período). Só conta atestado rejeitado pelo DP após o checklist antifraude.</li>
      <li>Fora da conta (potencial extra): multas evitadas no eSocial, horas dos gestores com a escala e redução de absenteísmo.</li>
      <li>Dados 100% fictícios. Valores servem para demonstrar o cálculo, não como resultado validado.</li></ul></div>`;
};

// ───────────── auditoria ─────────────
PAGES.auditoria = async () => {
  const r = await api('/api/auditoria');
  $('#view').innerHTML = `<div class="top"><div><h1>Auditoria LGPD</h1><div class="muted">Registro de acessos e ações — inclusive cada leitura de dado clínico pela Saúde e tentativas negadas.</div></div></div>
    <div class="card flush"><div class="tablewrap"><table><thead><tr><th>Quando</th><th>Usuário</th><th>Perfil</th><th>Ação</th><th>Recurso</th></tr></thead>
    <tbody>${r.map((x) => `<tr><td class="mono small">${brDT(x.criado_em)}</td><td>${esc(x.usuario || 'sistema')}</td><td><span class="b">${esc(x.papel)}</span></td>
      <td><span class="b ${x.acao.includes('negad') ? 'danger' : x.acao.startsWith('cid') || x.acao.startsWith('saude') ? 'violet' : ''}">${esc(x.acao)}</span></td><td class="small">${esc(x.recurso || '')} ${x.recurso_id ? '#' + x.recurso_id : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
};

// ───────────── Saúde: casos ─────────────
PAGES['saude-casos'] = async () => {
  const cs = (await api('/api/saude/casos')).sort((a, b) => b.vinculo_60d - a.vinculo_60d);
  $('#view').innerHTML = `<div class="top"><div><h1>Casos e CID</h1><div class="muted">Visão exclusiva da Saúde ocupacional. Acesso registrado na auditoria.</div></div></div>
    <div class="notice violet" style="margin-bottom:14px">Casos marcados com <b>Soma 60 dias</b> têm atestados com o mesmo grupo de CID dentro de 60 dias. Confirme o vínculo clínico: os dias acima de 15 passam ao INSS.</div>
    <div class="card flush"><div class="tablewrap"><table><thead><tr><th>Colaborador</th><th>Período</th><th>Dias</th><th>CID</th><th>Natureza</th><th>Status</th><th></th></tr></thead>
    <tbody>${cs.map((c) => `<tr><td><b>${esc(c.nome)}</b><div class="small muted">${esc(c.setor)} · ${esc(c.matricula)}</div></td><td class="mono">${brFull(c.inicio)} → ${brFull(c.fim)}</td>
      <td>${c.dias_total}${c.dias_inss ? ` <span class="small muted">(${c.dias_inss} INSS)</span>` : ''}</td>
      <td>${c.atestados.map((a) => `<span class="b violet">${esc(a.cid || 's/ CID')}</span>`).join(' ')}</td><td>${esc(NAT[c.natureza])}</td><td>${statusB(c.status)}</td>
      <td class="tags">${c.vinculo_60d ? '<span class="b violet">Soma 60 dias</span>' : ''}${c.exige_aso ? '<span class="b">ASO</span>' : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
};

// ───────────── Clínica ─────────────
PAGES.clinica = async () => {
  const ags = await api('/api/clinica/agendamentos');
  const ST = { solicitado: ['Aguardando agendamento', 'danger'], agendado: ['Agendado', 'info'], realizado: ['Realizado', 'ok'] };
  $('#view').innerHTML = `<div class="top"><div><h1>Exames de retorno (ASO)</h1><div class="muted">Pedidos chegam automaticamente quando um afastamento passa de 30 dias. Sem e-mail, sem mensagem solta, sem integração.</div></div></div>
    <div class="notice" style="margin-bottom:14px">Você vê apenas o necessário para agendar: nome, empresa, função e data prevista de retorno. Diagnósticos não são compartilhados pela plataforma. O colaborador recebe a data por WhatsApp e lembrete na véspera.</div>
    <div class="card flush"><div class="tablewrap"><table><thead><tr><th>Colaborador</th><th>Empresa</th><th>Retorno previsto</th><th>Status</th><th>Data e hora</th><th>Resultado</th></tr></thead>
    <tbody>${ags.map((a) => `<tr><td><b>${esc(a.nome)}</b><div class="small muted">${esc(a.cargo)} · ${esc(a.setor)} · ${esc(a.telefone)}</div></td><td>${esc(a.empresa)}</td>
      <td class="mono">${brFull(a.retorno_previsto)}<div class="small muted">afastado há ${a.dias_total} dias</div></td>
      <td><span class="b ${ST[a.status][1]}">${ST[a.status][0]}</span></td>
      <td>${a.status === 'realizado' ? brDT(a.data_hora) : `<div class="row" style="flex-wrap:nowrap;gap:6px"><input class="input" type="datetime-local" data-dt="${a.id}" value="${esc(a.data_hora || a.retorno_previsto + 'T08:00')}" style="width:190px">
        <button class="btn sm primary" data-ag="${a.id}">${a.status === 'agendado' ? 'Reagendar' : 'Agendar'}</button></div>`}</td>
      <td>${a.status === 'realizado' ? `<span class="b ${a.resultado === 'inapto' ? 'danger' : 'ok'}">${esc({ apto: 'Apto', apto_restricao: 'Apto c/ restrição', inapto: 'Inapto' }[a.resultado])}</span>`
        : a.status === 'agendado' ? `<div class="row" style="gap:4px;flex-wrap:nowrap"><button class="btn sm" data-res="${a.id}" data-v="apto">Apto</button><button class="btn sm" data-res="${a.id}" data-v="apto_restricao">Restrição</button><button class="btn sm danger" data-res="${a.id}" data-v="inapto">Inapto</button></div>` : '—'}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Nenhum pedido.</td></tr>'}</tbody></table></div></div>`;
  $$('[data-ag]').forEach((b) => {
    b.onclick = async () => {
      const v = $(`[data-dt="${b.dataset.ag}"]`).value;
      await act(() => api(`/api/clinica/agendamentos/${b.dataset.ag}/agendar`, { method: 'POST', body: { data_hora: v } }), 'Agendado — colaborador e RH avisados');
      PAGES.clinica();
    };
  });
  $$('[data-res]').forEach((b) => {
    b.onclick = async () => {
      await act(() => api(`/api/clinica/agendamentos/${b.dataset.res}/resultado`, { method: 'POST', body: { resultado: b.dataset.v } }), 'Resultado registrado — RH liberado para confirmar o retorno');
      PAGES.clinica();
    };
  });
};

// ───────────── simulador WhatsApp ─────────────
PAGES.simulador = async () => {
  const contatos = await api('/api/sim/contatos');
  let tel = sessionStorage.getItem('simTel') || contatos[0]?.telefone;
  const atual = () => contatos.find((c) => c.telefone === tel);
  $('#view').innerHTML = `<div class="top"><div><h1>Simulador de WhatsApp</h1><div class="muted">Fale com o agente como se fosse o colaborador. É o mesmo fluxo do WhatsApp real (Meta Cloud API) — só muda o canal.</div></div></div>
    <div class="grid" style="grid-template-columns:auto 1fr;align-items:start">
      <div class="phone"><div class="bar-top"><div class="av"><img src="/logo.svg" alt=""></div><div><b>reativ.ai</b><div class="small" style="opacity:.8">assistente de afastamentos</div></div></div>
        <div class="chat" id="chat"></div>
        <form class="chat-in" id="cf"><label class="btn" title="Enviar foto do atestado" style="margin:0">📎<input type="file" id="foto" accept="image/*,application/pdf" hidden></label>
          <input id="txt" placeholder="Mensagem" autocomplete="off"><button class="btn primary" title="Enviar">➤</button></form></div>
      <div class="grid">
        <div class="card"><h2>Você é…</h2><select class="input" id="ct">${contatos.map((c) => `<option value="${esc(c.telefone)}" ${c.telefone === tel ? 'selected' : ''}>${esc(c.nome)} — ${esc(c.setor)}, turno ${esc(c.turno)}</option>`).join('')}</select>
          <div class="small muted" style="margin-top:6px" id="ctinfo"></div></div>
        <div class="card"><h2>Mensagens rápidas</h2><div class="row">${['Oi', '1', '2', '3', '4', '5', 'Quando eu volto?', 'Estou me sentindo pior'].map((t) => `<button class="btn sm" data-q="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>
        <div class="card"><h2>Enviar atestado fictício</h2><p class="small muted">Gera um atestado de exemplo com o nome do colaborador e envia pela conversa.</p>
          <div class="row">${[['curto', '2 dias, sem CID'], ['medio', '7 dias, com CID'], ['longo', '20 dias (INSS)'], ['aso', '35 dias (ASO)'], ['suspeito', 'Suspeito (CRM inválido)']]
            .map(([k, l]) => `<button class="btn sm" data-cen="${k}">${l}</button>`).join('')}</div>
          <div class="notice" style="margin-top:10px">Depois de enviar: o atestado sem CID aparece em <a href="#/validacao">Validação</a> (DP); com CID vai para a Saúde. Ao validar, o agente avisa o colaborador sobre retorno, INSS e exame.</div></div>
      </div></div>`;
  let ult = 0;
  const carregar = async (reset) => {
    if (reset) { ult = 0; $('#chat').innerHTML = ''; }
    const ms = await api(`/api/sim/mensagens?telefone=${encodeURIComponent(tel)}&depois=${ult}`);
    if (!ms.length) return;
    ult = ms[ms.length - 1].id;
    // no simulador, "in" = colaborador (direita) e "out" = agente (esquerda)
    $('#chat').insertAdjacentHTML('beforeend', ms.map(bolha).join(''));
    $('#chat').scrollTop = 1e9;
  };
  const info = () => { const c = atual(); $('#ctinfo').textContent = c ? `Telefone fictício: ${c.telefone}` : ''; };
  info();
  await carregar(true);
  state.timers.push(setInterval(() => carregar(false), 1500));
  const enviar = async (body) => {
    try { await api('/api/sim/enviar', { method: 'POST', body: { telefone: tel, ...body } }); await carregar(false); } catch (e) { toast(e.message, true); }
  };
  $('#ct').onchange = () => { tel = $('#ct').value; sessionStorage.setItem('simTel', tel); info(); carregar(true); };
  $('#cf').onsubmit = (e) => { e.preventDefault(); const t = $('#txt').value.trim(); if (!t) return; $('#txt').value = ''; enviar({ texto: t }); };
  $$('[data-q]').forEach((b) => { b.onclick = () => enviar({ texto: b.dataset.q }); });
  $('#foto').onchange = async () => {
    const f = $('#foto').files[0];
    if (!f) return;
    await enviar({ arquivo_base64: await fileToBase64(f), mime: f.type || 'image/jpeg' });
    $('#foto').value = '';
    atualizarContadores();
  };
  $$('[data-cen]').forEach((b) => {
    b.onclick = async () => {
      const c = atual();
      const fic = await api('/api/sim/atestado-ficticio', { method: 'POST', body: { funcionario_id: c.id, cenario: b.dataset.cen } });
      await enviar(fic);
      atualizarContadores();
    };
  });
};

// ───────────── boot ─────────────
(async () => {
  try { state.me = await api('/api/me'); } catch { state.me = null; }
  render();
})();
