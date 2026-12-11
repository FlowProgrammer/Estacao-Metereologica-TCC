// GET/PUT/PATCH/DELETE /api/usuario?caminho=/regras   com   Authorization: Bearer <idToken>
// Só acessa /usuarios/{uid} do próprio dono do token. O Firebase confere o token (e as regras) de novo.
const { dbUrl, configurado, lerCorpo, semCache } = require("./_fb");

const METODOS = ["GET", "PUT", "PATCH", "DELETE"];

// Confere o token no Firebase Authentication (accounts:lookup) e devolve o uid verdadeiro da conta.
// Antes o uid era lido do conteúdo do token sem checar a assinatura. O resultado fica em cache por 5 minutos.
const verificados = new Map();
async function uidVerificado(token) {
  const hit = verificados.get(token);
  if (hit && hit.exp > Date.now()) return hit.uid;
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(process.env.FIREBASE_API_KEY)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: token })
  });
  if (!r.ok) return "";
  const j = await r.json();
  const uid = (j.users && j.users[0] && j.users[0].localId) || "";
  if (uid) {
    if (verificados.size > 500) verificados.clear();
    verificados.set(token, { uid, exp: Date.now() + 5 * 60 * 1000 });
  }
  return uid;
}

module.exports = async (req, res) => {
  semCache(res);
  if (!METODOS.includes(req.method)) return res.status(405).json({ erro: "Método não permitido" });
  if (!configurado(res, ["FIREBASE_DB_URL", "FIREBASE_API_KEY"])) return;
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  let uid = "";
  try { uid = token ? await uidVerificado(token) : ""; } catch (e) { return res.status(502).json({ erro: "Falha ao verificar a sessão" }); }
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) return res.status(401).json({ erro: "Sessão inválida" });
  const caminho = String(req.query.caminho || "");
  if (caminho !== "" && !/^\/[A-Za-z0-9_\/-]*$/.test(caminho)) return res.status(400).json({ erro: "Caminho inválido" });
  try {
    const opcoes = { method: req.method, headers: { "Content-Type": "application/json" } };
    if (req.method !== "GET" && req.method !== "DELETE") opcoes.body = JSON.stringify(lerCorpo(req));
    const r = await fetch(`${dbUrl()}/usuarios/${uid}${caminho}.json?auth=${encodeURIComponent(token)}`, opcoes);
    res.status(r.status).setHeader("Content-Type", "application/json").send((await r.text()) || "null");
  } catch (e) {
    res.status(502).json({ erro: "Falha ao consultar o banco" });
  }
};