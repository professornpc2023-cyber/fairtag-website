// Builds FairTag's price guides ("PS5 Slim price in Canada") from live prices.
// Runs daily in GitHub Actions (see .github/workflows/price-pages.yml). Uses only FairTag's public search API.
//
// Rules this script keeps:
// - Every price shown comes from today's live search, with the time it was checked.
// - Only listings that are really this product are used (see guide-select.mjs: no accessories, other models, laptops
//   or pre-built PCs), and listings that FairTag flags as priced far below similar ones, listings for parts, and
//   listings with unknown shipping are left out.
// - If a search fails, the previous page stays as it was rather than being blanked or filled with guesses.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plainTitle, selectOffers } from './guide-select.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const conf = JSON.parse(readFileSync(join(root, '_templates', 'price-guides.json'), 'utf8'));
const { siteUrl, guides, hubs = [] } = conf;
const base = (siteUrl || 'https://fairtag.ca').replace(/\/$/, '');
const apiUrl = (process.env.FAIRTAG_API_URL || conf.apiUrl || 'https://api.fairtag.ca').replace(/\/$/, '');
const outLink = (o) => new URL(o.outUrl, `${apiUrl}/`).href;
const template = readFileSync(join(root, '_templates', 'price-page.html'), 'utf8').replace('<meta name="robots" content="noindex">\n', '');
// eBay Canada prices only, never Amazon's: Amazon's Associates team allowed price history on that condition (2026-12-24).
const historyDir = join(root, '_data', 'price-history');
mkdirSync(historyDir, { recursive: true });

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (minor) => new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' }).format(minor / 100);
const short = (minor) => money(minor).replace(/\.00$/, ''); // whole dollars in page titles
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
  const data = await res.json();
  // Prices from these stores may not be kept for longer than 10 minutes, so they never go on a page built once a day.
  // Sold-out listings are not a price anyone can pay.
  return { ...data, offers: (data.offers ?? []).filter((o) => !o.liveOnly && o.availability !== 'out_of_stock') };
}

