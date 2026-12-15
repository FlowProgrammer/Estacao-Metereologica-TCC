"use strict";

/* =====================================================================
   ClimaSense: rede de estações (computação distribuída)

   Uma conta pode ter várias estações (nós). Cada ESP32 mede e envia por conta própria, sem
   coordenador, e nenhuma estação depende das outras para funcionar. Este arquivo junta as
   leituras dos nós e calcula:
     1. consenso entre estações (mediana para achar estação fora do padrão e média ponderada
        pela distância ao ponto de interesse para o valor final);
     2. tolerância a falhas: estação sem leitura recente sai do cálculo e a rede continua;
     3. calibração relativa: quanto cada sensor se afasta dos vizinhos nas últimas horas;
     4. chance de chuva da rede, usando a tendência de pressão de todas as estações.

   O cálculo roda no navegador (como o motor de regras). Funções puras no início do arquivo,
   sem acesso à página, para poderem ser testadas em Node.
   ===================================================================== */

const REDE = {
  frescoS: 900,      // estação sem leitura há mais de 15 min fica fora do cálculo
  janelaH: 3,        // janela da calibração relativa
  baldeS: 300,       // leituras são agrupadas de 5 em 5 min para comparar estações
  minBaldes: 6,      // mínimo de 30 min de dados em comum para sugerir correção
  raioKm: 10,        // só estações até essa distância se comparam entre si
  lapse: 0.0065,     // °C por metro (temperatura do ar cai com a altitude)
  lapseOrv: 0.002,   // °C por metro (ponto de orvalho)
  d0km: 1,           // suaviza o peso de estações muito perto do ponto
  limite: 1200       // leituras buscadas por estação
};
const REDE_VARS = ["t", "u", "p"];
const REDE_ROTULO = { t: "Temperatura", u: "Umidade", p: "Pressão" };
const REDE_UN = { t: "°C", u: "%", p: "hPa" };

