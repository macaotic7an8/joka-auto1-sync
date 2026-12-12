const { chromium } = require('playwright');

const SB_HOST = ["lwhsnaujqgjrknhyssyf", "supabase", "co"].join(".");
const SB_URL = "https:" + "//" + SB_HOST;
const SB_KEY = "sb_publishable_57BDd94eXdBrEEV2KLMD-g_f6LlbY67";

const EMAIL = process.env.AUTO1_EMAIL;
const PASSWORD = process.env.AUTO1_PASSWORD;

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

async function recolherLista(page, urlAlvo, prefixoLote, tipoCanal) {
  console.log("A abrir canal: " + tipoCanal);
  await page.goto(urlAlvo, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(4500);

  let carrosExtraidos = new Array();
  const vistos = new Set();

  for (let pag = 1; pag <= 35; pag++) {
    await page.evaluate(async () => {
      for (let y = 0; y <= 4500; y += 900) {
        window.scrollTo(0, y);
        await new Promise(r => setTimeout(r, 200));
      }
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(1500);

    const itensPagina = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('[data-qa-id="car-card"], .car-card, [class*="CarCard"], article'));
      const lista = new Array();

      for (const el of cards) {
        const txt = (el.innerText || "").trim();
        if (txt.length < 30 || !txt.includes("€")) continue;

        const linhas = txt.split('\n').map(l => l.trim()).filter(Boolean);
        const titulo = linhas.find(l => l.length > 5 && !l.includes("€") && !new RegExp("^[0-9]").test(l)) || "";
        if (!titulo) continue;

        const mRef = txt.match(new RegExp("\\b([A-Z]{2}[0-9]{5})\\b"));
        const ref = mRef ? mRef.at(1) : "";

        let preco = 0;
        for (const l of linhas) {
          if (l.includes("€")) {
            const val = Number(l.split(".").join("").split(",").at(0).replace(/[^0-9]/g, ""));
            if (val >= 400 && val <= 60000) {
              preco = val;
              break;
            }
          }
        }
        if (!preco) continue;

        const img = el.querySelector('img');
        const foto = img ? (img.currentSrc || img.src || img.getAttribute('data-src') || "") : "";

        lista.push({ titulo, ref, preco, foto, txt });
      }
      return lista;
    });

    let novos = 0;
    for (const item of itensPagina) {
      const chave = item.ref || (item.titulo + "_" + item.preco);
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      novos++;

      carrosExtraidos.push([
        "---CARRO---",
        "TITULO: " + item.titulo,
        item.ref ? ("REF: " + item.ref) : "",
        "CANAL: " + tipoCanal,
        item.foto ? ("FOTO_URL: " + item.foto) : "",
        "PRECO_EXATO: " + item.preco,
        item.txt
      ].filter(Boolean).join('\n'));
    }

    console.log("[" + tipoCanal + "] Pagina " + pag + ": +" + novos + " carros (Total: " + carrosExtraidos.length + ")");
    if (novos === 0) break;

    const btnProx = page.locator('button[aria-label*="Next"], a[rel="next"], [data-qa-id="pagination-next"]').first();
    if (await btnProx.isVisible({ timeout: 1500 }) && await btnProx.isEnabled()) {
      await btnProx.click();
      await page.waitForTimeout(3000);
    } else {
      break;
    }
  }

  if (carrosExtraidos.length > 0) {
    await limparTabelaPrefixo(prefixoLote);
    for (let i = 0; i < carrosExtraidos.length; i += 100) {
      const numLote = Math.floor(i / 100) + 1;
      await gravarSupabase(prefixoLote + numLote, carrosExtraidos.slice(i, i + 100).join("\n\n"));
    }
    console.log("[" + tipoCanal + "] Gravados " + carrosExtraidos.length + " carros no Supabase!");
  }
}

async function main() {
  if (!EMAIL || !PASSWORD) {
    throw new Error("Faltam os segredos AUTO1_EMAIL ou AUTO1_PASSWORD!");
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();

  const hostAuto1 = ["www", "auto1", "com"].join(".");
  await page.goto("https:" + "//" + hostAuto1 + "/pt/signin", { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(2500);

  try {
    const cookieBtn = page.locator('button:has-text("Aceitar"), button:has-text("Accept")').first();
    if (await cookieBtn.isVisible({ timeout: 2000 })) await cookieBtn.click();
  } catch (e) {}

  await page.fill('input[type="email"], input[name="email"]', EMAIL);
  await page.fill('input[type="password"], input[name="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForTimeout(6000);

  await recolherLista(page, "https:" + "//" + hostAuto1 + "/pt/merchant/search", "lote_", "Leilões 24h");
  await recolherLista(page, "https:" + "//" + hostAuto1 + "/pt/merchant/buy-now", "direta_lote_", "Compra Direta");

  await browser.close();
  console.log("Sincronizacao AUTO1 concluida com sucesso!");
}

main();
