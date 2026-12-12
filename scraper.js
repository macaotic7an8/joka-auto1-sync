const { chromium } = require('playwright');

const SB_HOST = ["lwhsnaujqgjrknhyssyf", "supabase", "co"].join(".");
const SB_URL = "https:" + "//" + SB_HOST;
const SB_KEY = "sb_publishable_57BDd94eXdBrEEV2KLMD-g_f6LlbY67";

const EMAIL = process.env.AUTO1_EMAIL;
const PASSWORD = process.env.AUTO1_PASSWORD;

const TRANSPORTE_PAIS = {
  PT: 180, ES: 480, FR: 780, BE: 880, NL: 880, LU: 880,
  DE: 980, AT: 1050, IT: 980, DK: 1150, SE: 1250, PL: 1180
};

function calcularTransportePT(paisRaw) {
  const p = String(paisRaw || "DE").toUpperCase().trim().slice(0, 2);
  return TRANSPORTE_PAIS[p] || 950;
}

async function limparTabelaPrefixo(prefixo) {
  await fetch(SB_URL + "/rest/v1/carros_auto1?id=like." + prefixo + "*", {
    method: "DELETE",
    headers: { "apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY }
  });
}

async function gravarSupabase(idRegisto, textoBruto) {
  if (!textoBruto.trim()) return;
  const res = await fetch(SB_URL + "/rest/v1/carros_auto1", {
    method: "POST",
    headers: {
      "apikey": SB_KEY,
      "Authorization": "Bearer " + SB_KEY,
      "Content-Type": "application/json",
      "Prefer": "resolution=merge-duplicates"
    },
    body: JSON.stringify({
      id: idRegisto,
      texto_bruto: textoBruto,
      atualizado_em: new Date().toISOString()
    })
  });
  if (!res.ok) throw new Error(await res.text());
}

function formatarCarroJson(item, canal) {
  const ref = String(item.stockNumber || item.id || item.reference || "").trim();
  const marca = item.manufacturerName || item.make || item.brand || "";
  const modelo = item.mainType || item.model || "";
  const versao = item.subType || item.version || item.title || "";
  const titulo = [marca, modelo, versao].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();

  const preco = Number(
    item.minimumBidPrice || item.buyNowPrice || item.price?.amount || item.price || item.currentBid || 0
  );
  if (!titulo || preco < 400 || preco > 75000) return null;

  const pais = String(item.countryCode || item.location?.country || item.country || "DE").toUpperCase();
  const transp = calcularTransportePT(pais);
  const km = Number(item.km || item.mileage || 0);
  const reg = item.firstRegistrationDate || item.firstRegistration || item.year || "";
  const comb = item.fuelType || item.fuel || "";
  const pot = item.powerHp || item.hp || "";
  const cc = item.cubicCapacity || item.displacement || "";
  const co2 = item.co2Emission || item.co2 || "";
  const caixa = item.gearType || item.transmission || "";

  let foto = "";
  if (Array.isArray(item.images) && item.images.length > 0) {
    const first = item.images.at(0);
    foto = typeof first === "string" ? first : (first.url || first.src || first.large || "");
  } else if (item.mainImage || item.imageUrl || item.thumbnailUrl) {
    foto = item.mainImage || item.imageUrl || item.thumbnailUrl;
  }
  if (foto && foto.startsWith("//")) foto = "https:" + foto;

  const hostAuto1 = ["www", "auto1", "com"].join(".");
  const link = ref ? ("https:" + "//" + hostAuto1 + "/pt/app/merchant/car/" + ref) : "";

  return [
    "---CARRO---",
    "TITULO: " + titulo,
    ref ? ("REF: " + ref) : "",
    "CANAL: " + canal,
    "PAIS_ORIGEM: " + pais,
    link ? ("LINK_ANUNCIO: " + link) : "",
    foto ? ("FOTO_URL: " + foto) : "",
    "PRECO_EXATO: " + Math.round(preco),
    "TRANSPORTE_EXATO: " + transp,
    reg ? ("Registo: " + reg) : "",
    km ? (km + " km") : "",
    comb ? ("Combustivel: " + comb) : "",
    pot ? (pot + " cv") : "",
    cc ? ("Cilindrada: " + cc + " cc") : "",
    co2 ? ("CO2: " + co2 + " g/km") : "",
    caixa ? ("Caixa: " + caixa) : ""
  ].filter(Boolean).join('\n');
}
function extrairListaDeObjeto(obj, encontrados) {
  if (!obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const el = obj.at(i);
      if (el && typeof el === "object" && (el.stockNumber || el.manufacturerName || el.minimumBidPrice || el.buyNowPrice)) {
        encontrados.push(el);
      } else {
        extrairListaDeObjeto(el, encontrados);
      }
    }
    return;
  }
  const chaves = Object.keys(obj);
  for (let i = 0; i < chaves.length; i++) {
    extrairListaDeObjeto(obj[chaves.at(i)], encontrados);
  }
}

