// Live prices at the top of a price guide. The page itself is built once a day; this asks FairTag's API while the visitor
// is on the page, so they see stores whose prices may not be saved (kept for 10 minutes at most) and today's stock.
// If anything goes wrong, the prices already on the page stay as they are.
import { plainTitle, selectOffers, storeOffers } from './guide-select.js';

const box = document.getElementById('live');
const api = String(window.FAIRTAG_API || '').replace(/\/$/, '');
const money = (minor) => new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' }).format(minor / 100);
const total = (o) => o.total.total.amountMinor;
const isNew = (o) => o.condition === 'new';
/** The store's price is live, but whether it has the item could not be confirmed. */
const unsure = (o) => o.availability === 'unknown';
const isUsed = (o) => !isNew(o) && o.condition !== 'for_parts' && o.condition !== 'unknown';

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
const saved = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private window */ } } };

/** "$679.99 + free shipping + tax": the store's own price and what comes on top. Free is always said, so it never looks forgotten. */
function storePrice(o) {
  const cost = o.total.shipping?.amountMinor, tax = o.total.tax?.amountMinor ?? 0;
  const ship = cost === undefined ? '' : cost ? `${money(cost)} shipping` : o.total.notes?.includes('Local pickup') ? 'local pickup' : 'free shipping';
  if (!ship && !tax) return '';
  return `(${[o.priceText, ship, tax ? 'tax' : ''].filter(Boolean).join(' + ')})`;
}

/** One listing. The whole row is the link, so it is easy to tap. */
function row(o, { heading, detail, medal, best }) {
  const a = el('a', `lrow${best ? ' best' : ''}${medal === undefined ? ' plain' : ''}`);
  a.href = new URL(o.outUrl, `${api}/`).href;
  a.target = '_blank';
  a.rel = 'nofollow sponsored noopener';
  a.dataset.store = o.source.id;
  if (medal !== undefined) { const m = el('span', medal <= 3 ? `medal m${medal}` : 'medal m4', String(medal)); m.setAttribute('aria-label', `Rank ${medal}`); a.append(m); }
  const price = el('span', 'price');
  price.append(el('strong', '', money(total(o))), el('span', 'small muted', storePrice(o)));
  const what = el('span', 'what small', detail);
  if (unsure(o)) what.prepend(el('strong', 'stock-note', `Stock not confirmed, check at ${o.source.name}`));
  a.append(el('strong', 'where', heading), what, price, el('span', 'go', 'View deal'));
  return a;
}

function render(g, data, province) {
  const stores = storeOffers(g, data);
  const ebay = (selectOffers(g, data) ?? []).filter((o) => o.source?.id === 'ebay');
  // Only stores with confirmed stock are ranked. The others follow, with a note and no medal.
  const fresh = stores.filter((o) => isNew(o) && !unsure(o)).slice(0, 5), maybe = stores.filter((o) => isNew(o) && unsure(o)).slice(0, 3);
  const used = stores.filter((o) => isUsed(o) && !unsure(o))[0] ?? stores.filter(isUsed)[0];
  const ebayNew = ebay.find(isNew), ebayUsed = ebay.find(isUsed);
  const lowest = Math.min(...[fresh[0], ebayNew].filter(Boolean).map(total));

  const storeBox = box.querySelector('[data-part=stores]');
  storeBox.replaceChildren();
  if (fresh.length || used || maybe.length) {
    storeBox.append(el('h2', '', 'Stores'));
    const steps = [...new Set(fresh.map(total))];
    for (const o of fresh) {
      const rank = steps.indexOf(total(o)) + 1;
      storeBox.append(row(o, { heading: o.source.name, detail: plainTitle(o.title), medal: rank, best: total(o) === lowest }));
    }
    if (used) storeBox.append(row(used, { heading: `${used.source.name}, used`, detail: `${plainTitle(used.title)} · ${used.conditionLabel ?? used.condition}` }));
    for (const o of maybe) storeBox.append(row(o, { heading: o.source.name, detail: plainTitle(o.title) }));
  }
  storeBox.hidden = !storeBox.childElementCount;

  const ebayBox = box.querySelector('[data-part=ebay]');
  if (ebayNew || ebayUsed) {
    ebayBox.replaceChildren(el('h2', '', 'eBay Canada'));
    if (ebayNew) ebayBox.append(row(ebayNew, { heading: 'New from', detail: ebayNew.title, best: total(ebayNew) === lowest }));
    if (ebayUsed) ebayBox.append(row(ebayUsed, { heading: 'Used or refurbished from', detail: `${ebayUsed.title} · ${ebayUsed.conditionLabel ?? ebayUsed.condition}` }));
  }
  // Whoever has the lowest new price comes first. Commission plays no part.
  const ebayFirst = fresh.length ? ebayNew && total(ebayNew) < total(fresh[0]) : ebayNew || (ebayUsed && maybe.length);
  if (ebayFirst) storeBox.before(ebayBox); else ebayBox.before(storeBox);

  const time = new Intl.DateTimeFormat('en-CA', { hour: 'numeric', minute: '2-digit' }).format(new Date());
  box.querySelector('[data-part=status]').textContent = fresh.length || maybe.length || used || ebayNew || ebayUsed
    ? `Checked just now (${time}). Totals include shipping and estimated ${province} sales tax.`
    : 'No reliable listings right now. The prices below are from our last daily check.';
}

let latest = 0;
async function load(g, code, name) {
  const mine = ++latest;
  box.setAttribute('aria-busy', 'true');
  const status = box.querySelector('[data-part=status]');
  const before = status.textContent;
  status.textContent = 'Checking live prices…';
  try {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 12000);
    const res = await fetch(`${api}/v1/search?q=${encodeURIComponent(g.query)}&region=${code}`, { signal: stop.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    if (mine !== latest) return; // a newer choice of province is on its way
    render(g, { ...data, offers: (data.offers ?? []).filter((o) => o.availability !== 'out_of_stock') }, name);
  } catch {
    if (mine !== latest) return;
    box.querySelector('[data-part=stores].waiting')?.setAttribute('hidden', '');
    status.textContent = before;
  } finally {
    if (mine === latest) { box.removeAttribute('aria-busy'); box.querySelector('[data-part=stores]').classList.remove('waiting'); }
  }
}

if (box && api) {
  const g = JSON.parse(box.dataset.guide);
  const pick = box.querySelector('select');
  const remembered = saved.get('ft-province');
  if (remembered && [...pick.options].some((o) => o.value === remembered)) pick.value = remembered;
  box.querySelector('.province').hidden = false;
  const go = () => load(g, pick.value, pick.selectedOptions[0].textContent);
  pick.addEventListener('change', () => { saved.set('ft-province', pick.value); go(); });
  const stores = box.querySelector('[data-part=stores]');
  if (!stores.childElementCount) { stores.classList.add('waiting'); stores.hidden = false; }
  go();
}

const form = document.getElementById('deals-email');
if (form && api) {
  form.hidden = false;
  const msg = form.querySelector('.msg');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true; msg.className = 'msg'; msg.textContent = 'Sending…';
    try {
      const res = await fetch(`${api}/v1/deals-email`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: form.email.value.trim(), consent: form.consent.checked }) });
      if (!res.ok) throw new Error(String(res.status));
      msg.className = 'msg ok'; msg.textContent = 'Almost done. Open the email we just sent you and confirm your address.';
      form.email.value = '';
    } catch (err) {
      msg.className = 'msg err';
      msg.textContent = err.message === '429' ? 'Too many tries. Please wait an hour and try again.' : "That didn't work. Please check the address and try again.";
    } finally { button.disabled = false; }
  });
}