/* ---------------------------- núcleo (puro) ---------------------------- */
const _med = a => {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const _orv = (t, u) => { const a = 17.62, b = 243.12, g = Math.log(u / 100) + a * t / (b + t); return b * g / (a - g); };
const _umid = (t, td) => 100 * Math.exp(17.62 * td / (243.12 + td) - 17.62 * t / (243.12 + t));

function distanciaKm(a, b) {
  if (!a || !b || ![a.lat, a.lon, b.lat, b.lon].every(Number.isFinite)) return null;
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const _vizinhas = (a, b) => { const d = distanciaKm(a, b); return d === null || d <= REDE.raioKm; };

/* Leva a leitura da estação à altitude do ponto de interesse: temperatura e ponto de orvalho
   mudam com a altitude (gradiente padrão), a umidade é recalculada a partir deles e a pressão
   já vem reduzida ao nível do mar. Assim uma estação no morro e outra no vale são comparáveis. */
function normalizarAoPonto(t, u, p, altEstacao, altPonto) {
  const dz = Number.isFinite(altEstacao) && Number.isFinite(altPonto) ? altEstacao - altPonto : 0;
  const tN = t + REDE.lapse * dz, tdN = _orv(t, u) + REDE.lapseOrv * dz;
  return { t: tN, u: Math.min(100, _umid(tN, tdN)), p, td: tdN };
}

/* estacoes: [{ id, nome, lat, lon, alt, leituras: [{ ts, t, u, p }] }]; ponto: { lat, lon, alt }; agora em segundos */
function fundirRede(estacoes, ponto, agora, margens) {
  margens = margens || { t: 1.5, u: 6, p: 3 };
  const itens = estacoes.map(e => {
    const L = e.leituras || [], ult = L.length ? L[L.length - 1] : null;
    const it = { id: e.id, nome: e.nome, lat: e.lat, lon: e.lon, alt: e.alt, ult, ativa: false, idade: ult ? agora - ult.ts : null,
                 bruto: null, n: null, dist: null, semLocal: false, flag: {}, amb: {}, dev: {}, entra: {}, w: 0, peso: 0, grupo: 0 };
    if (!ult) return it;
    it.ativa = it.idade <= REDE.frescoS;
    const rec = L.filter(l => l.ts >= ult.ts - 300);        // mediana dos últimos 5 min: um ruído isolado não pesa
    it.bruto = { t: _med(rec.map(l => l.t)), u: _med(rec.map(l => l.u)), p: _med(rec.map(l => l.p)) };
    it.n = normalizarAoPonto(it.bruto.t, it.bruto.u, it.bruto.p, e.alt, ponto.alt);
    const d = distanciaKm(e, ponto);
    it.semLocal = d === null; it.dist = d === null ? 0 : d;
    it.w = 1 / Math.pow(it.dist + REDE.d0km, 2);             // quanto mais perto do ponto, mais peso
    return it;
  });
  const ativas = itens.filter(i => i.ativa && i.n);

  // Estação fora do padrão: compara com a mediana do grupo de vizinhas (inclui ela mesma).
  // Com 3 ou mais no grupo dá para dizer quem está fora; com 2 só dá para dizer que divergem.
  ativas.forEach(i => {
    const grupo = ativas.filter(j => j === i || _vizinhas(i, j));
    i.grupo = grupo.length;
    REDE_VARS.forEach(v => {
      if (grupo.length >= 3) { i.dev[v] = i.n[v] - _med(grupo.map(j => j.n[v])); i.flag[v] = Math.abs(i.dev[v]) > margens[v]; }
      else if (grupo.length === 2) { const o = grupo.find(j => j !== i); i.dev[v] = i.n[v] - o.n[v]; i.amb[v] = Math.abs(i.dev[v]) > margens[v]; }
    });
  });

  // Consenso: média ponderada pela distância das estações que não estão fora do padrão.
  const cons = (v, ref) => {
    let inc = ativas.filter(i => !i.flag[ref]), baixa = false;
    if (!inc.length) { inc = ativas; baixa = true; }
    const sw = inc.reduce((s, i) => s + i.w, 0), vals = inc.map(i => i.n[v]);
    const disp = Math.max(...vals) - Math.min(...vals), m = margens[ref];
    const conf = baixa || inc.length < 2 ? "baixa" : (inc.length >= 3 && disp <= m ? "alta" : disp <= 2 * m ? "média" : "baixa");
    return { valor: inc.reduce((s, i) => s + i.w * i.n[v], 0) / sw, n: inc.length, disp: inc.length > 1 ? disp : null, conf, ids: inc.map(i => i.id), sw };
  };
  let consenso = null;
  if (ativas.length) {
    consenso = { t: cons("t", "t"), u: cons("u", "u"), p: cons("p", "p"), td: cons("td", "u") };
    consenso.spread = consenso.t.valor - consenso.td.valor;
    REDE_VARS.forEach(v => ativas.forEach(i => { i.entra[v] = consenso[v].ids.includes(i.id); }));
    ativas.forEach(i => { i.peso = i.entra.t ? i.w / consenso.t.sw : 0; });
  }
  return { itens, ativas: ativas.length, total: itens.length, consenso };
}

/* Quanto cada estação se afasta das vizinhas nas últimas horas (mediana das diferenças de cada
   intervalo de 5 min). Mostra descalibração relativa. Não vê erro que todas as estações têm juntas. */
function viesRelativo(estacoes, ponto, agora) {
  const ini = agora - REDE.janelaH * 3600, mapa = {};
  estacoes.forEach(e => {
    const m = new Map();
    (e.leituras || []).forEach(l => {
      if (l.ts < ini || l.ts > agora + 60) return;
      const k = Math.floor(l.ts / REDE.baldeS), n = normalizarAoPonto(l.t, l.u, l.p, e.alt, ponto.alt);
      const a = m.get(k) || { t: 0, u: 0, p: 0, c: 0 };
      a.t += n.t; a.u += n.u; a.p += n.p; a.c++; m.set(k, a);
    });
    mapa[e.id] = m;
  });
  const media = a => ({ t: a.t / a.c, u: a.u / a.c, p: a.p / a.c });
  const out = {};
  estacoes.forEach(e => {
    const devs = { t: [], u: [], p: [] }; let pares = 0;
    mapa[e.id].forEach((a, k) => {
      const eu = media(a);
      const outras = estacoes.filter(o => o.id !== e.id && mapa[o.id].has(k) && _vizinhas(e, o)).map(o => media(mapa[o.id].get(k)));
      if (outras.length >= 2) { const todas = outras.concat([eu]); REDE_VARS.forEach(v => devs[v].push(eu[v] - _med(todas.map(x => x[v])))); }
      else if (outras.length === 1) { pares++; REDE_VARS.forEach(v => devs[v].push(eu[v] - outras[0][v])); }
    });
    const n = devs.t.length;
    out[e.id] = n >= REDE.minBaldes
      ? { t: _med(devs.t), u: _med(devs.u), p: _med(devs.p), n, ambiguo: pares > n / 2 }
      : { n, pouco: true };
  });
  return out;
}

/* ---------------------------- parte da página ---------------------------- */
const estadoRede = { dados: {}, erros: {}, ultima: 0, buscando: false, pontoId: "conta", editando: null, form: false };

const _S = () => (typeof tendencia === "function" ? { tendencia, anomalia, estimarChuva } : require("./script.js"));

/* Chance de chuva da rede: tendência de pressão (mediana entre as estações) + umidade e ponto de orvalho do consenso */
function chuvaDaRede(estacoes, fus) {
  if (!fus.consenso) return null;
  const S = _S(), ids = fus.consenso.p.ids;
  const tr = [], an = [];
  estacoes.filter(e => ids.includes(e.id)).forEach(e => {
    const t = S.tendencia(e.leituras || []); if (t) tr.push(t);
    const a = S.anomalia(e.leituras || []); if (a != null) an.push(a);
  });
  const p3 = _med(tr.map(x => x.p3)), horas = _med(tr.map(x => x.horas)), delta = _med(tr.map(x => x.delta));
  const ref = fus.itens.find(i => i.ativa && i.ult);
  const hora = ref ? new Date(ref.ult.ts * 1000).getHours() + new Date(ref.ult.ts * 1000).getMinutes() / 60 : 12;
  const r = S.estimarChuva({ p3, horas, delta, anom: _med(an), u: fus.consenso.u.valor, spread: fus.consenso.spread, hora });
  return { ...r, estacoesTendencia: tr.length };
}

function gerarDemoEstacao(id) {
  const k = Number(id.slice(3)), cal = calDe(id);
  const defeito = k % 4 === 0;      // no modo demonstração, est04, est08… simulam um sensor descalibrado
  const off = { t: ((k * 37) % 7 - 3) * 0.12 + (defeito ? 3.5 : 0), u: ((k * 53) % 9 - 4) * 0.5 + (defeito ? 14 : 0), p: ((k * 29) % 5 - 2) * 0.15 };
  return gerarDemo().map(l => ({ ...l, t: l.t + off.t + cal.t, u: clip(l.u + off.u + cal.u, 0, 100), p: l.p + off.p + cal.p }));
}

async function lerEstacaoRede(id) {
  if (emDemo()) return gerarDemoEstacao(id);
  const r = await fetch(`${CONFIG.api}/leituras?est=${encodeURIComponent(id)}&limite=${REDE.limite}`, { headers: await cabecalhoLogin() });
  if (r.status === 401) { voltarAoPortao(); throw new Error("Sessão expirada"); }
  if (!r.ok) throw new Error("HTTP " + r.status);
  return converterLeituras(await r.json(), id).validas;
}

async function atualizarRede(forcar) {
  const ativa = $("rede") && $("rede").classList.contains("ativa");
  if ((!ativa && !forcar) || estadoRede.buscando || !estado.conta) return;
  const ids = Object.keys(estado.conta.rede || {});
  if (!ids.length) { estadoRede.dados = {}; renderRede(); return; }
  estadoRede.buscando = true;
  const res = await Promise.allSettled(ids.map(lerEstacaoRede));
  estadoRede.dados = {}; estadoRede.erros = {};
  res.forEach((r, i) => { if (r.status === "fulfilled") estadoRede.dados[ids[i]] = r.value; else estadoRede.erros[ids[i]] = r.reason && r.reason.message || "falha"; });
  estadoRede.ultima = Date.now(); estadoRede.buscando = false;
  renderRede();
}
function abrirRede() { renderRede(); atualizarRede(true); }

function listaRede() {
  const rede = (estado.conta && estado.conta.rede) || {}, base = estacoesDisponiveis();
  return Object.keys(rede).sort().map(id => {
    const e = base[id] || {};
    return { id, nome: e.nome || id, lat: e.lat, lon: e.lon, alt: e.altitude != null ? Number(e.altitude) : NaN, tipo: e.tipo, cal: calDe(id), leituras: estadoRede.dados[id] || [] };
  });
}
function pontoRede(lista) {
  const loc = localAtivo();
  const e = estadoRede.pontoId !== "conta" ? lista.find(x => x.id === estadoRede.pontoId && Number.isFinite(x.lat)) : null;
  return e ? { lat: e.lat, lon: e.lon, alt: Number.isFinite(e.alt) ? e.alt : Number(loc.altitude), nome: e.nome }
           : { lat: Number(loc.lat), lon: Number(loc.lon), alt: Number(loc.altitude), nome: loc.nome };
}

const _f = (v, d = 1) => fmt(v, d);
function redeDesvioTxt(v, un, d = 1) { return v == null ? "—" : `${sgn(v, d)} ${un}`; }

function renderRede() {
  const alvo = $("rede-dados");
  if (!alvo) return;
  const c = estado.conta;
  $("rede-add").classList.toggle("oculto", !c);
  if (!c) {
    alvo.innerHTML = `<section class="panel rede-vazio"><h2>Entre na sua conta para montar uma rede de estações</h2><p>Cada conta cadastra as suas estações, com o local de cada uma, e a rede combina as leituras para medir melhor a sua área (por exemplo, uma fazenda).</p><button class="primary-btn" id="rede-entrar">Entrar ou criar conta</button></section>`;
    $("rede-entrar").addEventListener("click", () => abrirModal("entrar"));
    return;
  }
  const lista = listaRede();
  if (!lista.length) {
    const sugestoes = Object.entries(CONFIG.estacoes).map(([id, e]) => `<button class="btn-sm" data-rapida="${id}">+ ${escHtml(e.nome)} (${id})</button>`).join(" ");
    alvo.innerHTML = `<section class="panel rede-vazio"><h2>Sua rede ainda não tem estações</h2><p>Adicione as estações que gravam no Firebase (o identificador é o ESTACAO_ID do firmware, como est03). Com 3 ou mais estações próximas a rede consegue apontar qual sensor está fora do padrão. Comece por:</p><div class="rede-rapidas">${sugestoes}</div></section>`;
    alvo.querySelectorAll("[data-rapida]").forEach(b => b.addEventListener("click", () => abrirFormRede(b.dataset.rapida)));
    return;
  }
  const ponto = pontoRede(lista), agora = emDemo() ? Math.floor(Date.now() / 1000) : agoraS();
  const margens = CONFIG.margens, fus = fundirRede(lista, ponto, agora, margens);
  const vies = viesRelativo(lista, ponto, agora);
  const chuva = chuvaDaRede(lista, fus);
  const ref = estado.api && estado.api.atual;
  const misturaSim = !emDemo() && lista.some(e => e.tipo === "simulada") && lista.some(e => e.tipo === "real");
  let h = "";

  if (emDemo()) h += `<p class="rede-aviso">Modo demonstração: as leituras são simuladas no navegador e as estações est04, est08… simulam um sensor descalibrado para mostrar a detecção.</p>`;
  if (misturaSim) h += `<p class="rede-aviso warning">A rede mistura estação simulada (Wokwi) com estação real. O consenso entre elas não tem sentido físico; use a simulada só para testes.</p>`;
  const locais = lista.map(e => Number.isFinite(e.lat) ? `${e.lat.toFixed(4)},${e.lon.toFixed(4)}` : "conta");
  if (new Set(locais).size < locais.length) h += `<p class="rede-aviso">Há estações no mesmo ponto (ou sem local próprio). Para separá-las no mapa, use Editar e informe a latitude e a longitude de cada uma.</p>`;
  const quando = estadoRede.ultima ? `atualizado às ${hhmm(estadoRede.ultima)}` : "buscando leituras…";
  h += `<div class="rede-faixa"><span><b>${fus.ativas} de ${fus.total}</b> ${fus.total === 1 ? "estação ativa" : "estações ativas"} · ${quando}</span>
    <label>Ponto de interesse <select id="rede-ponto" class="field-input"><option value="conta">Local da conta (${escHtml(localAtivo().nome)})</option>${lista.filter(e => Number.isFinite(e.lat)).map(e => `<option value="${e.id}"${estadoRede.pontoId === e.id ? " selected" : ""}>Estação ${escHtml(e.nome)}</option>`).join("")}</select></label></div>`;

  if (!fus.consenso) {
    h += `<section class="panel rede-vazio"><h2>Nenhuma estação ativa</h2><p>Nenhuma estação da rede enviou leitura nos últimos ${REDE.frescoS / 60} minutos. Confira a energia e o Wi-Fi dos ESP32.</p></section>`;
  } else {
    const cs = fus.consenso, nomeConf = { alta: "confiança alta", "média": "confiança média", baixa: "confiança baixa" };
    const meta = (v, un, d, refv) => `${cs[v].n} de ${fus.total} estações${cs[v].disp != null ? ` · dispersão ${_f(cs[v].disp, d)} ${un}` : ""} · ${nomeConf[cs[v].conf]}${refv != null && isFinite(refv) ? ` · Open-Meteo ${_f(refv, d)} ${un}` : ""}`;
    const cartao = (cor, ic, rot, val, un, m) => `<article class="metric-card"><div class="metric-icon ${cor}">${icone(ic, 21)}</div><p>${rot}</p><strong>${val} <small>${un}</small></strong><span class="metric-meta">${m}</span></article>`;
    h += `<section class="metrics-grid rede-metricas">
      ${cartao("orange", "sun", "Temperatura da rede", _f(cs.t.valor), "°C", meta("t", "°C", 1, ref && ref.t))}
      ${cartao("blue", "droplet", "Umidade da rede", _f(cs.u.valor, 0), "%", meta("u", "p.p.", 0, ref && ref.u))}
      ${cartao("purple", "gauge", "Pressão ao nível do mar", _f(cs.p.valor), "hPa", meta("p", "hPa", 1, ref && ref.p))}
      ${chuva ? cartao("mint", "rain", "Chance de chuva da rede", `${chuva.total}`, `· ${chuva.cat.toLowerCase()}`, `${chuva.estacoesTendencia} ${chuva.estacoesTendencia === 1 ? "estação entrou" : "estações entraram"} na tendência de pressão${estado.api && estado.api.chuva3h != null ? ` · API ${_f(estado.api.chuva3h, 0)} % em 3 h` : ""}`) : ""}
    </section>
    <p class="muted-note" style="margin:-4px 0 14px">Valores no ponto <b>${escHtml(ponto.nome)}</b> (${_f(ponto.alt, 0)} m): temperatura e umidade das estações em altitudes diferentes são levadas à do ponto. Estações mais perto pesam mais.</p>`;
  }

  h += `<section class="panel rede-mapa"><div class="panel-heading"><div><h2>Mapa da rede</h2><p>A mancha marca a região de cada estação (tamanho ilustrativo). Passe o cursor sobre um pino para ver todos os valores.</p></div></div><div class="rede-filtros"><button type="button" data-filtro="todas">Todas</button><button type="button" data-filtro="ok">Operando</button><button type="button" data-filtro="atencao">Em atenção</button></div><div id="rede-mapa-slot"></div><div class="rede-legenda"><span><i style="background:#3d8a78"></i>operando normalmente</span><span><i style="background:#d69442"></i>em atenção (diverge)</span><span><i style="background:#c9695a"></i>alerta (fora do padrão)</span><span><i style="background:#9aa6a3"></i>offline</span><span>◇ ponto de interesse</span></div></section>`;

  const selo = i => {
    if (!i.ult) return `<span class="val-selo mudo">Sem leituras</span>`;
    if (!i.ativa) return `<span class="val-selo mudo">Offline · ${haTempo(i.idade)}</span>`;
    const fora = REDE_VARS.filter(v => i.flag[v]).map(v => REDE_ROTULO[v].toLowerCase());
    if (fora.length) return `<span class="val-selo danger">Fora do padrão: ${fora.join(", ")}</span>`;
    if (REDE_VARS.some(v => i.amb[v])) return `<span class="val-selo warning">Diverge da vizinha</span>`;
    return `<span class="val-selo safe">${icone("check", 14)}Em consenso</span>`;
  };
  const linhas = lista.map(e => {
    const i = fus.itens.find(x => x.id === e.id), b = i.bruto, err = estadoRede.erros[e.id];
    const tipo = e.tipo === "simulada" ? ` <small>simulada</small>` : "";
    return `<tr><td><b>${escHtml(e.nome)}</b>${tipo}<br><small>${e.id}${Number.isFinite(e.lat) ? "" : " · sem local (usa o da conta)"}${i.semLocal || !Number.isFinite(e.alt) ? "" : ` · ${_f(e.alt, 0)} m`}</small></td>
      <td data-rotulo="Estado">${err ? `<span class="val-selo danger">Erro: ${escHtml(err)}</span>` : selo(i)}</td>
      <td data-rotulo="Temperatura">${b ? `<b>${_f(b.t)}</b> <small>°C</small>` : "—"}</td>
      <td data-rotulo="Umidade">${b ? `<b>${_f(b.u, 0)}</b> <small>%</small>` : "—"}</td>
      <td data-rotulo="Pressão">${b ? `<b>${_f(b.p)}</b> <small>hPa</small>` : "—"}</td>
      <td data-rotulo="Peso">${i.ativa && i.peso ? Math.round(i.peso * 100) + " %" : "—"}</td>
      <td class="rede-acoes"><button class="btn-sm" data-ver="${e.id}">Ver</button><button class="btn-sm" data-editar="${e.id}">Editar</button><button class="btn-sm" data-remover="${e.id}">Remover</button></td></tr>`;
  }).join("");
  h += `<section class="panel validacao"><div class="val-topo"><div><span class="eyebrow">NÓS DA REDE</span><h2>Estações</h2><p class="val-sub">Cada estação é independente: se uma cair, a rede segue com as demais. As leituras são a mediana dos últimos 5 minutos, já com a correção de calibração da estação.</p></div></div>
    <div class="val-rolagem"><table class="val-tabela"><thead><tr><th>Estação</th><th>Estado</th><th>Temp.</th><th>Umid.</th><th>Pressão</th><th>Peso</th><th></th></tr></thead><tbody>${linhas}</tbody></table></div></section>`;

  const lin2 = lista.map(e => {
    const v = vies[e.id], cal = e.cal;
    const calTxt = (cal.t || cal.u || cal.p) ? `${sgn(cal.t)} °C · ${sgn(cal.u, 0)} % · ${sgn(cal.p)} hPa` : "nenhuma";
    if (!v || v.pouco) return `<tr><td><b>${escHtml(e.nome)}</b><br><small>${e.id}</small></td><td colspan="4" class="val-vazio">Dados insuficientes: são necessários pelo menos ${REDE.minBaldes * REDE.baldeS / 60} minutos de leituras em comum com uma estação vizinha (${v ? v.n : 0} de ${REDE.minBaldes} intervalos).</td><td>${calTxt}</td></tr>`;
    const m3 = CONFIG.margens, forte = Math.abs(v.t) >= m3.t / 3 || Math.abs(v.u) >= m3.u / 3 || Math.abs(v.p) >= m3.p / 3;   // só sugere acima de 1/3 da margem
    return `<tr><td><b>${escHtml(e.nome)}</b><br><small>${e.id}${v.ambiguo ? " · só 1 vizinha: não dá para saber quem está certo" : ""}</small></td>
      <td data-rotulo="Temperatura">${redeDesvioTxt(v.t, "°C")}</td><td data-rotulo="Umidade">${redeDesvioTxt(v.u, "p.p.", 1)}</td><td data-rotulo="Pressão">${redeDesvioTxt(v.p, "hPa")}</td>
      <td data-rotulo="Amostras">${v.n}</td><td data-rotulo="Correção atual">${calTxt}</td>
      <td class="rede-acoes">${forte && !v.ambiguo ? `<button class="btn-sm solid" data-sugerir="${e.id}">Aplicar correção sugerida</button>` : ""}</td></tr>`;
  }).join("");
  h += `<section class="panel validacao"><div class="val-topo"><div><span class="eyebrow">CALIBRAÇÃO RELATIVA</span><h2>Desvio de cada estação em relação às vizinhas</h2><p class="val-sub">Mediana das diferenças nas últimas ${REDE.janelaH} h (intervalos de 5 min). Positivo = a estação lê mais alto que as vizinhas.</p></div></div>
    <div class="val-rolagem"><table class="val-tabela"><thead><tr><th>Estação</th><th>Temp.</th><th>Umid.</th><th>Pressão</th><th>Amostras</th><th>Correção atual</th><th></th></tr></thead><tbody>${lin2}</tbody></table></div>
    <div class="val-margens">${icone("shield", 16)}<p><strong>Limite do método:</strong> a rede só enxerga sensores que discordam entre si. Se todos tiverem o mesmo erro, ou se as estações estiverem em ambientes diferentes (dentro e fora de casa, sol e sombra), só uma referência externa resolve: termo-higrômetro calibrado, ou o teste do sal para a umidade (NaCl dá 75 % de umidade a 25 °C).</p></div></section>`;

  h += `<details class="rede-como"><summary>Como a rede calcula</summary><ol>
    <li><b>Frescor:</b> estação sem leitura há mais de ${REDE.frescoS / 60} min sai do cálculo (tolerância a falhas).</li>
    <li><b>Normalização:</b> temperatura e ponto de orvalho são levados à altitude do ponto de interesse (${REDE.lapse * 1000} °C e ${REDE.lapseOrv * 1000} °C por 1000 m); a umidade é recalculada.</li>
    <li><b>Consenso:</b> com 3 ou mais estações vizinhas (até ${REDE.raioKm} km), quem se afasta da mediana mais que a margem (${margens.t} °C, ${margens.u} pontos, ${margens.p} hPa) fica fora do valor final. Com 2, a rede só avisa que divergem.</li>
    <li><b>Valor final:</b> média ponderada pelo inverso do quadrado da distância ao ponto (interpolação IDW).</li>
    <li><b>Chuva:</b> mesma regra da estação única, mas com a tendência de pressão da rede e o consenso de umidade e ponto de orvalho.</li></ol></details>`;
  alvo.innerHTML = h;
  montarMapaRede(fus, ponto);

  const ps = $("rede-ponto");
  if (ps) ps.addEventListener("change", e => { estadoRede.pontoId = e.target.value; renderRede(); });
  alvo.querySelectorAll("[data-ver]").forEach(b => b.addEventListener("click", async () => { await escolherEstacao(b.dataset.ver); irParaAba("visao"); }));
  alvo.querySelectorAll("[data-editar]").forEach(b => b.addEventListener("click", () => abrirFormRede(b.dataset.editar)));
  alvo.querySelectorAll("[data-remover]").forEach(b => b.addEventListener("click", () => removerEstacaoRede(b.dataset.remover)));
  alvo.querySelectorAll("[data-sugerir]").forEach(b => b.addEventListener("click", () => aplicarSugestao(b.dataset.sugerir, vies[b.dataset.sugerir])));
}

/* Mapa da região (Leaflet + OpenStreetMap). O elemento é criado uma vez e reaproveitado a cada
   atualização, para o zoom e a posição escolhidos pela pessoa não se perderem. */
const mapaRedeEstado = { el: null, mapa: null, camada: null, assinatura: "", itens: [], ponto: null, filtro: "todas" };

function montarMapaRede(fus, ponto) {
  const slot = $("rede-mapa-slot");
  if (!slot) return;
  const itens = fus.itens.filter(i => Number.isFinite(i.lat) && Number.isFinite(i.lon))
    .concat(fus.itens.filter(i => !Number.isFinite(i.lat) || !Number.isFinite(i.lon)).map(i => ({ ...i, lat: ponto.lat, lon: ponto.lon, semLocal: true })));
  if (typeof L === "undefined" || !Number.isFinite(ponto.lat) || !Number.isFinite(ponto.lon)) {
    slot.innerHTML = `<p class="muted-note">Não foi possível mostrar o mapa. Confira a internet e o local da conta.</p>`;
    return;
  }
  const m = mapaRedeEstado;
  if (!m.el) {
    m.el = document.createElement("div");
    m.el.className = "rede-leaflet";
  }
  slot.appendChild(m.el);
  document.querySelectorAll("[data-filtro]").forEach(b => b.addEventListener("click", () => { m.filtro = b.dataset.filtro; desenharMapaRede(); }));
  if (!m.mapa) {
    m.mapa = L.map(m.el, { scrollWheelZoom: false });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap" }).addTo(m.mapa);
    L.control.scale({ imperial: false }).addTo(m.mapa);
    const gas = m.mapa.createPane("gas");
    gas.style.zIndex = 350; gas.style.filter = "blur(16px)"; gas.style.pointerEvents = "none";
    m.camada = L.layerGroup().addTo(m.mapa);
    m.mapa.on("zoomend resize", desenharMapaRede);
  }
  m.itens = itens; m.ponto = ponto;
  m.mapa.invalidateSize();
  // com a aba escondida o mapa mede 0 x 0 e o zoom sairia errado: enquadra quando ele aparecer
  if (!m.el.clientWidth || !m.el.clientHeight) return;
  const assinatura = JSON.stringify([ponto.lat, ponto.lon, itens.map(i => [i.id, i.lat, i.lon])]);
  if (assinatura !== m.assinatura) {
    m.assinatura = assinatura;
    const limites = L.latLngBounds(itens.map(i => [i.lat, i.lon]).concat([[ponto.lat, ponto.lon]]));
    // zoom máximo 15: mostra o bairro e os arredores, mesmo com todas as estações no mesmo ponto
    const zoom = Math.min(15, m.mapa.getBoundsZoom(limites, false, L.point(220, 180)));
    m.mapa.setView(limites.getCenter(), zoom, { animate: false });
  }
  desenharMapaRede();
}

const MAPA_RAIO_M = 350;   // tamanho da mancha no mapa (ilustrativo, não é o alcance do sensor)
const MAPA_ESTADOS = { ok: "#3d8a78", atencao: "#d69442", alerta: "#c9695a", off: "#9aa6a3" };
const _estadoEstacao = i => !i.ativa ? "off" : REDE_VARS.some(v => i.flag[v]) ? "alerta" : REDE_VARS.some(v => i.amb[v]) ? "atencao" : "ok";

/* Cada estação vira um pino com uma mancha difusa na região medida. Pinos que ficariam
   sobrepostos são postos lado a lado, ligados por um traço à posição verdadeira. */
function desenharMapaRede() {
  const m = mapaRedeEstado, { mapa, camada, ponto } = m;
  if (!mapa || !ponto || !mapa._loaded) return;
  camada.clearLayers();
  document.querySelectorAll("[data-filtro]").forEach(b => b.classList.toggle("ativo", b.dataset.filtro === m.filtro));
  const itens = m.itens.filter(i => m.filtro === "todas" || (m.filtro === "ok") === (_estadoEstacao(i) === "ok"));
  L.marker([ponto.lat, ponto.lon], { icon: L.divIcon({ className: "rede-alvo", iconSize: [14, 14] }), title: `Ponto de interesse: ${ponto.nome}` }).addTo(camada);
  const grupos = [];
  itens.forEach(i => {
    const q = mapa.latLngToLayerPoint([i.lat, i.lon]);
    const g = grupos.find(g => g.q.distanceTo(q) < 60);
    if (g) g.itens.push(i); else grupos.push({ q, itens: [i] });
  });
  const pinos = [];
  grupos.forEach(g => g.itens.forEach((i, k) => {
    const cor = MAPA_ESTADOS[_estadoEstacao(i)];
    const xy = L.point(g.q.x + (k - (g.itens.length - 1) / 2) * 118, g.q.y);
    const pos = mapa.layerPointToLatLng(xy);
    L.circle([i.lat, i.lon], { pane: "gas", radius: MAPA_RAIO_M, stroke: false, fillColor: cor, fillOpacity: 0.45 / Math.sqrt(g.itens.length), interactive: false }).addTo(camada);
    if (g.itens.length > 1) L.polyline([[i.lat, i.lon], pos], { color: cor, weight: 2, interactive: false }).addTo(camada);
    const curto = i.ativa && i.bruto ? `${_f(i.bruto.t)} °C · ${_f(i.bruto.u, 0)} %` : "offline";
    const detalhe = `<b>${escHtml(i.nome)}</b> (${i.id})` + (i.ativa && i.bruto ? `<br>Temperatura: ${_f(i.bruto.t)} °C<br>Umidade: ${_f(i.bruto.u, 0)} %<br>Pressão: ${_f(i.bruto.p)} hPa` : "<br>Sem leitura recente");
    L.marker(pos, {
      icon: L.divIcon({ className: "rede-pino", iconSize: [40, 40], html: `<span style="background:${cor}"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fff" stroke-width="2"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/></svg></span><small><b>${escHtml(i.nome)}</b>${curto}</small>` })
    }).bindTooltip(detalhe, { direction: "top", offset: [0, -22] }).addTo(camada);
    pinos.push([i.lat, i.lon]);
  }));
  // traço pontilhado entre as estações que a rede compara
  pinos.forEach((a, x) => pinos.slice(x + 1).forEach(b => L.polyline([a, b], { color: "#3d8a78", weight: 1, dashArray: "3 5", opacity: 0.7, interactive: false }).addTo(camada)));
}

/* ---------------------------- cadastro e edição ---------------------------- */
async function gravarRede(nova) {
  await salvarCamposConta({ rede: nova });
  preencherSeletoresEstacao(); atualizarTextosLocal();
}
async function removerEstacaoRede(id) {
  if (!confirm(`Remover a estação ${id} da sua rede? As leituras dela continuam no Firebase; só deixa de aparecer na sua conta.`)) return;
  try {
    const nova = { ...estado.conta.rede }; delete nova[id];
    await gravarRede(nova);
    if (estado.estacao === id) await escolherEstacao(CONFIG.estacao);
    avisar(`Estação ${id} removida da rede.`);
    atualizarRede(true);
  } catch (e) { avisar(e.message, true); }
}
async function aplicarSugestao(id, v) {
  if (!v || v.pouco) return;
  const atual = calDe(id), nova = { ...estado.conta.rede };
  const r = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
  nova[id] = { ...nova[id], cal: { t: r(atual.t - v.t, 1), u: r(atual.u - v.u, 0), p: r(atual.p - v.p, 1) } };
  try { await gravarRede(nova); avisar(`Correção aplicada à estação ${id}.`); atualizarRede(true); } catch (e) { avisar(e.message, true); }
}

function abrirFormRede(id) {
  const alvo = $("rede-form");
  const ex = id && estado.conta.rede[id], info = id ? estacaoInfo(id) : {};
  const v = ex || { nome: info.nome || "", lat: "", lon: "", altitude: "", cal: { t: 0, u: 0, p: 0 } };
  const cal = { t: 0, u: 0, p: 0, ...(v.cal || {}) };
  estadoRede.editando = id || null;
  alvo.className = "panel rede-form";
  alvo.innerHTML = `<div class="panel-heading"><div><h2>${ex ? "Editar estação" : "Adicionar estação à rede"}</h2><p>O identificador é o ESTACAO_ID gravado no firmware (est01 a est99). A localização é opcional, mas sem ela a estação usa o local da conta.</p></div></div>
    <fieldset class="rede-passos"><legend>Localização da estação</legend>
      <div class="rede-passo"><label for="rf-cep"><b>1</b> Digite o CEP</label><p>Ele preenche a rua e o bairro.</p>
        <span class="rede-inline"><input class="field-input" id="rf-cep" inputmode="numeric" maxlength="9" placeholder="00000-000"><button type="button" class="btn-sm solid" id="rf-buscar">Buscar CEP</button></span></div>
      <div class="rede-passo" id="rf-passo2"><label for="rf-rua"><b>2</b> Confira a rua e localize</label><p>Preenche a latitude e a longitude.</p>
        <span class="rede-inline"><input class="field-input" id="rf-rua" maxlength="120" placeholder="Rua e bairro"><button type="button" class="btn-sm solid" id="rf-buscar-rua">Localizar no mapa</button></span></div>
    </fieldset>
    <div class="rede-grid">
      <label>Identificador<input class="field-input" id="rf-id" maxlength="5" placeholder="est03" value="${id || ""}" ${ex ? "disabled" : ""}></label>
      <label>Nome<input class="field-input" id="rf-nome" maxlength="40" placeholder="Ex.: Talhão norte" value="${escHtml(v.nome || "")}"></label>
      <label>Correção de temperatura (°C)<input class="field-input" id="rf-ct" inputmode="decimal" value="${cal.t}"></label>
      <label>Correção de umidade (pontos)<input class="field-input" id="rf-cu" inputmode="decimal" value="${cal.u}"></label>
      <label>Correção de pressão (hPa)<input class="field-input" id="rf-cp" inputmode="decimal" value="${cal.p}"></label>
    </div>
    <details open><summary>Coordenadas (preenchidas no passo 2)</summary><div class="rede-grid">
      <label>Latitude<input class="field-input" id="rf-lat" inputmode="decimal" placeholder="-12.270" value="${v.lat ?? ""}"></label>
      <label>Longitude<input class="field-input" id="rf-lon" inputmode="decimal" placeholder="-38.970" value="${v.lon ?? ""}"></label>
      <label>Altitude (m)<input class="field-input" id="rf-alt" inputmode="decimal" placeholder="211" value="${v.altitude ?? ""}"></label>
    </div></details>
    <p class="muted-note" id="rf-msg" role="status">A correção é somada à leitura (ex.: -2 em umidade se o sensor lê 2 pontos a mais que a referência).</p>
    <div class="rede-botoes"><button class="primary-btn" id="rf-salvar">Salvar estação</button><button class="outline-btn" id="rf-cancelar">Cancelar</button></div>`;
  const msg = (texto, erro) => { const m = $("rf-msg"); m.className = erro ? "muted-note erro" : "muted-note"; m.textContent = texto; };
  const json = async url => { const r = await fetch(url); if (!r.ok) throw new Error("A busca falhou. Tente de novo."); return r.json(); };
  let cidade = String(localAtivo().nome).split(",").pop().replace(/\(.*?\)/, "").trim();
  estadoRede.faltaLocalizar = false;
  const pedirLocalizar = () => { estadoRede.faltaLocalizar = !!$("rf-rua").value.trim(); };
  $("rf-rua").addEventListener("input", pedirLocalizar);

  // passo 1: o CEP só preenche o endereço
  $("rf-buscar").addEventListener("click", async () => {
    const cep = $("rf-cep").value.replace(/\D/g, "");
    if (cep.length !== 8) return msg("Informe um CEP com 8 números.", true);
    msg("Buscando o CEP…");
    try {
      let e;
      try { const j = await json(`https://brasilapi.com.br/api/cep/v2/${cep}`); e = { rua: j.street, bairro: j.neighborhood, cidade: j.city }; }
      catch (x) { const j = await json(`https://viacep.com.br/ws/${cep}/json/`); if (j.erro) throw new Error("CEP não encontrado."); e = { rua: j.logradouro, bairro: j.bairro, cidade: j.localidade }; }
      cidade = e.cidade || cidade;
      $("rf-rua").value = [e.rua, e.bairro].filter(Boolean).join(", ");
      pedirLocalizar();
      $("rf-rua").focus();
      msg(e.rua ? "Rua preenchida. Agora clique em Localizar no mapa (passo 2)." : "Esse CEP não traz a rua. Escreva a rua no passo 2 e clique em Localizar no mapa.");
    } catch (x) { msg(x.message, true); }
  });

  // passo 2: a rua vira latitude e longitude
  $("rf-buscar-rua").addEventListener("click", async () => {
    const texto = $("rf-rua").value.trim();
    if (!texto) return msg("Escreva a rua e o bairro.", true);
    msg("Procurando no mapa…");
    try {
      const partes = texto.split(",").map(t => t.trim()).filter(Boolean);
      const tentativas = partes.length > 1 ? [texto, partes[0], partes[partes.length - 1]] : [texto];
      let achado = null, termo = "";
      for (termo of tentativas) {
        const q = new URLSearchParams({ format: "jsonv2", limit: "1", countrycodes: "br", q: `${termo}, ${cidade}` });
        achado = (await json(`https://nominatim.openstreetmap.org/search?${q}`))[0];
        if (achado) break;
      }
      if (!achado) throw new Error("Rua não encontrada no mapa. Confira o nome ou tente uma rua próxima.");
      const alt = (await json(`https://api.open-meteo.com/v1/elevation?latitude=${achado.lat}&longitude=${achado.lon}`)).elevation[0];
      $("rf-lat").value = Number(achado.lat).toFixed(4); $("rf-lon").value = Number(achado.lon).toFixed(4); $("rf-alt").value = Math.round(alt);
      estadoRede.faltaLocalizar = false;
      msg(`Encontrado: ${achado.display_name}.${partes.length > 1 && termo === partes[partes.length - 1] ? " Posição aproximada pelo bairro." : ""} Agora clique em Salvar estação.`);
    } catch (x) { msg(x.message, true); }
  });
  $("rf-cancelar").addEventListener("click", fecharFormRede);
  $("rf-salvar").addEventListener("click", salvarFormRede);
  alvo.scrollIntoView({ behavior: "smooth", block: "center" });
}
function fecharFormRede() { const a = $("rede-form"); a.className = "oculto"; a.innerHTML = ""; estadoRede.editando = null; }

async function salvarFormRede() {
  const m = $("rf-msg"); m.className = "muted-note";
  try {
    const id = estadoRede.editando || $("rf-id").value.trim().toLowerCase();
    if (!/^est\d{2}$/.test(id)) throw new Error("O identificador precisa ser est seguido de 2 números, como est03.");
    const nome = $("rf-nome").value.trim();
    if (!nome) throw new Error("Dê um nome à estação.");
    if (estadoRede.faltaLocalizar) throw new Error("Falta o passo 2: clique em Localizar no mapa antes de salvar.");
    const campo = k => $(k).value.trim().replace(",", ".");
    const lat = campo("rf-lat"), lon = campo("rf-lon"), alt = campo("rf-alt");
    const algum = lat !== "" || lon !== "";
    if (algum && (!(Math.abs(Number(lat)) <= 90) || !(Math.abs(Number(lon)) <= 180) || lat === "" || lon === "")) throw new Error("Informe latitude (−90 a 90) e longitude (−180 a 180) válidas, ou deixe as duas em branco.");
    if (alt !== "" && !Number.isFinite(Number(alt))) throw new Error("A altitude precisa ser um número.");
    const cal = {};
    [["t", "rf-ct", 15, "temperatura"], ["u", "rf-cu", 30, "umidade"], ["p", "rf-cp", 10, "pressão"]].forEach(([k, el_, lim, rot]) => {
      const n = Number(campo(el_) || 0);
      if (!Number.isFinite(n) || Math.abs(n) > lim) throw new Error(`Correção de ${rot}: use um número entre −${lim} e ${lim}.`);
      cal[k] = n;
    });
    const item = { nome, cal };
    if (algum) { item.lat = Number(lat); item.lon = Number(lon); }
    if (alt !== "") item.altitude = Number(alt);
    if (CONFIG.estacoes[id] && CONFIG.estacoes[id].tipo) item.tipo = CONFIG.estacoes[id].tipo;
    $("rf-salvar").disabled = true;
    await gravarRede({ ...estado.conta.rede, [id]: item });
    fecharFormRede(); avisar(`Estação ${id} salva na rede.`); atualizarRede(true);
  } catch (e) { m.className = "muted-note erro"; m.textContent = e.message; if ($("rf-salvar")) $("rf-salvar").disabled = false; }
}

function iniciarRede() {
  if (!$("rede")) return;
  $("rede-add").addEventListener("click", () => abrirFormRede());
  window.addEventListener("contamudou", () => { estadoRede.dados = {}; estadoRede.erros = {}; fecharFormRede(); renderRede(); if ($("rede").classList.contains("ativa")) atualizarRede(true); });
  setInterval(() => atualizarRede(false), 20000);
  renderRede();
}
if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", iniciarRede);
if (typeof module !== "undefined") module.exports = { fundirRede, viesRelativo, normalizarAoPonto, distanciaKm, chuvaDaRede, REDE };