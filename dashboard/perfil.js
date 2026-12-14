"use strict";

/* =====================================================================
   ClimaSense: página de perfil da conta
   Nome, perfis de atividade, local, estação principal, e-mail, senha, exportação e exclusão dos
   dados. Em modo demonstração (?demo=1) o perfil fica só no navegador e não há e-mail nem senha.
   ===================================================================== */

/* Grava campos do perfil em /usuarios/{uid} (ou no perfil local da demonstração) e espelha em estado.conta.
   Usada também pela rede de estações (rede.js). */
async function salvarCamposConta(campos, remover = []) {
  if (!estado.conta) throw new Error("Entre na sua conta.");
  if (modoLocal()) {
    const c = lerContaLocal() || {};
    Object.assign(c, campos); remover.forEach(k => { delete c[k]; });
    localStorage.setItem("conta_local", JSON.stringify(c));
  } else {
    if (Object.keys(campos).length) await dbUsuario("PATCH", "", campos);
    for (const k of remover) await dbUsuario("DELETE", "/" + k);
  }
  const conta = estado.conta;
  if ("nome" in campos) conta.nome = String(campos.nome);
  if ("email" in campos) conta.email = String(campos.email);
  if ("perfis" in campos) conta.perfis = lista(campos.perfis).filter(p => PERFIS[p]);
  if ("local" in campos) conta.local = normalizarLocal(campos.local);
  if ("rede" in campos) conta.rede = normalizarRede(campos.rede);
  if (remover.includes("local")) conta.local = null;
}

async function reautenticar(senha) {
  if (!senha) throw new Error("Informe a sua senha atual.");
  const j = await idCall("signInWithPassword", { email: estado.conta.email, password: senha });
  return gravarSessaoDe(j, estado.conta.email);       // token novo: o Firebase exige login recente para trocar e-mail e senha
}

const _pf = { cep: null };
function pfMsg(id, msg, erro) { const e = $(id); if (e) { e.className = "muted-note" + (erro ? " erro" : ""); e.textContent = msg; } }
async function pfExecutar(btn, msgId, tarefa, ok) {
  btn.disabled = true; pfMsg(msgId, "Salvando…");
  try { await tarefa(); pfMsg(msgId, ok); avisar(ok); renderConta(); }
  catch (e) { pfMsg(msgId, e.message, true); }
  finally { btn.disabled = false; }
}

