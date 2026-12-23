// Builds FairTag's price guides ("PS5 Slim price in Canada") from live prices.
// Runs daily in GitHub Actions (see .github/workflows/price-pages.yml). Uses only FairTag's public search API.
//
// Rules this script keeps:
// - Every price shown comes from today's live search, with the time it was checked.
// - Only listings that are really this product are used (see guide-select.mjs: no accessories, other models, laptops
//   or pre-built PCs), and listings that FairTag flags as priced far below similar ones, listings for parts, and
//   listings with unknown shipping are left out.
// - If a search fails, the previous page stays as it was rather than being blanked or filled with guesses.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectOffers } from './guide-select.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const conf = JSON.parse(readFileSync(join(root, '_templates', 'price-guides.json'), 'utf8'));
const { siteUrl, guides } = conf;
const apiUrl = (process.env.FAIRTAG_API_URL || conf.apiUrl || 'https://api.fairtag.ca').replace(/\/$/, '');
const outLink = (o) => new URL(o.outUrl, `${apiUrl}/`).href;
const template = readFileSync(join(root, '_templates', 'price-page.html'), 'utf8').replace('<meta name="robots" content="noindex">\n', '');
const historyDir = join(root, '_data', 'price-history');
mkdirSync(historyDir, { recursive: true });

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (minor) => new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' }).format(minor / 100);
const when = (iso) => new Intl.DateTimeFormat('en-CA', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Vancouver' }).format(new Date(iso)) + ' PT';
const day = (iso) => new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'America/Vancouver' }).format(new Date(iso));
const today = new Date().toISOString().slice(0, 10);
const fileFor = (g) => `${g.slug}-price-canada.html`;
// "an RTX", "an 8GB", "an iPhone", "a PS5".
const article = (w) => (/^([aeiou]|rtx|rx |ram|8|11|18)/i.test(w) ? 'an' : 'a');
const appLink = (q) => `app/results?q=${encodeURIComponent(q)}`;

const isNew = (o) => o.condition === 'new';
const isUsed = (o) => !isNew(o) && o.condition !== 'for_parts' && o.condition !== 'unknown';
const total = (o) => o.total.total.amountMinor;

