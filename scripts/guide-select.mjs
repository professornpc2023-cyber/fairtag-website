// Picks the listings a price guide can stand behind. Shared by build-price-pages.mjs (daily), the live
// box on each guide (guide-live.js, in the visitor's browser) and the tests.
//
// Two modes:
// - "group" (default): uses the one product group FairTag built for the search whose title matches the guide,
//   for products eBay files cleanly (consoles, phones).
// - "listings": reads every listing in the search and keeps those whose own title matches, for products sold under
//   many brand names (graphics cards, RAM kits). Laptops, pre-built PCs, parts and defective items are left out.
//
// A match token is a string, or a list of alternatives where any one is enough (["5070 ti", "5070ti"]).

export const SUSPICIOUS = ['Price is far below', 'Price is less than half'];

/** Words that mark a listing as broken, incomplete or not the product itself. Applied to every "listings" guide. */
export const DEFECT_WORDS = [
  'broken', 'cracked', 'damage', 'not working', 'as is', 'as-is', 'faulty', 'for parts', 'parts only', 'read description',
  'blacklist', 'bad esn', 'icloud lock', 'activation lock', 'box only', 'empty box', 'dummy', 'display model', 'replacement',
  'repair', 'issue', ' read ', 'not charging', 'no power', 'locked to owner',
];

const has = (t, token) => (Array.isArray(token) ? token.some((x) => t.includes(x)) : t.includes(token));
// Phone storage sizes named in a title. A listing that names two ("128GB 256GB 512GB") covers several products at once.
const capacities = (t) => new Set((t.match(/\b(?:64|128|256|512) ?gb\b|\b1 ?tb\b/g) ?? []).map((x) => x.replace(' ', '')));
export const titleMatches = (g, title) => {
  const t = ` ${String(title).toLowerCase()} `;
  return g.match.every((m) => has(t, m)) && !(g.exclude ?? []).some((x) => t.includes(x))
    && (g.mode !== 'listings' || !DEFECT_WORDS.some((x) => t.includes(x)))
    && (!g.singleCapacity || capacities(t).size <= 1);
};

const total = (o) => o.total.total.amountMinor;
const clean = (o) => o.total?.complete && o.total.currency === 'CAD' && o.condition !== 'for_parts'
  && !(o.deal?.warnings ?? []).some((w) => SUSPICIOUS.some((s) => w.startsWith(s)));

/** Returns the listings to show, cheapest first, or null when nothing in the search is this product. */
export function selectOffers(g, data) {
  let offers;
  if (g.mode === 'listings') {
    offers = (data.offers ?? []).filter((o) => titleMatches(g, o.title)).filter(clean);
    if (!offers.length) return null;
    // Anything under 40% of the typical price is almost always a part, a box or a misleading listing.
    const sorted = offers.map(total).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    offers = offers.filter((o) => total(o) >= 0.4 * median);
  } else {
    const group = (data.groups ?? []).find((gr) => titleMatches(g, gr.title));
    if (!group) return null;
    const byId = new Map((data.offers ?? []).map((o) => [o.id, o]));
    offers = group.offerIds.map((id) => byId.get(id)).filter(Boolean).filter(clean);
  }
  return offers.sort((a, b) => total(a) - total(b));
}

// A store's search also returns things that go with the product, or that only contain it.
const EXTRAS = {
  Phones: ['case', 'étui', 'etui', 'coque', 'housse', 'cover', 'protector', 'protecteur', 'skin', 'holster', 'lens', 'mount', 'charger', 'cable'],
  'Graphics cards': ['laptop', 'notebook', 'portable', 'desktop', 'gaming pc', 'tower', 'workstation', 'windows 11', 'ryzen', 'core i', 'core ultra', 'core™', 'motherboard', 'monitor', 'mini pc', 'nuc', 'rog gr70'],
  'Computer memory (RAM)': ['laptop', 'desktop', 'copilot', 'expertbook', 'notebook', 'mini pc'],
  'Consoles and gaming': ['controller for', 'manette', 'stereo headset', 'wired headset', 'wireless headset', 'gaming headset', 'casque', 'case', 'étui', 'charging', 'charge kit', 'dock', 'skin', 'stand', 'grip', 'cable', 'adapter', 'memory card', 'microsd', 'gift card', 'camera', 'faceplate'],
};

/** Other stores' own listings of this product (never eBay's), cheapest first. */
export function storeOffers(g, data) {
  const extras = EXTRAS[g.category] ?? [];
  const word = (t, w) => new RegExp(`(^|[^a-zà-ÿ])${w}([^a-zà-ÿ]|$)`, 'i').test(t);
  const own = String(g.name).toLowerCase();
  const fits = (o) => titleMatches({ ...g, mode: 'listings', exclude: g.storeExclude ?? g.exclude }, o.title) && !extras.some((w) => !own.includes(w) && word(o.title.toLowerCase(), w));
  const all = (data.offers ?? []).filter(clean);
  const stores = all.filter((o) => o.source?.id !== 'ebay' && fits(o));
  if (!stores.length) return [];
  // Compared with every listing of the product, eBay's included: far below is an accessory, far above is a bundle or a whole PC.
  const totals = [...stores, ...(selectOffers(g, data) ?? []).filter((o) => o.source?.id === 'ebay')].map(total).sort((a, b) => a - b);
  const median = totals[Math.floor(totals.length / 2)];
  return stores.filter((o) => total(o) >= 0.4 * median && total(o) <= 2.5 * median).sort((a, b) => total(a) - total(b));
}

/** "Nintendo | Switch 2 System | 045496885816" → "Switch 2 System": store codes and repeated brands help nobody. */
export function plainTitle(title) {
  const parts = String(title).replace(/^[/\s]+/, '').split(/\s*\|\s*/).map((x) => x.replace(/\s*\((?:\d{4,})\)/g, '').trim()).filter(Boolean);
  const longest = parts.slice(0, 2).reduce((a, b) => (b.length > a.length ? b : a), '');
  const brand = parts[0] ?? '', known = longest.toLowerCase().includes(brand.toLowerCase()) || brand.length > 14 || brand.length < 3;
  return parts.length < 2 ? parts[0] ?? '' : known ? longest : `${brand} ${longest}`;
}
