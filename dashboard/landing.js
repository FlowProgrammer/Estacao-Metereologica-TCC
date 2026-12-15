"use strict";
/* Landing page do ClimaSense.
   - Quem já tem sessão salva vai direto ao painel (use ?site para ver a landing mesmo assim).
   - Os dados do cartão vêm de /api/leituras (a mesma função do painel), sem login. */
(function () {
  const q = new URLSearchParams(location.search);
  const logado = !!(localStorage.getItem("sessao") || localStorage.getItem("conta_local_ativa") === "1");
  if (logado && !q.has("site")) { location.replace("painel.html" + (q.has("demo") ? "?demo=1" : "")); return; }

  const ESTACOES = ["est02", "est01"];     // tenta a real; se estiver sem dados, usa a simulada
  const NOMES = { est01: "estação simulada", est02: "estação real" };
  const LOCAL = "Feira de Santana, BA";
  const $ = id => document.getElementById(id);
  const fmt = (v, d) => v.toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
  const valida = l => isFinite(l.ts) && l.p > 870 && l.p < 1090 && l.t > -20 && l.t < 60 && l.u >= 0 && l.u <= 100;

  function converter(obj) {
    return Object.entries(obj || {})
      .map(([k, v]) => ({ ts: typeof v.rx === "number" ? v.rx / 1000 : Number(v.ts ?? k), t: Number(v.t), u: Number(v.u), p: Number(v.p) }))
      .filter(valida).sort((a, b) => a.ts - b.ts);
  }
  function demo() {
    const agora = Date.now() / 1000, r = [];
    for (let i = 180; i >= 0; i--) {
      const ts = agora - i * 60;
      r.push({ ts, t: 30 - (180 - i) * 0.012 + Math.sin(i / 14) * 0.25, u: 59, p: 1014.5 });
    }
    return r;
  }
  async function buscar() {
    if (q.has("demo")) return { id: "est01", dados: demo() };
    for (const id of ESTACOES) {
      try {
        const r = await fetch(`/api/leituras?est=${id}&limite=400`, { cache: "no-store" });
        if (!r.ok) continue;
        const dados = converter(await r.json());
        if (dados.length) return { id, dados };
      } catch (e) { /* tenta a próxima */ }
    }
    return null;
  }

  function desenhar(serie) {
    const svg = $("lv-svg"), W = 520, H = 150, pad = 10;
    const ts = serie.map(l => l.ts), tv = serie.map(l => l.t);
    const x0 = Math.min(...ts), x1 = Math.max(...ts) || x0 + 1;
    let lo = Math.min(...tv), hi = Math.max(...tv);
    if (hi - lo < 1) { const m = (hi + lo) / 2; lo = m - 0.5; hi = m + 0.5; }
    const X = t => pad + ((t - x0) / (x1 - x0 || 1)) * (W - 2 * pad);
    const Y = v => H - pad - ((v - lo) / (hi - lo)) * (H - 2 * pad - 8) - 4;
    // reduz para no máximo ~60 pontos
    const passo = Math.max(1, Math.floor(serie.length / 60));
    const pts = serie.filter((_, i) => i % passo === 0 || i === serie.length - 1).map(l => [X(l.ts), Y(l.t)]);
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) {
      const [px, py] = pts[i - 1], [cx, cy] = pts[i], mx = (px + cx) / 2;
      d += ` C${mx.toFixed(1)},${py.toFixed(1)} ${mx.toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${cy.toFixed(1)}`;
    }
    const ult = pts[pts.length - 1];
    let grade = "";
    for (let i = 0; i <= 3; i++) { const y = pad + 4 + i * ((H - 2 * pad - 8) / 3); grade += `<line x1="0" x2="${W}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,.1)"/>`; }
    for (let i = 0; i <= 3; i++) { const x = pad + i * ((W - 2 * pad) / 3); grade += `<line y1="0" y2="${H}" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" stroke="rgba(255,255,255,.1)"/>`; }
    svg.innerHTML = `<defs><linearGradient id="lg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a8e6c3" stop-opacity=".35"/><stop offset="1" stop-color="#a8e6c3" stop-opacity="0"/></linearGradient></defs>${grade}
      <path d="${d} L${ult[0].toFixed(1)},${H} L${pts[0][0].toFixed(1)},${H} Z" fill="url(#lg)"/>
      <path d="${d}" fill="none" stroke="#a8e6c3" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      <circle cx="${ult[0].toFixed(1)}" cy="${ult[1].toFixed(1)}" r="4" fill="#a8e6c3"/>`;
    const hh = t => new Date(t * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    $("lv-eixo").innerHTML = [0, 1 / 3, 2 / 3, 1].map(f => `<span>${hh(x0 + f * (x1 - x0))}</span>`).join("");
  }

  function mostrar(res) {
    if (!res) {
      $("lv-tag").textContent = "SEM LEITURAS"; $("lv-tag").classList.add("off");
      $("lv-nota").textContent = "Não foi possível obter as leituras agora. Tente novamente em instantes.";
      return;
    }
    const { id, dados } = res, ult = dados[dados.length - 1], agora = Date.now() / 1000;
    const idade = agora - ult.ts, ao_vivo = q.has("demo") || idade < 15 * 60;
    $("lv-temp").textContent = fmt(ult.t, 1) + " °C";
    $("lv-umid").textContent = Math.round(ult.u) + "%";
    $("lv-pres").textContent = fmt(ult.p, 1) + " hPa";
    $("lv-local").textContent = LOCAL;
    const tag = $("lv-tag");
    tag.classList.toggle("off", !ao_vivo);
    tag.textContent = ao_vivo ? "AO VIVO" : "ÚLTIMA LEITURA";
    let janela = dados.filter(l => l.ts >= ult.ts - 3 * 3600);
    if (janela.length < 2) janela = dados.slice(-40);
    if (janela.length >= 2) desenhar(janela);
    const quando = new Date(ult.ts * 1000).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    $("lv-janela").textContent = janela[janela.length - 1].ts - janela[0].ts >= 2.5 * 3600 ? "Últimas 3 horas" : "Leituras recentes";
    $("lv-nota").textContent = (q.has("demo") ? "Dados de demonstração" : "Dados da " + NOMES[id]) + " · " + (ao_vivo ? "atualizado há " + (idade < 90 ? "instantes" : Math.round(idade / 60) + " min") : "última leitura em " + quando);
  }

  async function ciclo() { mostrar(await buscar()); }
  ciclo(); setInterval(ciclo, 30000);
})();