async function search(q) {
  const res = await fetch(`${apiUrl}/v1/search?q=${encodeURIComponent(q)}`, {
    headers: { 'User-Agent': 'FairTag price guides (+https://fairtag.ca)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Picks the listings that are really this product, then works out the figures for the page. */
function analyse(g, data) {
  const offers = selectOffers(g, data);
  if (!offers) return null;
  if (offers.length < 3) return { offers, thin: true };
  const minOf = (list) => (list.length ? total(list[0]) : null);
  const checked = offers.map((o) => o.lastCheckedAt).filter(Boolean).sort().at(-1) ?? new Date().toISOString();
  return {
    offers, thin: false, checked,
    newMin: minOf(offers.filter(isNew)), usedMin: minOf(offers.filter(isUsed)),
    sellers: new Set(offers.map((o) => `${o.source?.id}|${o.seller?.name ?? ''}`)).size,
  };
}

function loadHistory(slug) {
  const f = join(historyDir, `${slug}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : [];
}
function saveHistory(slug, a) {
  const h = loadHistory(slug).filter((r) => r.date !== today);
  h.push({ date: today, newMin: a.newMin, usedMin: a.usedMin, listings: a.offers.length });
  h.sort((x, y) => x.date.localeCompare(y.date));
  const kept = h.slice(-120);
  writeFileSync(join(historyDir, `${slug}.json`), JSON.stringify(kept, null, 1) + '\n');
  return kept;
}

function render({ file, title, description, body }) {
  return template.replaceAll('{{FILE}}', file).replaceAll('{{TITLE}}', esc(title))
    .replaceAll('{{DESCRIPTION}}', esc(description)).replace('{{BODY}}', () => body);
}

// Store search links, so readers can compare new prices at retail stores. Amazon.ca carries FairTag's Amazon
// Associates tag (joined 2026-12-14); the others are plain links. Search address formats are the ones FairTag's
// app uses (backend/src/connectors/retailers.ts).
const AMAZON_TAG = 'fairtag-20';
const AFFILIATE_STORES = new Set(['amazon']);
const rel = (id) => (AFFILIATE_STORES.has(id) ? 'sponsored nofollow noopener' : 'nofollow noopener');
const STORES = {
  bestbuy: ['Best Buy', (q) => `https://www.bestbuy.ca/en-ca/search?search=${q}`],
  walmart: ['Walmart', (q) => `https://www.walmart.ca/en/search?q=${q}`],
  amazon: ['Amazon.ca', (q) => `https://www.amazon.ca/s?k=${q}&tag=${AMAZON_TAG}`],
  newegg: ['Newegg', (q) => `https://www.newegg.ca/p/pl?d=${q}`],
  canadacomputers: ['Canada Computers', (q) => `https://www.canadacomputers.com/en/search?s=${q}`],
  memoryexpress: ['Memory Express', (q) => `https://www.memoryexpress.com/Search/Products?Search=${q}`],
  visions: ['Visions', (q) => `https://www.visions.ca/catalogsearch/result/?q=${q}`],
};
// Products people usually buy new, where store prices are often lower than eBay sellers' asking prices.
const STORE_FIRST = new Set(['Consoles and gaming', 'Graphics cards', 'Computer memory (RAM)']);
const storeFirst = (g) => g.storeFirst ?? STORE_FIRST.has(g.category);
function storeButtons(g) {
  const q = encodeURIComponent(g.storeQuery ?? g.query);
  return (g.stores ?? ['bestbuy', 'walmart', 'amazon']).filter((id) => STORES[id] && id !== 'amazon').map((id) => {
    const [name, url] = STORES[id];
    return `<a href="${esc(url(q))}" rel="${rel(id)}" target="_blank">${name} ↗</a>`;
  }).join('\n');
}
function storeFirstBox(g) {
  return `<div class="store-first">
<h2>Buying new? Check store prices first</h2>
<p>New ${esc(g.short)} units can cost less at stores than from eBay sellers. FairTag doesn't compare store prices yet, so these buttons open each store's own search:</p>
<p class="store-buttons">${storeButtons(g)}</p>
</div>`;
}

/**
 * A clearly labelled Amazon.ca button. It is a store link with a commission note, kept apart from the compared listings:
 * it never changes their order, and it shows no Amazon price because we don't have a live one.
 */
function amazonCard(g) {
  if (!(g.stores ?? ['amazon']).includes('amazon')) return '';
  const url = STORES.amazon[1](encodeURIComponent(g.storeQuery ?? g.query));
  return `<div class="amazon-card"><div><strong>Check the ${esc(g.short)} price on Amazon.ca</strong><span class="small">We don't have Amazon's live price here. FairTag may earn a commission.</span></div>
<a class="btn btn-amz" href="${esc(url)}" rel="${rel('amazon')}" target="_blank">See it on Amazon.ca ↗</a></div>`;
}

/** The maker's own Canadian price, checked by hand, with the date and source. */
function officialPrice(g) {
  if (!g.official) return '';
  return `<p class="official"><strong>Official price in Canada: ${esc(g.official.price)}</strong> before tax. <span class="small muted">${esc(g.official.note)} Checked ${esc(g.official.checked)}, <a href="${esc(g.official.url)}" rel="noopener" target="_blank">source</a>.</span></p>`;
}

function storeLinks(g) {
  const q = encodeURIComponent(g.storeQuery ?? g.query);
  return (g.stores ?? ['bestbuy', 'walmart', 'amazon']).filter((id) => STORES[id] && id !== 'amazon').map((id) => {
    const [name, url] = STORES[id];
    return `<a href="${esc(url(q))}" rel="${rel(id)}" target="_blank">Search ${name} ↗</a>`;
  }).join(' · ');
}

/** Up to eight other guides, same category first, for the links at the bottom of a page. */
function relatedGuides(g) {
  const rest = guides.filter((x) => x.slug !== g.slug);
  return [...rest.filter((x) => x.category === g.category), ...rest.filter((x) => x.category !== g.category)].slice(0, 8);
}

function guidePage(g, a, history, others) {
  const lowest = a.offers[0];
  const shipTax = lowest.price?.currency === 'CAD' ? total(lowest) - lowest.price.amountMinor : 0;
  const saving = a.newMin && a.usedMin && a.usedMin < a.newMin ? Math.round((1 - a.usedMin / a.newMin) * 100) : null;
  const rows = a.offers.slice(0, 8).map((o) => `<tr>
  <td class="t">${esc(o.title)}<div class="small muted"><span class="cond-inline">${esc(o.conditionLabel ?? o.condition)} · </span>${esc(o.source?.name ?? '')} · ${esc(o.seller?.name ?? 'Seller')}</div></td>
  <td class="cond">${esc(o.conditionLabel ?? o.condition)}</td>
  <td class="num">${money(total(o))}</td>
  <td><a href="${esc(outLink(o))}" rel="nofollow sponsored noopener" target="_blank">View ↗</a></td>
</tr>`).join('\n');
  const past = history.slice(-31);
  const historyHtml = past.length >= 2
    ? `<div class="table-scroll"><table class="offers"><thead><tr><th>Date</th><th>Lowest new</th><th>Lowest used or refurbished</th></tr></thead><tbody>
${past.slice().reverse().slice(0, 14).map((r) => `<tr><td>${esc(day(r.date + 'T19:00:00Z'))}</td><td class="num">${r.newMin ? money(r.newMin) : '—'}</td><td class="num">${r.usedMin ? money(r.usedMin) : '—'}</td></tr>`).join('\n')}
</tbody></table></div>`
    : `<p class="muted">We started tracking this price on ${esc(day(past[0].date + 'T19:00:00Z'))}. A day-by-day history will appear here as it builds.</p>`;

  const body = `<section class="band"><div class="guide">
<nav class="crumbs small" aria-label="Breadcrumb"><a href="prices.html">Price guides</a> › ${esc(g.short)}</nav>
<h1>${esc(g.name)} price in Canada today</h1>
<p class="muted">Lowest eBay Canada totals with shipping and tax, plus quick links to check stores. Updated daily · last checked ${esc(when(a.checked))}</p>
${officialPrice(g)}
<div class="pricebox">
  <div class="best"><span class="label">Lowest on eBay Canada today</span><strong>${money(total(lowest))}</strong><span class="small muted">${esc(lowest.conditionLabel ?? lowest.condition)} · ${esc(lowest.source?.name ?? '')}</span></div>
  <div><span class="label">New on eBay from</span><strong>${a.newMin ? money(a.newMin) : '—'}</strong>${a.newMin ? '' : '<span class="small muted">No new listings today</span>'}</div>
  <div><span class="label">Used or refurbished on eBay from</span><strong>${a.usedMin ? money(a.usedMin) : '—'}</strong>${a.usedMin ? '' : '<span class="small muted">No used listings today</span>'}</div>
</div>
${amazonCard(g)}
${storeFirst(g) ? storeFirstBox(g) : ''}
<p class="small muted">Totals include shipping and estimated BC sales tax. Based on ${a.offers.length} current listings from ${a.sellers} sellers on eBay Canada. Listings priced far below similar ones, listings for parts, and listings with unknown shipping are left out.</p>
${g.note ? `<p class="small muted">${esc(g.note)}</p>` : ''}
${storeFirst(g) ? '' : `<div class="store-note"><p><strong>This page covers eBay Canada only for now.</strong> Retail stores can sell new units for less than eBay sellers, so check them before you buy new:</p>
<p class="store-links">${storeLinks(g)}</p></div>`}
<h2>Cheapest ${esc(g.short)} listings right now</h2>
<div class="table-scroll"><table class="offers"><thead><tr><th>Listing</th><th class="cond">Condition</th><th>Total</th><th><span class="sr-only">Link</span></th></tr></thead><tbody>
${rows}
</tbody></table></div>
<p style="margin-top:14px"><a class="btn btn-brand" href="${appLink(g.query)}">Compare every ${esc(g.short)} price live</a></p>

<h2>${esc(g.short)} price history</h2>
${historyHtml}

<h2>Tips for buying ${article(g.short)} ${esc(g.short)} in Canada</h2>
<ul class="tips">
${saving !== null && saving > 0 ? `<li>Buying used or refurbished saves about ${saving}% right now: ${money(a.usedMin)} versus ${money(a.newMin)} for the cheapest new one on eBay.</li>` : ''}
${shipTax > 0 ? `<li>Compare the total, not the sticker price. Shipping and estimated tax add ${money(shipTax)} to today's cheapest listing.</li>` : ''}
<li>Check the seller's rating and return policy before you buy, especially for open-box and used units.</li>
<li>Be careful with prices far below the rest. They are often deposits, parts or scams, which is why FairTag leaves them out of the lowest price.</li>
</ul>

<h2>Other price guides</h2>
<ul class="guide-list">
${others.map((o) => `<li><a href="${fileFor(o)}"><strong>${esc(o.short)}</strong><span class="small muted">eBay Canada prices today</span></a></li>`).join('\n')}
</ul>
<p class="small muted" style="margin-top:28px">Prices come from eBay Canada sellers and change often, so always confirm the final price on the seller's page. FairTag is independent and not affiliated with the brands or sellers shown, and may earn a commission when you buy through links. As an Amazon Associate, FairTag earns from qualifying purchases. <a href="affiliate-disclosure.html">How FairTag makes money</a>.</p>
</div></section>`;

  const lowestText = `${money(total(lowest))} (${(lowest.conditionLabel ?? lowest.condition).toLowerCase()})`;
  return render({
    file: fileFor(g),
    title: `${g.short} price in Canada today: from ${money(total(lowest))} | FairTag`,
    description: `Lowest ${g.short} price on eBay Canada today: ${lowestText}, with shipping and estimated tax included. ${a.newMin ? `New from ${money(a.newMin)}. ` : ''}${a.usedMin ? `Used from ${money(a.usedMin)}. ` : ''}Compare ${a.offers.length} listings and check store prices, updated daily.`,
    body,
  });
}

function thinPage(g, others) {
  const body = `<section class="band"><div class="guide">
<nav class="crumbs small" aria-label="Breadcrumb"><a href="prices.html">Price guides</a> › ${esc(g.short)}</nav>
<h1>${esc(g.name)} price in Canada</h1>
<p class="muted">There aren't enough reliable listings to show a lowest price today. Check again tomorrow, or search live for the latest offers.</p>
<p style="margin-top:18px"><a class="btn btn-brand" href="${appLink(g.query)}">Search ${esc(g.short)} prices live</a></p>
${amazonCard(g)}
<div class="store-note"><p>You can also check new prices at retail stores:</p>
<p class="store-links">${storeLinks(g)}</p></div>
<h2>Other price guides</h2>
<ul class="guide-list">${others.map((o) => `<li><a href="${fileFor(o)}"><strong>${esc(o.short)}</strong><span class="small muted">eBay Canada prices today</span></a></li>`).join('\n')}</ul>
</div></section>`;
  return render({ file: fileFor(g), title: `${g.short} price in Canada | FairTag`, description: `Compare ${g.short} prices on eBay Canada with shipping and estimated tax included. Updated daily.`, body });
}

/** True when there are no good prices from the last 3 days, so the page would show old prices as current. */
function isStale(slug) {
  const f = join(historyDir, `${slug}.json`);
  if (!existsSync(f)) return true;
  const last = JSON.parse(readFileSync(f, 'utf8')).at(-1)?.date;
  return !last || Date.now() - Date.parse(last) > 3 * 86_400_000;
}

/** No fresh prices for this guide: keep a recent page, but replace an old one with the honest "not enough data" page. */
function retireIfStale(g, others) {
  if (!existsSync(join(root, fileFor(g))) || isStale(g.slug)) writeFileSync(join(root, fileFor(g)), thinPage(g, others));
}

const summary = [];
let ok = 0;
for (const g of guides) {
  const others = relatedGuides(g);
  try {
    const a = analyse(g, await search(g.query));
    if (!a || a.thin) {
      retireIfStale(g, others);
      summary.push({ g, lowest: null });
      console.log(`${g.slug}: not enough reliable listings today`);
    } else {
      const history = saveHistory(g.slug, a);
      writeFileSync(join(root, fileFor(g)), guidePage(g, a, history, others));
      summary.push({ g, lowest: total(a.offers[0]), count: a.offers.length });
      ok++;
      console.log(`${g.slug}: ${a.offers.length} listings, lowest ${money(total(a.offers[0]))}`);
    }
  } catch (e) {
    retireIfStale(g, others);
    console.log(`${g.slug}: search failed (${e.message})`);
    summary.push({ g, lowest: null, failed: true });
  }
  await new Promise((r) => setTimeout(r, 1500));
}
if (ok === 0) { console.error('No price guide could be updated today.'); process.exit(1); }

// Index page, with one section per category in the order the guides are listed.
function sections(items) {
  const cats = [...new Set(items.map(({ g }) => g.category ?? 'Popular products'))];
  return cats.map((c) => `<h2>${esc(c)}</h2>
<ul class="guide-list">
${items.filter(({ g }) => (g.category ?? 'Popular products') === c).map(({ g, lowest }) => `<li><a href="${fileFor(g)}"><strong>${esc(g.short)}</strong><span class="small muted">${lowest ? `From ${money(lowest)} on eBay today` : 'See today\'s prices'}</span></a></li>`).join('\n')}
</ul>`).join('\n');
}
const updated = when(new Date().toISOString());
writeFileSync(join(root, 'prices.html'), render({
  file: 'prices.html',
  title: 'Price guides: what popular products cost on eBay Canada today | FairTag',
  description: 'Daily eBay Canada price guides for popular consoles, phones, headphones, graphics cards and RAM, with shipping and estimated tax included.',
  body: `<section class="band"><div class="guide">
<h1>What popular products cost on eBay Canada today</h1>
<p class="muted">Lowest eBay Canada prices with shipping and estimated BC tax included, checked every morning. Updated ${esc(updated)}. We cover eBay only for now, and retail stores can be cheaper for new items.</p>
${sections(summary)}
<p class="small muted" style="margin-top:28px">Want something else? <a href="app/">Search any product on FairTag</a>.</p>
</div></section>`,
}));

// Sitemap: today's date for the pages that were refreshed.
const sitemapFile = join(root, 'sitemap.xml');
if (existsSync(sitemapFile) && siteUrl) {
  const base = siteUrl.replace(/\/$/, '');
  const fresh = new Set(['prices.html', ...summary.filter((s) => s.lowest).map((s) => fileFor(s.g))]);
  const xml = readFileSync(sitemapFile, 'utf8').replace(/<url><loc>([^<]+)<\/loc><lastmod>[^<]+<\/lastmod><\/url>/g, (m, loc) =>
    fresh.has(loc.replace(`${base}/`, '')) ? `<url><loc>${loc}</loc><lastmod>${today}</lastmod></url>` : m);
  writeFileSync(sitemapFile, xml);
}
console.log(`Updated ${ok} of ${guides.length} price guides.`);