async function recolherCanalAuto1(page, urlCanal, prefixoLote, nomeCanal) {
  console.log("A sincronizar canal: " + nomeCanal);
  const mapaCarros = new Map();

  const onResponse = async (response) => {
    try {
      const u = response.url();
      if (!u.includes("auto1.com")) return;
      const ct = response.headers()["content-type"] || "";
      if (!ct.includes("application/json")) return;

      const json = await response.json();
      const brutos = new Array();
      extrairListaDeObjeto(json, brutos);

      for (let i = 0; i < brutos.length; i++) {
        const bloco = formatarCarroJson(brutos.at(i), nomeCanal);
        if (bloco) {
          const chave = brutos.at(i).stockNumber || brutos.at(i).id || (nomeCanal + "_" + mapaCarros.size);
          mapaCarros.set(String(chave), bloco);
        }
      }
    } catch (e) {}
  };

  page.on("response", onResponse);

  try {
    await page.goto(urlCanal, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(5000);

    for (let pag = 1; pag <= 45; pag++) {
      const antes = mapaCarros.size;

      await page.evaluate(async () => {
        for (let y = 0; y <= 5000; y += 1000) {
          window.scrollTo(0, y);
          await new Promise(r => setTimeout(r, 200));
        }
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(1800);

      console.log("[" + nomeCanal + "] Pagina " + pag + " -> Total acumulado: " + mapaCarros.size);

      const btnProx = page.locator('button[aria-label*="Next"], button[aria-label*="Seguinte"], a[rel="next"], [data-qa-id="pagination-next"]').first();
      if (await btnProx.isVisible({ timeout: 1500 }) && await btnProx.isEnabled()) {
        await btnProx.click();
        await page.waitForTimeout(3000);
        if (mapaCarros.size === antes && pag > 3) break;
      } else {
        break;
      }
    }
  } finally {
    page.off("response", onResponse);
  }

  const listaFinal = Array.from(mapaCarros.values());
  if (listaFinal.length > 0) {
    await limparTabelaPrefixo(prefixoLote);
    for (let i = 0; i < listaFinal.length; i += 100) {
      const numLote = Math.floor(i / 100) + 1;
      await gravarSupabase(prefixoLote + numLote, listaFinal.slice(i, i + 100).join("\n\n"));
    }
    console.log("[" + nomeCanal + "] Gravados " + listaFinal.length + " carros no Supabase!");
  } else {
    console.log("[" + nomeCanal + "] Nenhum carro novo detetado nesta sessao (dados anteriores mantidos).");
  }
}

async function iniciarAuto1() {
  if (!EMAIL || !PASSWORD) {
    throw new Error("Faltam os segredos AUTO1_EMAIL ou AUTO1_PASSWORD!");
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    viewport: { width: 1366, height: 900 }
  });
  const page = await context.newPage();

  const hostAuto1 = ["www", "auto1", "com"].join(".");
  console.log("A iniciar sessao na AUTO1...");
  await page.goto("https:" + "//" + hostAuto1 + "/pt/signin", { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(3000);

  try {
    const cookieBtn = page.locator('button:has-text("Aceitar"), button:has-text("Accept"), #onetrust-accept-btn-handler').first();
    if (await cookieBtn.isVisible({ timeout: 2000 })) await cookieBtn.click();
  } catch (e) {}

  await page.fill('input[type="email"], input[name="email"]', EMAIL);
  await page.fill('input[type="password"], input[name="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForTimeout(7000);

  await recolherCanalAuto1(page, "https:" + "//" + hostAuto1 + "/pt/app/merchant/search", "lote_", "Leilões 24h");
  await recolherCanalAuto1(page, "https:" + "//" + hostAuto1 + "/pt/app/merchant/buy-now", "direta_lote_", "Compra Direta");

  await browser.close();
  console.log("Sincronizacao completa da AUTO1 terminada!");
}

iniciarAuto1();
