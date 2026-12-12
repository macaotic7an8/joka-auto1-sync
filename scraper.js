const { chromium } = require('playwright');

const SB_HOST = ["lwhsnaujqgjrknhyssyf", "supabase", "co"].join(".");
const SB_URL = "https:" + "//" + SB_HOST;
const SB_KEY = "sb_publishable_57BDd94eXdBrEEV2KLMD-g_f6LlbY67";

const MAX_PAGINAS = 250;
const LOTE_UPLOAD_CARROS = 120;
const DETALHAR_TOP_CARROS = 300;

function montarUrlAuto1(paramChannel, pageNum) {
  const host = ["www", "auto1", "com"].join(".");
  const path = "/pt/app/merchant/cars";
  const params = new URLSearchParams({
    channel: paramChannel,
    dir: "asc",
    page: String(pageNum),
    powerUnit: "hp",
    sort: "price"
  });
  return "https:" + "//" + host + path + "?" + params.toString();
}

function montarUrlFichaCarro(ref) {
  const host = ["www", "auto1", "com"].join(".");
  return "https:" + "//" + host + "/pt/app/merchant/car/" + ref;
}

async function limparLotesAntigosCanal(prefixo) {
  await fetch(SB_URL + "/rest/v1/carros_auto1?id=like." + prefixo + "*", {
    method: "DELETE",
    headers: { "apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY }
  });
}

async function enviarRegistoSupabase(idRegisto, textoBruto) {
  if (!textoBruto.trim()) return;
  const res = await fetch(SB_URL + "/rest/v1/carros_auto1", {
    method: "POST",
    headers: {
      "apikey": SB_KEY,
      "Authorization": "Bearer " + SB_KEY,
      "Content-Type": "application/json",
      "Prefer": "resolution=merge-duplicates"
    },
    body: JSON.stringify({ id: idRegisto, texto_bruto: textoBruto, atualizado_em: new Date().toISOString() })
  });
  if (!res.ok) throw new Error(await res.text());
}

async function garantirSessao(page) {
  const urlTeste = montarUrlAuto1("24h", 1);
  await page.goto(urlTeste, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => document.body.innerText.includes("Referência:"), { timeout: 12000 }).catch(() => {});

  let logado = await page.evaluate(() => document.body.innerText.includes("Referência:"));
  if (logado) {
    console.log("Sessao ativa via cookies!");
    return;
  }

  console.log("A efetuar login automatico com email e password...");
  if (!process.env.AUTO1_EMAIL || !process.env.AUTO1_PASS) {
    throw new Error("Configura AUTO1_EMAIL e AUTO1_PASS nos Secrets do GitHub!");
  }

  try {
    const btnCookie = page.locator('button:has-text("Aceitar"), button:has-text("Accept")').first();
    if (await btnCookie.isVisible({ timeout: 2000 })) await btnCookie.click();
  } catch (e) {}

  const inputEmail = page.locator('input[type="email"], input[name*="email"], input[name*="username"]').first();
  const inputPass = page.locator('input[type="password"]').first();

  await inputEmail.waitFor({ timeout: 15000 });
  await inputEmail.fill(process.env.AUTO1_EMAIL.trim());
  await inputPass.fill(process.env.AUTO1_PASS.trim());
  await inputPass.press('Enter');

  await page.waitForTimeout(6000);
  await page.goto(urlTeste, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => document.body.innerText.includes("Referência:"), { timeout: 12000 }).catch(() => {});

  logado = await page.evaluate(() => document.body.innerText.includes("Referência:"));
  if (!logado) {
    throw new Error("Nao foi possivel entrar na AUTO1.");
  }
  console.log("Login automatico efetuado com sucesso!");
}

function procurarDadosNoJson(obj, resultado) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) procurarDadosNoJson(item, resultado);
    return;
  }

  if (!resultado.ccExato && (obj.cubicCapacity || obj.engineCapacity || obj.displacement)) {
    const val = Number(obj.cubicCapacity || obj.engineCapacity || obj.displacement);
    if (val >= 500 && val <= 8000) resultado.ccExato = String(Math.round(val));
  }

  if (!resultado.co2Exato && (obj.co2Emission !== undefined || obj.co2 !== undefined || obj.co2Emissions !== undefined)) {
    const val = Number(obj.co2Emission ?? obj.co2 ?? obj.co2Emissions);
    if (val >= 0 && val <= 500) resultado.co2Exato = String(Math.round(val));
  }

  if (!resultado.registoExato && (obj.firstRegistrationDate || obj.firstRegistration || obj.registrationDate)) {
    const raw = String(obj.firstRegistrationDate || obj.firstRegistration || obj.registrationDate);
    const mIso = raw.match(new RegExp("(\\d\\d\\d\\d)-(\\d\\d)"));
    const mPt = raw.match(new RegExp("(\\d\\d)/(\\d\\d\\d\\d)"));
    if (mIso) resultado.registoExato = mIso.at(2) + "/" + mIso.at(1);
    else if (mPt) resultado.registoExato = mPt.at(1) + "/" + mPt.at(2);
  }

  if (!resultado.transporteExato && (obj.homeDeliveryPrice !== undefined || obj.deliveryPrice !== undefined || obj.shippingPrice !== undefined)) {
    const p = typeof obj.homeDeliveryPrice === 'object' ? obj.homeDeliveryPrice?.amount : (obj.homeDeliveryPrice ?? obj.deliveryPrice ?? obj.shippingPrice);
    const num = Number(p);
    if (num > 20 && num < 5000) resultado.transporteExato = String(Math.round(num));
  }

  if (Array.isArray(obj.images) && obj.images.length > 0 && resultado.galeria.length === 0) {
    const urls = obj.images.map(img => {
      if (typeof img === 'string') return img;
      return img.url || img.large || img.original || img.src || "";
    }).filter(u => u.startsWith("http") && !u.includes("svg"));
    if (urls.length > 0) resultado.galeria = urls;
  }

  for (const k of Object.keys(obj)) {
    procurarDadosNoJson(obj[k], resultado);
  }
}

