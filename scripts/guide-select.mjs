// Picks the listings a price guide can stand behind. Shared by build-price-pages.mjs and its tests.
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