function renderPerfil() {
  const alvo = $("perfil-conteudo");
  if (!alvo) return;
  const c = estado.conta;
  if (!c) {
    alvo.innerHTML = `<section class="panel rede-vazio"><h2>Entre para ver e editar o seu perfil</h2><p>Com uma conta você guarda as suas atividades, o local, a rede de estações e a agenda.</p><button class="primary-btn" id="pf-entrar">Entrar ou criar conta</button></section>`;
    $("pf-entrar").addEventListener("click", () => abrirModal("entrar"));
    return;
  }
  _pf.cep = null;
  const local = c.local || localPadrao(), demo = modoLocal();
  const regras = Object.values(c.regras || {});
  const nDias = regras.reduce((s, a) => s + Object.keys(a.dias || {}).length, 0);
  const nRede = Object.keys(c.rede || {}).length;
  const criada = c.criadoEm ? new Date(c.criadoEm).toLocaleDateString("pt-BR") : "—";
  const inicial = escHtml((c.nome || c.email || "?").trim().charAt(0).toUpperCase());
  const opcEst = Object.entries(estacoesDisponiveis()).map(([id, e]) => `<option value="${id}"${id === idEstacao() ? " selected" : ""}>${escHtml(e.nome || id)} (${id})</option>`).join("");
  const choice = (v, ic, t, s) => `<label class="choice sq"><input type="checkbox" name="p-perfil" value="${v}"${c.perfis.includes(v) ? " checked" : ""}><span class="oc"><span class="oc-ic">${icone(ic, 18)}</span><strong>${t}</strong><small>${s}</small><i></i></span></label>`;

  alvo.innerHTML = `
  <section class="panel perfil-topo">
    <span class="perfil-avatar">${inicial}</span>
    <div><h2>${escHtml(c.nome || "Sem nome")}</h2><p>${demo ? "Perfil de demonstração (só neste navegador)" : escHtml(c.email)}</p></div>
    <dl class="perfil-contagem"><div><dt>Atividades</dt><dd>${regras.length}</dd></div><div><dt>Dias agendados</dt><dd>${nDias}</dd></div><div><dt>Estações na rede</dt><dd>${nRede}</dd></div><div><dt>Conta criada em</dt><dd>${criada}</dd></div></dl>
  </section>

  <section class="panel perfil-bloco"><div class="panel-heading"><div><h2>Dados pessoais</h2><p>O nome aparece na saudação e nos avisos.</p></div></div>
    <label class="perfil-campo">Nome<input class="field-input" id="pf-nome" maxlength="60" value="${escHtml(c.nome)}"></label>
    <div class="perfil-campo">Perfil de atividades<div class="choice-grid">${choice("escola", "book", "Escola", "Educação física e eventos")}${choice("agricola", "leaf", "Agrícola", "Pulverização, irrigação, colheita")}</div></div>
    <p class="muted-note">As atividades que você já ativou continuam; o perfil muda quais recomendadas aparecem para ativar na aba Regras.</p>
    <div class="rede-botoes"><button class="primary-btn" id="pf-salvar-dados">Salvar dados pessoais</button></div><p class="muted-note" id="pf-m1" role="status"></p></section>

  <section class="panel perfil-bloco"><div class="panel-heading"><div><h2>Local da conta</h2><p>Usado na previsão da Open-Meteo e na pressão ao nível do mar.</p></div></div>
    <p class="perfil-atual">${escHtml(local.nome)} · latitude ${fmt(local.lat, 3)} · longitude ${fmt(local.lon, 3)} · altitude ${fmt(local.altitude, 0)} m${c.local ? "" : " (local padrão)"}</p>
    <div class="rede-grid">
      <label class="perfil-campo">CEP<span class="rede-inline"><input class="field-input" id="pf-cep" inputmode="numeric" maxlength="9" placeholder="00000-000"><button type="button" class="btn-sm" id="pf-buscar">Buscar</button></span></label>
      <label class="perfil-campo">Nome do local<input class="field-input" id="pf-lnome" maxlength="60" value="${escHtml(local.nome)}"></label>
      <label class="perfil-campo">Latitude<input class="field-input" id="pf-lat" inputmode="decimal" value="${local.lat}"></label>
      <label class="perfil-campo">Longitude<input class="field-input" id="pf-lon" inputmode="decimal" value="${local.lon}"></label>
      <label class="perfil-campo">Altitude (m)<input class="field-input" id="pf-alt" inputmode="decimal" value="${local.altitude}"></label>
    </div>
    <p class="muted-note">Só nome, coordenadas e altitude são guardados; o CEP e o endereço não. Uma altitude errada desloca a pressão ao nível do mar (cerca de 1 hPa a cada 8 m).</p>
    <div class="rede-botoes"><button class="primary-btn" id="pf-salvar-local">Salvar local</button>${c.local ? `<button class="outline-btn" id="pf-local-padrao">Usar o local padrão</button>` : ""}</div><p class="muted-note" id="pf-m2" role="status"></p></section>

  <section class="panel perfil-bloco"><div class="panel-heading"><div><h2>Estação principal</h2><p>A estação mostrada na Visão geral, no Histórico e nas Atividades.</p></div></div>
    <div class="rede-botoes"><select class="field-input" id="pf-estacao">${opcEst}</select><button class="primary-btn" id="pf-salvar-est">Usar esta estação</button><button class="outline-btn" id="pf-ir-rede">Gerenciar a rede de estações</button></div><p class="muted-note" id="pf-m3" role="status"></p></section>

  ${demo ? `<section class="panel perfil-bloco"><div class="panel-heading"><div><h2>E-mail e senha</h2></div></div><p class="muted-note">Indisponível no modo demonstração: o perfil fica só neste navegador e não usa senha.</p></section>` : `
  <section class="panel perfil-bloco"><div class="panel-heading"><div><h2>E-mail e senha</h2><p>Por segurança, pedimos a senha atual para mudar qualquer um dos dois.</p></div></div>
    <div class="rede-grid">
      <label class="perfil-campo">Novo e-mail<input class="field-input" type="email" id="pf-email" autocomplete="email" placeholder="${escHtml(c.email)}"></label>
      <label class="perfil-campo">Senha atual<input class="field-input" type="password" id="pf-senha-e" autocomplete="current-password"></label>
    </div><div class="rede-botoes"><button class="primary-btn" id="pf-salvar-email">Alterar e-mail</button></div><p class="muted-note" id="pf-m4" role="status"></p>
    <div class="rede-grid" style="margin-top:14px">
      <label class="perfil-campo">Senha atual<input class="field-input" type="password" id="pf-senha-a" autocomplete="current-password"></label>
      <label class="perfil-campo">Nova senha<input class="field-input" type="password" id="pf-senha-n" autocomplete="new-password" placeholder="Mínimo de 6 caracteres"></label>
      <label class="perfil-campo">Repita a nova senha<input class="field-input" type="password" id="pf-senha-r" autocomplete="new-password"></label>
    </div><div class="rede-botoes"><button class="primary-btn" id="pf-salvar-senha">Alterar senha</button></div><p class="muted-note" id="pf-m5" role="status"></p></section>`}

  <section class="panel perfil-bloco perfil-perigo"><div class="panel-heading"><div><h2>Seus dados</h2><p>Você pode baixar tudo o que a conta guarda ou apagar a conta.</p></div></div>
    <div class="rede-botoes"><button class="outline-btn" id="pf-exportar">Baixar meus dados (JSON)</button></div><p class="muted-note" id="pf-m6" role="status"></p>
    <div class="perfil-excluir"><strong>Excluir conta</strong><p>Apaga o perfil, as atividades, os dias agendados e a rede de estações. As leituras das estações não são da conta e continuam no banco. Não dá para desfazer.</p>
      <div class="rede-grid">${demo ? "" : `<label class="perfil-campo">Senha atual<input class="field-input" type="password" id="pf-senha-x" autocomplete="current-password"></label>`}
        <label class="perfil-campo">Digite EXCLUIR para confirmar<input class="field-input" id="pf-confirma" autocomplete="off"></label></div>
      <div class="rede-botoes"><button class="btn-sm perigo" id="pf-excluir">Excluir minha conta</button></div><p class="muted-note" id="pf-m7" role="status"></p></div></section>`;

  const num = id => $(id).value.trim().replace(",", ".");
  $("pf-salvar-dados").addEventListener("click", e => pfExecutar(e.currentTarget, "pf-m1", async () => {
    const nome = $("pf-nome").value.trim();
    if (!nome) throw new Error("Informe o seu nome.");
    const perfis = Array.from(document.querySelectorAll('input[name="p-perfil"]:checked')).map(x => x.value);
    if (!perfis.length) throw new Error("Escolha pelo menos um perfil.");
    await salvarCamposConta({ nome, perfis });
    if (typeof renderRegras === "function") renderRegras();
  }, "Dados pessoais salvos."));

  $("pf-buscar").addEventListener("click", async () => {
    pfMsg("pf-m2", "Buscando…");
    try {
      const l = await buscarCep($("pf-cep").value);
      $("pf-lnome").value = l.nome; $("pf-lat").value = l.lat; $("pf-lon").value = l.lon; $("pf-alt").value = l.altitude;
      pfMsg("pf-m2", `${l.nome} · altitude ${l.altitude} m` + (l.exato ? "" : " (centro da cidade). Confira e clique em Salvar local."));
    } catch (e) { pfMsg("pf-m2", e.message, true); }
  });
  const aplicarLocal = () => { estado.api = null; estado.leituras = []; atualizarTextosLocal(); atualizar(); atualizarApi(); renderPerfil(); };
  $("pf-salvar-local").addEventListener("click", e => pfExecutar(e.currentTarget, "pf-m2", async () => {
    const l = normalizarLocal({ nome: $("pf-lnome").value.trim() || "Local da estação", lat: num("pf-lat"), lon: num("pf-lon"), altitude: num("pf-alt") });
    if (!l || num("pf-lat") === "" || num("pf-lon") === "" || num("pf-alt") === "") throw new Error("Informe latitude (−90 a 90), longitude (−180 a 180) e altitude válidas.");
    await salvarCamposConta({ local: l });
    aplicarLocal();
  }, "Local salvo. A previsão e a pressão ao nível do mar já usam o novo local."));
  const padrao = $("pf-local-padrao");
  if (padrao) padrao.addEventListener("click", e => pfExecutar(e.currentTarget, "pf-m2", async () => { await salvarCamposConta({}, ["local"]); aplicarLocal(); }, "Voltou ao local padrão."));

  $("pf-salvar-est").addEventListener("click", e => pfExecutar(e.currentTarget, "pf-m3", async () => { await escolherEstacao($("pf-estacao").value); }, "Estação principal atualizada."));
  $("pf-ir-rede").addEventListener("click", () => irParaAba("rede"));

  if (!demo) {
    $("pf-salvar-email").addEventListener("click", e => pfExecutar(e.currentTarget, "pf-m4", async () => {
      const novo = $("pf-email").value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(novo)) throw new Error("Informe um e-mail válido.");
      if (novo.toLowerCase() === String(c.email).toLowerCase()) throw new Error("Esse já é o seu e-mail.");
      const s = await reautenticar($("pf-senha-e").value);
      const j = await idCall("update", { idToken: s.idToken, email: novo });
      gravarSessaoDe(j, novo);
      await salvarCamposConta({ email: novo });
      renderPerfil();
    }, "E-mail alterado. Use o novo e-mail para entrar."));
    $("pf-salvar-senha").addEventListener("click", e => pfExecutar(e.currentTarget, "pf-m5", async () => {
      const nova = $("pf-senha-n").value;
      if (nova.length < 6) throw new Error("A nova senha precisa ter pelo menos 6 caracteres.");
      if (nova !== $("pf-senha-r").value) throw new Error("As duas senhas novas não são iguais.");
      const s = await reautenticar($("pf-senha-a").value);
      const j = await idCall("update", { idToken: s.idToken, password: nova });
      gravarSessaoDe(j, c.email);
      ["pf-senha-a", "pf-senha-n", "pf-senha-r"].forEach(id => { $(id).value = ""; });
    }, "Senha alterada."));
  }

  $("pf-exportar").addEventListener("click", async e => {
    e.currentTarget.disabled = true;
    try {
      const bruto = modoLocal() ? (lerContaLocal() || {}) : (await dbUsuario("GET", "")) || {};
      const blob = new Blob([JSON.stringify({ exportadoEm: new Date().toISOString(), conta: { email: c.email, ...bruto } }, null, 2)], { type: "application/json" });
      const a = el("a", { href: URL.createObjectURL(blob), download: "climasense-meus-dados.json" });
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      pfMsg("pf-m6", "Arquivo gerado. A senha não é guardada pelo ClimaSense, então não vai no arquivo.");
    } catch (err) { pfMsg("pf-m6", err.message, true); }
    finally { e.currentTarget.disabled = false; }
  });

  $("pf-excluir").addEventListener("click", async e => {
    const btn = e.currentTarget;
    try {
      if ($("pf-confirma").value.trim() !== "EXCLUIR") throw new Error("Digite EXCLUIR (em maiúsculas) para confirmar.");
      btn.disabled = true; pfMsg("pf-m7", "Excluindo…");
      if (modoLocal()) { localStorage.removeItem("conta_local"); localStorage.setItem("conta_local_ativa", "0"); }
      else {
        const s = await reautenticar($("pf-senha-x").value);
        await dbUsuario("DELETE", "");
        await idCall("delete", { idToken: s.idToken });
      }
      contaSair(); limparDadosDoNavegador();
      Object.keys(graficos).forEach(k => { try { graficos[k].destroy(); } catch (x) { /* ignora */ } delete graficos[k]; });
      renderTudo(); renderRegras(); atualizar(); irParaAba("visao");
      avisar("Conta excluída.");
    } catch (err) { pfMsg("pf-m7", err.message, true); btn.disabled = false; }
  });
}

function iniciarPerfil() {
  if (!$("perfil")) return;
  window.addEventListener("contamudou", () => { if ($("perfil").classList.contains("ativa") || !estado.conta) renderPerfil(); });
  renderPerfil();
}
if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", iniciarPerfil);