// Fetch a small sample of Japanese / Korean sentences with Mandarin translations from Tatoeba (CC BY 2.0 FR).
// Output: bench/data/tatoeba-{ja,ko}.json — each item keeps id + author for attribution.
//   node bench/fetch-tatoeba.mjs [jaPages=30] [koPages=15]     (10 sentences per page, ~1 request/s)
// Only re-run to refresh the sample; the eval scripts read the committed JSON and never touch the network.
import fs from "node:fs";
import path from "node:path";

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), "data");
const API = "https://tatoeba.org/en/api_v0/search";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchLang(from, pages) {
  const seen = new Map();
  for (let p = 1; p <= pages; p++) {
    const q = new URLSearchParams({ from, to: "cmn", trans_filter: "limit", trans_to: "cmn", sort: "random", orphans: "no", unapproved: "no", word_count_min: "5" });
    const res = await fetch(`${API}?${q}`, { headers: { "user-agent": "fast_translate-eval/1.0" } });
    if (!res.ok) throw new Error(`Tatoeba ${res.status}`);
    for (const r of (await res.json()).results || []) {
      const zh = r.translations.flat().find((t) => t.lang === "cmn");
      if (!zh || r.license !== "CC BY 2.0 FR" || seen.has(r.id)) continue;
      seen.set(r.id, { id: r.id, text: r.text, author: r.user?.username || "", zh: zh.text, zhId: zh.id });
    }
    await sleep(1000);
  }
  return [...seen.values()];
}

fs.mkdirSync(OUT, { recursive: true });
const [jaPages = 30, koPages = 15] = process.argv.slice(2).map(Number);
for (const [lang, from, pages] of [["ja", "jpn", jaPages], ["ko", "kor", koPages]]) {
  const items = await fetchLang(from, pages);
  const doc = { source: "https://tatoeba.org", license: "CC BY 2.0 FR (https://creativecommons.org/licenses/by/2.0/fr/)",
    note: "Sentences and translations by Tatoeba contributors (author = username of the source sentence). Unmodified.", fetched: new Date().toISOString().slice(0, 10), items };
  fs.writeFileSync(path.join(OUT, `tatoeba-${lang}.json`), JSON.stringify(doc, null, 1) + "\n");
  console.log(lang, items.length, "sentences");
}