// Extrai cada cartão isolado pelo seu link oficial "/car/REF" — impossível trocar foto, nome ou preço entre carros!
async function extrairUmaPaginaLista(context, paramChannel, pageNum) {
  const page = await context.newPage();
  try {
    const url = montarUrlAuto1(paramChannel, pageNum);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForFunction(() => document.body.innerText.includes("Referência:"), { timeout: 12000 }).catch(() => {});

    // Scroll para carregar todas as imagens lazy-load da página
    await page.evaluate(async () => {
      const altura = document.body.scrollHeight || 4500;
      for (let y = 0; y <= altura; y += 1000) {
        window.scrollTo(0, y);
        await new Promise(r => setTimeout(r, 90));
      }
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(400);

    const lista = await page.evaluate(() => {
      const resultados = [];
      const vistos = new Set();

      // 1. Procura todos os links para fichas de carros: href="/pt/app/merchant/car/XXXXXXX"
      const linksCarros = Array.from(document.querySelectorAll('a[href*="/car/"]'));

      for (const link of linksCarros) {
        const href = link.getAttribute('href') || "";
        const mRef = href.match(new RegExp("/car/([A-Z0-9]{6,10})", "i"));
        if (!mRef) continue;
        const ref = mRef.at(1).toUpperCase();
        if (vistos.has(ref)) continue;

        // Sobe até ao contentor completo deste cartão (o maior elemento pai que contém APENAS esta referência)
        let card = link;
        let melhorCard = link;
        for (let nivel = 0; nivel < 8 && card.parentElement && card.parentElement !== document.body; nivel++) {
          const pai = card.parentElement;
          const linksNoPai = Array.from(pai.querySelectorAll('a[href*="/car/"]')).map(a => {
            const m = (a.getAttribute('href') || "").match(new RegExp("/car/([A-Z0-9]{6,10})", "i"));
            return m ? m.at(1).toUpperCase() : "";
          }).filter(Boolean);
          const refsUnicasNoPai = new Set(linksNoPai);
          if (refsUnicasNoPai.size > 1) break; // Chegou à grelha com vários carros, para no anterior!
          melhorCard = pai;
          card = pai;
        }

        const txtCard = (melhorCard.innerText || "").trim();
        if (!txtCard) continue;
        vistos.add(ref);

        // Extrai a foto EXCLUSIVAMENTE de dentro deste cartão
        const imgsCard = Array.from(melhorCard.querySelectorAll('img')).map(img => ({
          src: img.currentSrc || img.src || img.getAttribute('data-src') || "",
          w: img.width || img.naturalWidth || 0
        })).filter(i =>
          i.src.startsWith("http") &&
          !i.src.includes("svg") &&
          !i.src.includes("logo") &&
          !i.src.includes("flag") &&
          !i.src.includes("icon")
        );
        imgsCard.sort((a, b) => b.w - a.w);
        const fotoUrl = imgsCard.length > 0 ? imgsCard.at(0).src : "";

        // Extrai o título real (Marca + Modelo) EXCLUSIVAMENTE de dentro deste cartão
        const linhas = txtCard.split('\n').map(l => l.trim()).filter(Boolean);
        let titulo = linhas.find(l => {
          if (l.length <= 3) return false;
          if (l.includes("€")) return false;
          if (l.toLowerCase().includes("leil")) return false;
          if (l.toLowerCase().includes("termina")) return false;
          if (l.toLowerCase().includes("refer")) return false;
          if (l.toLowerCase().includes("licita")) return false;
          if (l.toLowerCase().includes("oferta")) return false;
          if (l.toLowerCase().includes("entrega")) return false;
          if (new RegExp("\\d\\d:\\d\\d").test(l)) return false;
          if (new RegExp("^\\d+\\s*km", "i").test(l)) return false;
          return new RegExp("[a-zA-Z]{2,}").test(l);
        }) || "Automóvel Usado";

        // Extrai o preço EXCLUSIVAMENTE de dentro deste cartão (ignorando visualizações "10268 x")
        let precoExato = "";
        for (const l of linhas) {
          if (l.includes("€") && !new RegExp("\\bx\\b", "i").test(l)) {
            const mP = l.match(/([\d.,]+)/);
            if (mP && mP.at(1)) {
              const num = Number(mP.at(1).replace(/\./g, "").replace(",", "."));
              if (num >= 50 && num <= 200000) {
                precoExato = String(Math.round(num));
                break;
              }
            }
          }
        }

        const linhasFiltradas = linhas.filter(l => !new RegExp("^\\d+\\s*x$", "i").test(l));
const linhasBrutas = [titulo, "Referência: " + ref, ...linhasFiltradas].join('\n');
resultados.push({
ref,
titulo,
fotoUrl,
linhasBrutas,
texto: "---CARRO---\nTITULO: " + titulo + "\nREF: " + ref + "\nFOTO_URL: " + fotoUrl + (precoExato ? ("\nPRECO_EXATO: " + precoExato) : "") + "\n" + linhasBrutas
});
}
return resultados;
});
await page.close();
return lista;
} catch (e) {
await page.close();
return [];
}
}
async function extrairDetalhesFicha(context, ref) {
const page = await context.newPage();
const dadosApi = { transporteExato: "", registoExato: "", ccExato: "", co2Exato: "", galeria: [] };
page.on('response', async (response) => {
try {
const url = response.url();
if (url.includes("auto1.com")) {
const ct = response.headers()['content-type'] || "";
if (ct.includes("application/json")) {
const json = await response.json();
procurarDadosNoJson(json, dadosApi);
}
}
} catch (e) {}
});
try {
await page.goto(montarUrlFichaCarro(ref), { waitUntil: 'domcontentloaded', timeout: 25000 });
await page.waitForTimeout(1800);
await page.evaluate(() => window.scrollTo(0, 650));
try {
await page.waitForFunction(() => {
const t = document.body.innerText || "";
return (t.includes("Entrega no meu endereço") || t.includes("6040-131") || t.includes("GAVIÃO")) && t.includes("€");
}, { timeout: 5000 });
} catch (e) {}
const dadosVisuais = await page.evaluate(() => {
const txt = document.body.innerText || "";
let tituloExato = "";
const docTitle = (document.title || "").split("|").at(0).split(" - AUTO1").at(0).trim();
if (docTitle.length > 3 && !docTitle.toLowerCase().includes("auto1") && !docTitle.toLowerCase().includes("leil")) {
tituloExato = docTitle;
}
let precoFichaExato = "";
const mPrecoFicha = txt.match(new RegExp("(?:Licita..o\s+m.nima|Licita..o\s+atual|Pre.o\s+de\s+compra\s+imediata|Lance\s+m.nimo)\s*:?\s*€\s*([\d.,]+)", "i"));
if (mPrecoFicha && mPrecoFicha.at(1)) {
precoFichaExato = mPrecoFicha.at(1).replace(/./g, "").replace(",", ".");
}
let transporteExato = "";
const idxEntrega = txt.indexOf("Entrega no meu endereço");
const idxCp = txt.indexOf("6040-131");
const posInicio = idxEntrega !== -1 ? idxEntrega : idxCp;
if (posInicio !== -1) {
const blocoTransp = txt.slice(posInicio, posInicio + 700);
const mEuro = blocoTransp.match(/€\s*([\d.,]+)/);
if (mEuro && mEuro.at(1)) {
transporteExato = mEuro.at(1).replace(/./g, "").replace(",", ".");
}
}
let registoExato = "";
const mReg = txt.match(new RegExp("Primeiro registo:\s*(\d\d/\d\d\d\d)", "i"));
if (mReg && mReg.at(1)) registoExato = mReg.at(1);
let ccExato = "";
const mCc = txt.match(new RegExp("Cilindrada\s*:?\s*([\d.]+)\s*(?:cm³|ccm|cc)", "i")) || txt.match(new RegExp("\b(\d[\d.]+\d)\s*(?:cm³|ccm|cc)\b", "i"));
if (mCc && mCc.at(1)) ccExato = mCc.at(1).replace(/./g, "");
let co2Exato = "";
const mCo2 = txt.match(new RegExp("(?:Emiss.es(?:\s+de)?\s+CO2|CO2)\s*:?\s*(\d+)\sg/km", "i")) ||
txt.match(new RegExp("\b(\d\d\d?)\sg\s*(?:CO2)?/km\b", "i"));
if (mCo2 && mCo2.at(1)) co2Exato = mCo2.at(1);
const imgsTopo = Array.from(document.querySelectorAll('img')).map(img => {
const r = img.getBoundingClientRect();
const src = img.currentSrc || img.src || img.getAttribute('data-src') || "";
return { src, top: r.top + window.scrollY, left: r.left, w: r.width || img.naturalWidth };
}).filter(item =>
item.src.startsWith("http") &&
(item.src.includes("auto1") || item.src.includes("img") || item.src.includes("cloudfront")) &&
!item.src.includes("svg") &&
!item.src.includes("logo") &&
!item.src.includes("flag") &&
item.top < 850 &&
item.left < 900
);
const fotoMaior = imgsTopo.find(i => i.w > 250) || imgsTopo.at(0);
let galeria = [];
if (fotoMaior && fotoMaior.src.includes("/")) {
const pasta = fotoMaior.src.substring(0, fotoMaior.src.lastIndexOf("/") + 1);
galeria = imgsTopo.filter(i => i.src.startsWith(pasta)).map(i => i.src);
} else {
galeria = imgsTopo.map(i => i.src);
}
return { tituloExato, precoFichaExato, transporteExato, registoExato, ccExato, co2Exato, galeria };
});
await page.close();
const galeriaFinal = Array.from(new Set([
...dadosApi.galeria,
...dadosVisuais.galeria
])).slice(0, 30);
return {
tituloExato: dadosVisuais.tituloExato,
precoFichaExato: dadosVisuais.precoFichaExato,
transporteExato: dadosApi.transporteExato || dadosVisuais.transporteExato,
registoExato: dadosApi.registoExato || dadosVisuais.registoExato,
ccExato: dadosApi.ccExato || dadosVisuais.ccExato,
co2Exato: dadosApi.co2Exato || dadosVisuais.co2Exato,
galeria: galeriaFinal
};
} catch (e) {
await page.close();
return null;
}
}
async function extrairCanal(context, nomeCanal, paramChannel, prefixoLote, maxPaginas) {
console.log("A iniciar extracao isolada por cartao de [" + nomeCanal + "] (" + maxPaginas + " paginas)...");
let carrosCanal = [];
let bufferUpload = [];
let numLote = 1;
let limpouAntigos = false;
for (let p = 1; p <= maxPaginas; p++) {
const listaP = await extrairUmaPaginaLista(context, paramChannel, p);
if (listaP.length === 0) break;
carrosCanal.push(...listaP);
bufferUpload.push(...listaP);
if (bufferUpload.length >= LOTE_UPLOAD_CARROS) {
if (!limpouAntigos) {
await limparLotesAntigosCanal(prefixoLote);
limpouAntigos = true;
}
await enviarRegistoSupabase(prefixoLote + numLote, bufferUpload.map(c => c.texto).join("\n\n"));
console.log("[" + nomeCanal + "] Lote '" + prefixoLote + numLote + "' enviado (" + carrosCanal.length + " carros)");
numLote++;
bufferUpload = [];
}
await new Promise(r => setTimeout(r, 1200));
}
if (bufferUpload.length > 0) {
if (!limpouAntigos) {
await limparLotesAntigosCanal(prefixoLote);
limpouAntigos = true;
}
await enviarRegistoSupabase(prefixoLote + numLote, bufferUpload.map(c => c.texto).join("\n\n"));
console.log("[" + nomeCanal + "] Lote final '" + prefixoLote + numLote + "' enviado (Total: " + carrosCanal.length + " carros)");
}
const limiteDetalhe = Math.min(DETALHAR_TOP_CARROS, carrosCanal.length);
console.log("A detalhar fichas dos top " + limiteDetalhe + " carros de [" + nomeCanal + "]...");
for (let i = 0; i < limiteDetalhe; i += 6) {
const grupo = carrosCanal.slice(i, Math.min(i + 6, limiteDetalhe));
const resultadosGrupo = await Promise.all(grupo.map(c => extrairDetalhesFicha(context, c.ref)));
for (let j = 0; j < grupo.length; j++) {
const det = resultadosGrupo.at(j);
if (det) {
const tituloFinal = det.tituloExato || grupo.at(j).titulo;
const fotoCapaFinal = (det.galeria && det.galeria.length > 0) ? det.galeria.at(0) : grupo.at(j).fotoUrl;
let bloco = "---CARRO---\nTITULO: " + tituloFinal + "\nREF: " + grupo.at(j).ref + "\nFOTO_URL: " + fotoCapaFinal + "\n" + grupo.at(j).linhasBrutas;
if (det.precoFichaExato) bloco += "\nPRECO_EXATO: " + det.precoFichaExato;
if (det.transporteExato) bloco += "\nTRANSPORTE_EXATO: " + det.transporteExato;
else bloco += "\nSEM_TRANSPORTE_FICHA: SIM";
if (det.registoExato) bloco += "\nREGISTO_EXATO: " + det.registoExato;
if (det.ccExato) bloco += "\nCC_EXATO: " + det.ccExato;
if (det.co2Exato) bloco += "\nCO2_EXATO: " + det.co2Exato;
if (det.galeria && det.galeria.length > 0) bloco += "\nGALERIA_FOTOS: " + det.galeria.join("|");
grupo.at(j).texto = bloco;
}
}
await new Promise(r => setTimeout(r, 900));
}
const numLotesEnriquecidos = Math.ceil(limiteDetalhe / LOTE_UPLOAD_CARROS);
for (let l = 1; l <= numLotesEnriquecidos; l++) {
const fatia = carrosCanal.slice((l - 1) * LOTE_UPLOAD_CARROS, l * LOTE_UPLOAD_CARROS).map(c => c.texto).join("\n\n");
if (fatia.trim()) {
await enviarRegistoSupabase(prefixoLote + l, fatia);
}
}
console.log("[" + nomeCanal + "] Concluido: " + carrosCanal.length + " carros sincronizados!");
}
async function iniciar() {
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
viewport: { width: 1366, height: 900 }
});
if (process.env.AUTO1_COOKIES_JSON) {
try {
const rawCookies = JSON.parse(process.env.AUTO1_COOKIES_JSON.trim());
const cookiesLimpos = rawCookies.map(c => ({
name: c.name,
value: c.value,
domain: c.domain,
path: c.path || "/",
expires: c.expirationDate ? Math.floor(c.expirationDate) : -1,
httpOnly: Boolean(c.httpOnly),
secure: Boolean(c.secure),
sameSite: (c.sameSite === "no_restriction" || c.sameSite === "None") ? "None" :
(c.sameSite === "strict" || c.sameSite === "Strict") ? "Strict" : "Lax"
}));
await context.addCookies(cookiesLimpos);
} catch (e) {}
}
const page = await context.newPage();
await garantirSessao(page);
await page.close();
const canalArg = process.argv[2] || "ambos";
if (canalArg === "24h" || canalArg === "ambos") {
await extrairCanal(context, "Leiloes 24h", "24h", "lote_", MAX_PAGINAS);
}
if (canalArg === "ip" || canalArg === "ambos") {
await extrairCanal(context, "Compra Direta", "ip", "direta_lote_", MAX_PAGINAS);
}
await browser.close();
console.log("Atualizacao segura de 6h concluida com sucesso!");
}
iniciar();