/** Picks the listings that are really this product, then works out the figures for the page. */
function analyse(g, data) {
  const all = selectOffers(g, data);
  if (!all) return null;
  // Every "eBay" figure on the page, and the price history, is eBay only. Other stores get their own labelled box
  // (eBay's licence asks for its listings to be shown apart, and the page must not call a store's price eBay's).
  const offers = all.filter((o) => o.source?.id === 'ebay');
  const stores = [...Map.groupBy(all.filter((o) => o.source?.id !== 'ebay' && isNew(o)), (o) => o.source?.name ?? 'Store')].map(([name, list]) => ({ name, offers: list }));
  if (offers.length < 3) return { offers, stores, thin: true };
  const minOf = (list) => (list.length ? total(list[0]) : null);
  const checked = offers.map((o) => o.lastCheckedAt).filter(Boolean).sort().at(-1) ?? new Date().toISOString();
  return {
    offers, stores, thin: false, checked,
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
const AMAZON_TAG = 'fairtagguides-20'; // tracking ID for the price guides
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
function storeButtons(g) {
  const q = encodeURIComponent(g.storeQuery ?? g.query);
  return (g.stores ?? ['bestbuy', 'walmart', 'amazon']).filter((id) => STORES[id] && id !== 'amazon').map((id) => {
    const [name, url] = STORES[id];
    return `<a href="${esc(url(q))}" rel="${rel(id)}" target="_blank">${name} ↗</a>`;
  }).join(' ');
}
/**
 * A clearly labelled Amazon.ca button. It is a store link with a commission note, kept apart from the compared listings:
 * it never changes their order, and it shows no Amazon price because we don't have a live one.
 */
function amazonCard(g) {
  if (!(g.stores ?? ['amazon']).includes('amazon')) return '';
  const url = STORES.amazon[1](encodeURIComponent(g.storeQuery ?? g.query));
  return `<div class="amazon-card"><div><strong>Check the ${esc(g.short)} price on Amazon.ca</strong><span class="small">Affiliate link. We don't have Amazon's live price here. As an Amazon Associate I earn from qualifying purchases.</span></div>
<a class="btn btn-amz" href="${esc(url)}" rel="${rel('amazon')}" target="_blank">See it on Amazon.ca ↗</a></div>`;
}

// Sales tax by province (GST/HST/PST/QST), from the Canada Revenue Agency's rate table, checked December 23, 2026.
const TAX = [
  ['Alberta, Yukon, NWT, Nunavut', 5], ['British Columbia', 12], ['Manitoba', 12], ['New Brunswick', 15], ['Newfoundland and Labrador', 15],
  ['Nova Scotia', 14], ['Ontario', 13], ['Prince Edward Island', 15], ['Quebec', 14.975], ['Saskatchewan', 11],
];
const withTax = (minor, province) => Math.round(minor * (1 + TAX.find(([p]) => p === province)[1] / 100));
const officialMin = (g) => (g.official ? Math.min(...g.official.options.map(([, m]) => m)) : null);
const todayInVancouver = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver' }).format(new Date());

/** The official Canadian price, checked by hand, with the date and source. */
function officialPrice(g) {
  if (!g.official) return '';
  const { options, note, checked } = g.official;
  const prices = options.length === 1 ? money(options[0][1]) : options.map(([n, m]) => `${money(m)} (${n})`).join(' or ');
  const detail = options.length === 1 && options[0][0] !== g.short ? ` <span class="small muted">(${esc(options[0][0])})</span>` : '';
  return `<p class="official"><strong>Official price in Canada: ${esc(prices)}</strong>${detail} before tax. <span class="small muted">${note ? `${esc(note)} ` : ''}Checked ${esc(checked)}.</span></p>`;
}

/** Where the official price comes from. It sits at the end of the page, so the first links people meet are the stores. */
function officialSource(g) {
  if (!g.official) return '';
  const { checked, url, source } = g.official;
  return `Official price source: <a href="${esc(url)}" rel="noopener" target="_blank">${esc(source)}</a>, checked ${esc(checked)}. `;
}

/** A time-limited offer from the maker, checked by hand. It disappears by itself after its last day. */
function dealBox(g) {
  if (!g.deal || g.deal.until < todayInVancouver) return '';
  return `<div class="deal"><strong>Current offer</strong><p>${esc(g.deal.text)} <a href="${esc(g.deal.url)}" rel="noopener" target="_blank">See ${esc(g.deal.source)} ↗</a></p></div>`;
}

/** What the official price comes to with tax in each province: people search for exactly this. */
function taxTable(g) {
  if (!g.official) return '';
  const { options } = g.official;
  const heads = options.length === 1 ? '<th>Price with tax</th>' : options.map(([n]) => `<th>${esc(n)}</th>`).join('');
  return `<h2>${esc(g.short)} price with tax, by province</h2>
${officialPrice(g)}
<div class="table-scroll"><table class="offers"><thead><tr><th>Province</th><th${options.length > 1 ? ' class="cond"' : ''}>Tax</th>${heads}</tr></thead><tbody>
${TAX.map(([p, r]) => `<tr><td>${p}</td><td${options.length > 1 ? ' class="cond"' : ''}>${r}%</td>${options.map(([, m]) => `<td class="num">${money(Math.round(m * (1 + r / 100)))}</td>`).join('')}</tr>`).join('\n')}
</tbody></table></div>
<p class="small muted">Worked out from the official price. Some provinces also add a small recycling fee on electronics.</p>`;
}

/** Structured data for search engines. Every figure in it is also shown on the page. */
const jsonLd = (data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
const breadcrumbs = (items) => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items.map(([name, file], n) => ({ '@type': 'ListItem', position: n + 1, name, item: `${base}/${file}` })) });
const hubFor = (g) => hubs.find((h) => h.category === g.category);
const hubFile = (h) => `${h.slug}.html`;
function crumbs(g) {
  const h = hubFor(g);
  return `<nav class="crumbs small" aria-label="Breadcrumb"><a href="prices.html">Price guides</a> › ${h ? `<a href="${hubFile(h)}">${esc(h.short)}</a> › ` : ''}${esc(g.short)}</nav>`;
}
const crumbData = (g) => { const h = hubFor(g); return breadcrumbs([['Price guides', 'prices.html'], ...(h ? [[h.short, hubFile(h)]] : []), [g.short, fileFor(g)]]); };

/** Title and description for guides with an official price, which is the first thing people want to know. */
function officialMeta(g) {
  const min = officialMin(g), from = g.official.options.length > 1 ? 'from ' : '';
  return {
    title: `Best ${g.short} price in Canada today (${from}${short(min)})`,
    description: `Compare ${g.short} prices at Canadian stores and eBay, with tax for your province. Official price ${from}${money(min)}: ${money(withTax(min, 'British Columbia'))} in BC, ${money(withTax(min, 'Ontario'))} in Ontario with tax.`,
  };
}

/** Up to eight other guides: the next ones in the same category, so every page gets links from its neighbours. */
function relatedGuides(g) {
  const same = guides.filter((x) => x.category === g.category), at = same.indexOf(g);
  const rest = guides.filter((x) => x.category !== g.category), from = guides.indexOf(g) % rest.length;
  return [...same.slice(at + 1), ...same.slice(0, at), ...rest.slice(from), ...rest.slice(0, from)].slice(0, 8);
}

/** Plain answers to the questions people type into Google, worked out from today's figures. */
function answers(g, a, history) {
  const out = [];
  const sum = (m) => money(m);
  if (g.official) {
    const list = g.official.options, one = list.length === 1;
    out.push([`How much is the ${g.short} in Canada?`, one
      ? `The official price is ${sum(list[0][1])} before tax. That comes to ${sum(withTax(list[0][1], 'British Columbia'))} in BC, ${sum(withTax(list[0][1], 'Ontario'))} in Ontario, ${sum(withTax(list[0][1], 'Quebec'))} in Quebec and ${sum(Math.round(list[0][1] * 1.05))} in Alberta.`
      : `The official price is ${list.map(([n, m]) => `${sum(m)} (${n})`).join(' or ')}, before tax. With tax, the cheapest version comes to ${sum(withTax(officialMin(g), 'British Columbia'))} in BC and ${sum(withTax(officialMin(g), 'Ontario'))} in Ontario.`]);
  } else {
    const parts = [a.newMin && `new from ${sum(a.newMin)}`, a.usedMin && `used or refurbished from ${sum(a.usedMin)}`].filter(Boolean);
    out.push([`How much is ${article(g.short)} ${g.short} in Canada?`, `On eBay Canada today it is ${parts.join(' and ')}, with shipping and estimated BC tax included. Stores can be cheaper for a new one.`]);
  }
  if (g.official && a.newMin) {
    const store = withTax(officialMin(g), 'British Columbia'), diff = a.newMin - store;
    out.push([`Where is the best place to buy the ${g.short} in Canada?`, diff > 0
      ? `For a new one, a store selling at the official price is cheaper today, if you can find it in stock. The lowest new listing on eBay Canada is ${sum(a.newMin)} with shipping and tax, about ${sum(diff)} more than the official price${g.official.options.length > 1 ? ' of the cheapest version' : ''} with BC tax${a.usedMin && a.usedMin < store ? `. A used one starts at ${sum(a.usedMin)}` : ''}.`
      : `Today the lowest new listing on eBay Canada is ${sum(a.newMin)} with shipping and tax, about ${sum(-diff)} less than the official price${g.official.options.length > 1 ? ' of the cheapest version' : ''} with BC tax. Check the seller's rating and the warranty before you buy.`]);
  }
  const lowest = (k) => history.filter((r) => r[k]).sort((x, y) => x[k] - y[k])[0];
  const lowNew = lowest('newMin'), lowUsed = lowest('usedMin');
  if (history.length >= 7 && (lowNew || lowUsed)) {
    const bit = (label, r, k, now) => r && `${label} ${sum(r[k])} (${now && now <= r[k] ? 'today' : day(r.date + 'T19:00:00Z')})`;
    out.push([`What is the lowest price we've seen for the ${g.short}?`, `Since we started checking on ${day(history[0].date + 'T19:00:00Z')}, the lowest eBay Canada totals were ${[bit('new at', lowNew, 'newMin', a.newMin), bit('used or refurbished at', lowUsed, 'usedMin', a.usedMin)].filter(Boolean).join(' and ')}.`]);
  }
  return `<h2>${esc(g.short)} price questions</h2>\n${out.map(([q, t]) => `<h3>${esc(q)}</h3>\n<p>${esc(t)}</p>`).join('\n')}`;
}

/** Other stores' own prices for the same product, each store in its own box. */
function storeBoxes(g, a) {
  return a.stores.map(({ name, offers }) => {
    const low = total(offers[0]), diff = a.newMin ? a.newMin - low : 0;
    return `<h2>${esc(g.short)} at ${esc(name)} Canada</h2>
<p class="muted">New from <strong>${money(low)}</strong> at ${esc(name)}'s own store, with shipping and estimated BC tax.${diff > 0 ? ` That is ${money(diff)} less than the lowest new listing on eBay today.` : ''}</p>
<div class="table-scroll"><table class="offers"><thead><tr><th>Sold by ${esc(name)}</th><th>Total</th><th><span class="sr-only">Link</span></th></tr></thead><tbody>
${offers.slice(0, 5).map((o) => `<tr>
  <td class="t">${esc(o.title)}<div class="small muted">Brand new</div></td>
  <td class="num">${money(total(o))}</td>
  <td><a href="${esc(outLink(o))}" rel="nofollow sponsored noopener" target="_blank">View ↗</a></td>
</tr>`).join('\n')}
</tbody></table></div>`;
  }).join('\n');
}

// Changes with the live script, so returning visitors never run an old saved copy with a new page.
const liveV = ['guide-live.js', 'scripts/guide-select.mjs'].reduce((h, f) => (existsSync(join(root, f)) ? h.update(readFileSync(join(root, f))) : h), createHash('sha256')).digest('hex').slice(0, 8);
const PROVINCES = [['BC', 'BC'], ['AB', 'Alberta'], ['MB', 'Manitoba'], ['NB', 'New Brunswick'], ['NL', 'Newfoundland'], ['NS', 'Nova Scotia'], ['NT', 'NWT'], ['NU', 'Nunavut'], ['ON', 'Ontario'], ['PE', 'PEI'], ['QC', 'Quebec'], ['SK', 'Saskatchewan'], ['YT', 'Yukon']];

/** One listing in the box at the top; guide-live.js builds the same row from live prices. */
function liveRow(o, heading, best = false) {
  const used = isNew(o) ? '' : ` · ${o.conditionLabel ?? o.condition}`;
  return `<a class="lrow plain${best ? ' best' : ''}" href="${esc(outLink(o))}" target="_blank" rel="nofollow sponsored noopener" data-store="${esc(o.source?.id ?? '')}"><strong class="where">${esc(heading)}</strong><span class="what small">${esc(plainTitle(o.title))}${esc(used)}</span><span class="price"><strong>${money(total(o))}</strong></span><span class="go">View deal</span></a>`;
}

/**
 * The first thing on every guide: where to buy it now, ranked by total. Built once a day from prices we may keep, then
 * refreshed in the visitor's browser with today's prices and stock from every store we compare.
 * eBay stands in its own box, as its licence asks. Amazon is a link without a price, because we don't have a live one.
 */
function liveBox(g, a) {
  const guide = { query: g.query, name: g.name, category: g.category, match: g.match, exclude: g.exclude, storeExclude: g.storeExclude, mode: g.mode, singleCapacity: g.singleCapacity };
  const ebay = a?.offers ?? [], eNew = ebay.find(isNew), eUsed = ebay.find(isUsed);
  const stores = (a?.stores ?? []).map((s) => s.offers[0]).sort((x, y) => total(x) - total(y)).slice(0, 3);
  // A store selling at the official price often beats eBay; while store prices load, eBay's is then not called the best.
  const official = g.official ? withTax(officialMin(g), 'British Columbia') : Infinity;
  const low = Math.min(official, ...[stores[0], eNew].filter(Boolean).map(total));
  const storePart = `<div data-part="stores"${stores.length ? '' : ' hidden'}>${stores.length ? `<h2>Stores</h2>${stores.map((o) => liveRow(o, o.source.name, total(o) === low)).join('')}` : ''}</div>`;
  const ebayPart = `<div data-part="ebay">${eNew || eUsed ? `<h2>eBay Canada</h2>${eNew ? liveRow(eNew, 'New from', total(eNew) === low) : ''}${eUsed ? liveRow(eUsed, 'Used or refurbished from') : ''}` : ''}</div>`;
  const ebayFirst = eNew && total(eNew) < Math.min(official, stores.length ? total(stores[0]) : Infinity);
  const others = storeButtons(g);
  return `<section class="live" id="live" aria-label="Best prices now" data-guide="${esc(JSON.stringify(guide))}">
<div class="live-head"><p class="small" data-part="status" role="status">${a?.checked ? `Checked ${esc(when(a.checked))}. Totals include shipping and estimated BC sales tax.` : 'Prices load here when a store has it.'}</p>
<label class="province small" hidden>Tax for <select>${PROVINCES.map(([c, n]) => `<option value="${c}">${n}</option>`).join('')}</select></label></div>
${ebayFirst ? ebayPart + storePart : storePart + ebayPart}
${amazonCard(g)}
${others ? `<p class="also small muted">We can't compare these stores' prices yet. Search them yourself: ${others}</p>` : ''}
</section>`;
}
const liveScript = `<script type="module" src="guide-live.js?v=${liveV}"></script>`;

/** Sign-up for the weekly price-drop email. Shown only when the live script runs, because it needs the API. */
const emailForm = (g) => `<form id="deals-email" class="deals-email" hidden>
<h2>Get real price drops by email</h2>
<p>At most one email a week, with drops we checked ourselves on products like the ${esc(g.short)}.</p>
<label>Email<input type="email" name="email" required autocomplete="email" maxlength="254"></label>
<label class="consent"><input type="checkbox" name="consent" required><span>Yes, FairTag may email me price drops once a week at most. I can unsubscribe at any time.</span></label>
<button class="btn btn-brand" type="submit">Sign me up</button>
<p class="msg" role="status"></p>
<p class="small muted">Sent by 1576597 B.C. LTD., operating as FairTag, #155 - 2851 Simpson Road, Richmond, BC V6X 2R2, hello@fairtag.ca. See our <a href="privacy.html">privacy policy</a>.</p>
</form>`;

/** One sentence that answers "how much is it, with tax?" before anything else. */
function answerLine(g, a) {
  if (g.official) {
    const min = officialMin(g), more = g.official.options.length > 1;
    return `<p class="answer">The official price ${more ? 'starts at' : 'is'} <strong>${money(min)}</strong> before tax. With tax that is ${money(withTax(min, 'British Columbia'))} in BC, ${money(withTax(min, 'Ontario'))} in Ontario, ${money(withTax(min, 'Quebec'))} in Quebec and ${money(Math.round(min * 1.05))} in Alberta.</p>`;
  }
  if (!a?.newMin && !a?.usedMin) return '';
  const parts = [a.newMin && `<strong>${money(a.newMin)}</strong> new`, a.usedMin && `<strong>${money(a.usedMin)}</strong> used or refurbished`].filter(Boolean);
  return `<p class="answer">On eBay Canada it starts at ${parts.join(' and ')}, with shipping and BC tax. Stores can be cheaper for a new one, so compare both.</p>`;
}

function guidePage(g, a, history, others) {
  const names = a.stores.map((s) => `${s.name} Canada`);
  const lowest = a.offers[0];
  const shipTax = lowest.price?.currency === 'CAD' ? total(lowest) - lowest.price.amountMinor : 0;
  const saving = a.newMin && a.usedMin && a.usedMin < a.newMin ? Math.round((1 - a.usedMin / a.newMin) * 100) : null;
  const rows = a.offers.slice(0, 6).map((o) => `<tr>
  <td class="t">${esc(o.title)}<div class="small muted"><span class="cond-inline">${esc(o.conditionLabel ?? o.condition)} · </span>${esc(o.source?.name ?? '')} · ${esc(o.seller?.name ?? 'Seller')}</div></td>
  <td class="cond">${esc(o.conditionLabel ?? o.condition)}</td>
  <td class="num">${money(total(o))}</td>
  <td><a href="${esc(outLink(o))}" rel="nofollow sponsored noopener" target="_blank">View ↗</a></td>
</tr>`).join('\n');
  const past = history.slice(-31);
  const historyHtml = past.length >= 2
    ? `<div class="table-scroll"><table class="offers"><thead><tr><th>Date</th><th>Lowest new</th><th>Lowest used or refurbished</th></tr></thead><tbody>
${past.slice().reverse().slice(0, 14).map((r) => `<tr><td style="white-space:nowrap">${esc(day(r.date + 'T19:00:00Z'))}</td><td class="num">${r.newMin ? money(r.newMin) : '—'}</td><td class="num">${r.usedMin ? money(r.usedMin) : '—'}</td></tr>`).join('\n')}
</tbody></table></div>`
    : `<p class="muted">We started recording eBay Canada prices for this product on ${esc(day(past[0].date + 'T19:00:00Z'))}. A day-by-day history will appear here as it builds.</p>`;

  const body = `<section class="band"><div class="guide">
${crumbs(g)}
<h1>Best ${esc(g.name)} price in Canada today</h1>
${answerLine(g, a)}
${liveBox(g, a)}
${dealBox(g)}
<p class="small muted">Today's eBay figures come from ${a.offers.length} listings by ${a.sellers} sellers, checked ${esc(when(a.checked))}. Listings priced far below similar ones, listings for parts, and listings with unknown shipping are left out.</p>
${g.note ? `<p class="small muted">${esc(g.note)}</p>` : ''}
<h2>Cheapest ${esc(g.short)} listings on eBay Canada</h2>
<div class="table-scroll"><table class="offers"><thead><tr><th>Listing</th><th class="cond">Condition</th><th>Total</th><th><span class="sr-only">Link</span></th></tr></thead><tbody>
${rows}
</tbody></table></div>
<p style="margin-top:14px"><a class="btn btn-brand" href="${appLink(g.query)}">Compare every listing live</a></p>
${storeBoxes(g, a)}

${emailForm(g)}

${answers(g, a, history)}

${taxTable(g)}

<h2>${esc(g.short)} price history on eBay Canada</h2>
<p class="small muted">eBay Canada listings only. Amazon prices are not included.</p>
${historyHtml}

<h2>Tips for buying ${article(g.short)} ${esc(g.short)} in Canada</h2>
<ul class="tips">
${(g.tips ?? []).map((t) => `<li>${esc(t)}</li>`).join('\n')}
${saving !== null && saving > 0 ? `<li>Buying used or refurbished saves about ${saving}% right now: ${money(a.usedMin)} versus ${money(a.newMin)} for the cheapest new one on eBay.</li>` : ''}
${shipTax > 0 ? `<li>Compare the total, not the sticker price. Shipping and estimated tax add ${money(shipTax)} to today's cheapest listing.</li>` : ''}
<li>Check the seller's rating and return policy before you buy, especially for open-box and used units.</li>
<li>Be careful with prices far below the rest. They are often deposits, parts or scams, which is why FairTag leaves them out of the lowest price.</li>
</ul>

<h2>Other price guides</h2>
<ul class="guide-list">
${others.map((o) => `<li><a href="${fileFor(o)}"><strong>${esc(o.short)}</strong><span class="small muted">eBay Canada prices today</span></a></li>`).join('\n')}
</ul>
<p class="small muted" style="margin-top:28px">${officialSource(g)}Prices come from eBay Canada sellers${esc(names.map((n) => ` and ${n}`).join(''))} and change often, so always confirm the final price on the seller's page. FairTag is independent and not affiliated with the brands or sellers shown, and may earn a commission when you buy through links. As an Amazon Associate I earn from qualifying purchases. <a href="affiliate-disclosure.html">How FairTag makes money</a>.</p>
</div></section>`;

  const lowestText = `${money(total(lowest))} (${(lowest.conditionLabel ?? lowest.condition).toLowerCase()})`;
  const data = jsonLd(crumbData(g)) + jsonLd({
    '@context': 'https://schema.org', '@type': 'Product', name: g.name, category: g.category, url: `${base}/${fileFor(g)}`,
    offers: { '@type': 'AggregateOffer', priceCurrency: 'CAD', lowPrice: (total(lowest) / 100).toFixed(2), highPrice: (total(a.offers.at(-1)) / 100).toFixed(2), offerCount: a.offers.length },
  });
  return render({
    file: fileFor(g),
    title: `Best ${g.short} price in Canada today (from ${short(total(lowest))})`,
    description: `Lowest ${g.short} price on eBay Canada today: ${lowestText}, with shipping and estimated tax included. ${a.newMin ? `New from ${money(a.newMin)}. ` : ''}${a.usedMin ? `Used from ${money(a.usedMin)}. ` : ''}Compare ${a.offers.length} listings and check store prices, updated daily.`,
    ...(g.official ? officialMeta(g) : {}),
    body: body + data + liveScript,
  });
}

function thinPage(g, others) {
  const body = `<section class="band"><div class="guide">
${crumbs(g)}
<h1>Best ${esc(g.name)} price in Canada today</h1>
${answerLine(g, null)}
${liveBox(g, null)}
${dealBox(g)}
<p style="margin-top:18px"><a class="btn btn-brand" href="${appLink(g.query)}">Search ${esc(g.short)} prices live</a></p>
${taxTable(g)}
${g.tips ? `<h2>Tips for buying ${article(g.short)} ${esc(g.short)} in Canada</h2>\n<ul class="tips">${g.tips.map((t) => `<li>${esc(t)}</li>`).join('\n')}</ul>` : ''}
<h2>Other price guides</h2>
<ul class="guide-list">${others.map((o) => `<li><a href="${fileFor(o)}"><strong>${esc(o.short)}</strong><span class="small muted">eBay Canada prices today</span></a></li>`).join('\n')}</ul>
${g.official ? `<p class="small muted" style="margin-top:28px">${officialSource(g)}</p>` : ''}
</div></section>`;
  return render({ file: fileFor(g), title: `Best ${g.short} price in Canada | FairTag`, description: `Compare ${g.short} prices on eBay Canada with shipping and estimated tax included. Updated daily.`, ...(g.official ? officialMeta(g) : {}), body: body + jsonLd(crumbData(g)) + liveScript });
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
  // Pages from before December 25, 2026 that listed a store's own price among eBay's are replaced too.
  const page = join(root, fileFor(g));
  if (!existsSync(page) || isStale(g.slug) || readFileSync(page, 'utf8').includes('</span>ASUS ·')) writeFileSync(join(root, fileFor(g)), thinPage(g, others));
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
      const history = saveHistory(g.slug, a).filter((r) => !g.historyFrom || r.date >= g.historyFrom);
      writeFileSync(join(root, fileFor(g)), guidePage(g, a, history, others));
      summary.push({ g, lowest: total(a.offers[0]), newMin: a.newMin, usedMin: a.usedMin, count: a.offers.length });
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
  const more = (c) => { const h = hubs.find((x) => x.category === c); return h ? `\n<p><a class="more" href="${hubFile(h)}">Compare all ${esc(h.short === 'RAM' ? 'RAM' : h.short.toLowerCase())} in one table →</a></p>` : ''; };
  return cats.map((c) => `<h2>${esc(c)}</h2>
<ul class="guide-list">
${items.filter(({ g }) => (g.category ?? 'Popular products') === c).map(({ g, lowest }) => `<li><a href="${fileFor(g)}"><strong>${esc(g.short)}</strong><span class="small muted">${lowest ? `From ${money(lowest)} on eBay today` : 'See today\'s prices'}</span></a></li>`).join('\n')}
</ul>${more(c)}`).join('\n');
}
const updated = when(new Date().toISOString());
writeFileSync(join(root, 'prices.html'), render({
  file: 'prices.html',
  title: 'Price guides Canada: what popular products cost today | FairTag',
  description: 'Daily eBay Canada price guides for popular consoles, phones, headphones, graphics cards and RAM, with shipping and estimated tax included.',
  body: `<section class="band"><div class="guide">
<h1>What popular products cost on eBay Canada today</h1>
<p class="muted">Lowest eBay Canada prices with shipping and estimated BC tax included, checked every morning. Updated ${esc(updated)}. The prices in this list are eBay's, and retail stores can be cheaper for new items.</p>
${sections(summary)}
<p class="small muted" style="margin-top:28px">Want something else? <a href="app/">Search any product on FairTag</a>.</p>
</div></section>`,
}));

// One comparison page per category ("graphics card prices in Canada"), with every guide in that category in one table.
for (const h of hubs) {
  const items = summary.filter(({ g }) => g.category === h.category);
  const officials = items.some(({ g }) => g.official);
  const cell = (m) => `<td class="num">${m ? money(m) : '—'}</td>`;
  const rows = items.map(({ g, newMin, usedMin }) => `<tr><td class="t"><a href="${fileFor(g)}">${esc(g.short)}</a></td>${officials ? `<td class="num">${g.official ? `${g.official.options.length > 1 ? 'From ' : ''}${money(officialMin(g))}` : '—'}</td>` : ''}${cell(newMin)}${cell(usedMin)}</tr>`).join('\n');
  writeFileSync(join(root, hubFile(h)), render({
    file: hubFile(h), title: h.title, description: h.description,
    body: `<section class="band"><div class="guide">
<nav class="crumbs small" aria-label="Breadcrumb"><a href="prices.html">Price guides</a> › ${esc(h.short)}</nav>
<h1>${esc(h.h1)}</h1>
<p>${esc(h.intro)}</p>
<p class="muted small">Updated ${esc(updated)}.</p>
<div class="table-scroll" style="margin-top:20px"><table class="offers"><thead><tr><th>Product</th>${officials ? '<th>Official price, before tax</th>' : ''}<th>New on eBay from</th><th>Used on eBay from</th></tr></thead><tbody>
${rows}
</tbody></table></div>
<p class="small muted">eBay Canada prices include shipping and estimated BC sales tax${officials ? '; official prices are before tax' : ''}. A dash means ${officials ? "we haven't checked an official price, or " : ''}there were not enough reliable listings today. Tap a product for its listings, eBay price history and buying tips.</p>
<p style="margin-top:18px"><a class="btn btn-brand" href="app/">Search any other product</a></p>
<h2>More price guides</h2>
<ul class="guide-list">
${hubs.filter((x) => x !== h).map((x) => `<li><a href="${hubFile(x)}"><strong>${esc(x.short)}</strong><span class="small muted">${esc(x.h1)}</span></a></li>`).join('\n')}
<li><a href="prices.html"><strong>All price guides</strong><span class="small muted">Headphones, watches and more</span></a></li>
</ul>
<p class="small muted" style="margin-top:28px">FairTag is independent and may earn a commission when you buy through links. It never changes the order of prices. <a href="affiliate-disclosure.html">How FairTag makes money</a>.</p>
</div></section>${jsonLd(breadcrumbs([['Price guides', 'prices.html'], [h.short, hubFile(h)]]))}`,
  }));
}

// Sitemap: today's date for the pages that were refreshed.
const sitemapFile = join(root, 'sitemap.xml');
if (existsSync(sitemapFile) && siteUrl) {
  const fresh = new Set(['prices.html', ...hubs.map(hubFile), ...summary.filter((s) => s.lowest).map((s) => fileFor(s.g))]);
  const xml = readFileSync(sitemapFile, 'utf8').replace(/<url><loc>([^<]+)<\/loc><lastmod>[^<]+<\/lastmod><\/url>/g, (m, loc) =>
    fresh.has(loc.replace(`${base}/`, '')) ? `<url><loc>${loc}</loc><lastmod>${today}</lastmod></url>` : m);
  writeFileSync(sitemapFile, xml);
}
console.log(`Updated ${ok} of ${guides.length} price guides.`);
