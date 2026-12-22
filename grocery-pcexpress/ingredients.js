// Ingredient lines → { qty, unit, name, note, key } and pantry matching.
//
//   "2 1/2 cups all-purpose flour, sifted" → 2.5 cup "all-purpose flour" (sifted)
//   "1 (14 oz) can diced tomatoes"         → 1 can "diced tomatoes" (14 oz)
//   "3 cloves garlic, minced"              → 3 clove "garlic" (minced)
//   "Salt and pepper to taste"             → "salt and pepper" (to taste)
//
// `name` is what you'd shop for; `key` is a looser form used to match the
// pantry ("all-purpose flour" → "flour", "large eggs" → "egg").

const UNICODE_FRACTIONS = { '½': 0.5, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 0.25, '¾': 0.75, '⅕': 0.2, '⅖': 0.4, '⅗': 0.6, '⅘': 0.8, '⅙': 1 / 6, '⅚': 5 / 6, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875 };

const UNITS = {
  cup: ['cup', 'cups', 'c'],
  tbsp: ['tbsp', 'tbsps', 'tbs', 'tbl', 'tablespoon', 'tablespoons', 'T'],
  tsp: ['tsp', 'tsps', 'teaspoon', 'teaspoons', 't'],
  oz: ['oz', 'ounce', 'ounces'],
  'fl oz': ['fl oz', 'fluid ounce', 'fluid ounces'],
  lb: ['lb', 'lbs', 'pound', 'pounds'],
  g: ['g', 'gram', 'grams', 'gr'],
  kg: ['kg', 'kilogram', 'kilograms', 'kgs'],
  ml: ['ml', 'millilitre', 'millilitres', 'milliliter', 'milliliters', 'mL'],
  l: ['l', 'litre', 'litres', 'liter', 'liters', 'L'],
  pinch: ['pinch', 'pinches'],
  dash: ['dash', 'dashes'],
  clove: ['clove', 'cloves'],
  can: ['can', 'cans', 'tin', 'tins'],
  package: ['package', 'packages', 'pkg', 'pkgs', 'packet', 'packets', 'pack', 'packs'],
  stick: ['stick', 'sticks'],
  slice: ['slice', 'slices'],
  bunch: ['bunch', 'bunches'],
  head: ['head', 'heads'],
  sprig: ['sprig', 'sprigs'],
  handful: ['handful', 'handfuls'],
  jar: ['jar', 'jars'],
  bag: ['bag', 'bags'],
  box: ['box', 'boxes'],
  bottle: ['bottle', 'bottles'],
  piece: ['piece', 'pieces'],
  container: ['container', 'containers', 'tub', 'tubs'],
  stalk: ['stalk', 'stalks', 'rib', 'ribs'],
  drop: ['drop', 'drops'],
  quart: ['quart', 'quarts', 'qt'],
  pint: ['pint', 'pints', 'pt'],
};
const UNIT_LOOKUP = new Map();
for (const [canon, words] of Object.entries(UNITS)) for (const w of words) UNIT_LOOKUP.set(w, canon);
// Case-sensitive short forms (T = tbsp, t = tsp) are checked first; the rest lowercased.
const CASE_SENSITIVE_UNITS = new Set(['T', 't', 'L']);

// Words that describe preparation, not what to buy.
const PREP_WORDS = ['chopped', 'finely', 'roughly', 'coarsely', 'thinly', 'thickly', 'diced', 'minced', 'sliced', 'grated', 'shredded', 'crushed', 'peeled', 'seeded', 'cubed', 'halved', 'quartered', 'trimmed', 'rinsed', 'drained', 'melted', 'softened', 'beaten', 'whisked', 'sifted', 'packed', 'lightly', 'firmly', 'divided', 'optional', 'room temperature', 'at room temperature', 'cold', 'warm', 'hot', 'freshly', 'cut into', 'torn', 'mashed', 'julienned', 'zested', 'juiced', 'cooked', 'uncooked', 'heaping', 'level', 'scant', 'plus more', 'to taste', 'for serving', 'for garnish', 'as needed', 'or more', 'about', 'approximately', 'roughly chopped', 'well'];
// Extra words dropped only for matching the pantry.
const MATCH_DROP = ['large', 'medium', 'small', 'extra-large', 'jumbo', 'fresh', 'dried', 'dry', 'ripe', 'whole', 'all-purpose', 'all purpose', 'extra-virgin', 'extra virgin', 'virgin', 'kosher', 'sea', 'fine', 'coarse', 'unsalted', 'salted', 'organic', 'boneless', 'skinless', 'bone-in', 'skin-on', 'lean', 'extra-lean', 'plain', 'pure', 'granulated', 'white', 'light', 'low-sodium', 'reduced-sodium', 'low-fat', 'nonfat', 'fat-free', 'good quality', 'store-bought', 'homemade', 'baby', 'raw', 'canned', 'jarred', 'block', 'shredded', 'table', 'iodized'];
// Always "at home".
const ALWAYS_HAVE = new Set(['water', 'ice', 'hot water', 'cold water', 'warm water', 'boiling water', 'ice water', 'ice cube']);

function parseNumberToken(tok) {
  if (!tok) return null;
  if (UNICODE_FRACTIONS[tok] != null) return UNICODE_FRACTIONS[tok];
  const mixedUni = tok.match(/^(\d+)([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])$/);
  if (mixedUni) return +mixedUni[1] + UNICODE_FRACTIONS[mixedUni[2]];
  const frac = tok.match(/^(\d+)\/(\d+)$/);
  if (frac && +frac[2]) return +frac[1] / +frac[2];
  if (/^\d+(\.\d+)?$/.test(tok)) return parseFloat(tok);
  if (/^\d+,\d+$/.test(tok)) return parseFloat(tok.replace(',', '.'));
  return null;
}

// Reads a leading quantity: "2", "1 1/2", "1½", "2-3", "2 to 3", "½".
function takeQuantity(s) {
  const toks = s.split(/\s+/);
  let i = 0, qty = null, qtyMax = null;
  const first = parseNumberToken(toks[0]);
  if (first == null) {
    // "1-2" glued together
    const range = toks[0] && toks[0].match(/^(\d+(?:[./]\d+)?)[-–](\d+(?:[./]\d+)?)$/);
    if (range) {
      const a = parseNumberToken(range[1]), b = parseNumberToken(range[2]);
      // "1-3/4" is one and three-quarters, not "1 to ¾"
      if (Number.isInteger(a) && b < 1) return { qty: a + b, qtyMax: null, rest: toks.slice(1).join(' ') };
      return { qty: a, qtyMax: b, rest: toks.slice(1).join(' ') };
    }
    const a = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, dozen: 12 }[toks[0]?.toLowerCase()];
    if (a && toks.length > 1) return { qty: a, qtyMax: null, rest: toks.slice(1).join(' ') };
    return { qty: null, qtyMax: null, rest: s };
  }
  qty = first; i = 1;
  const second = parseNumberToken(toks[1]);
  if (second != null && second < 1 && Number.isInteger(first)) { qty = first + second; i = 2; }
  if (/^(-|–|to)$/i.test(toks[i] || '')) {
    const m = parseNumberToken(toks[i + 1]);
    if (m != null) { qtyMax = m; i += 2; }
  }
  return { qty, qtyMax, rest: toks.slice(i).join(' ') };
}

function takeUnit(s) {
  const two = s.match(/^(fl\.?\s*oz|fluid ounces?)\.?\b\s*/i);
  if (two) return { unit: 'fl oz', rest: s.slice(two[0].length) };
  const m = s.match(/^([A-Za-z]+)\.?(\s+of\b)?\s*/);
  if (!m) return { unit: null, rest: s };
  const word = m[1];
  const canon = CASE_SENSITIVE_UNITS.has(word) ? UNIT_LOOKUP.get(word) : UNIT_LOOKUP.get(word.toLowerCase());
  // A single "c"/"t"/"g"/"l" only counts when something follows it.
  if (!canon || (word.length === 1 && !s.slice(m[0].length).trim())) return { unit: null, rest: s };
  return { unit: canon, rest: s.slice(m[0].length) };
}

function cleanSpaces(s) { return s.replace(/\s+/g, ' ').replace(/\s+([,.;)])/g, '$1').trim(); }

function stripWords(s, words) {
  let out = ' ' + s + ' ';
  for (const w of [...words].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`[\\s,]${w.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}(?=[\\s,])`, 'gi'), ' ');
  }
  return cleanSpaces(out.replace(/\s*,\s*/g, ', ')).replace(/^,|,$/g, '').trim();
}

function singular(word) {
  if (/(ss|us|is)$/.test(word)) return word;
  if (/ies$/.test(word)) return word.slice(0, -3) + 'y';
  if (/(tomato|potato|mango|avocado)es$/.test(word)) return word.slice(0, -2);
  if (/leaves$/.test(word)) return word.slice(0, -6) + 'leaf';
  if (/(ch|sh|x)es$/.test(word)) return word.slice(0, -2);
  if (/oes$/.test(word)) return word.slice(0, -1);
  if (/s$/.test(word) && word.length > 3) return word.slice(0, -1);
  return word;
}

// Loose matching key: lowercase, no brackets/notes/prep/size words, singular.
function ingredientKey(name) {
  let s = String(name || '').toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[*"“”]/g, ' ')
    .split(/,| - | – /)[0];
  s = stripWords(s, [...PREP_WORDS, ...MATCH_DROP]);
  s = s.replace(/[^a-z0-9&' -]/g, ' ').replace(/\b(of|the)\b/g, ' ');
  const words = cleanSpaces(s).split(' ').filter(w => w && !/^\d+$/.test(w));
  if (!words.length) return cleanSpaces(String(name || '').toLowerCase());
  words[words.length - 1] = singular(words[words.length - 1]);
  return words.join(' ');
}

function parseIngredient(line) {
  const text = cleanSpaces(String(line || '').replace(/ /g, ' '));
  if (!text) return null;
  // "For the sauce:" / "Sauce:" headers
  if (/:$/.test(text) && text.length < 60 && !/\d/.test(text.slice(0, 2))) {
    return { header: text.replace(/:$/, '').replace(/^for the\s+/i, '').replace(/^\w/, c => c.toUpperCase()) };
  }
  let rest = text.replace(/^[-•*▢□☐]\s*/, '');
  let { qty, qtyMax, rest: r1 } = takeQuantity(rest);
  rest = r1;
  if (qty != null && /^dozen\b/i.test(rest)) { qty *= 12; if (qtyMax) qtyMax *= 12; rest = rest.replace(/^dozen\s*/i, ''); }
  // "1 (14 oz) can tomatoes" → note "14 oz"
  let size = null;
  const paren = rest.match(/^\(([^)]*)\)\s*/);
  if (paren) { size = paren[1]; rest = rest.slice(paren[0].length); }
  let unit = null;
  if (qty != null || size) { const u = takeUnit(rest); unit = u.unit; rest = u.rest; }
  else {
    // "pinch of salt", "handful of spinach" with no number
    const u = takeUnit(rest);
    if (u.unit && ['pinch', 'dash', 'handful', 'bunch', 'sprig'].includes(u.unit)) { unit = u.unit; rest = u.rest; }
  }
  rest = rest.replace(/^of\s+/i, '');
  // Notes: after a comma, inside brackets, or prep phrases at the end
  const notes = [];
  if (size) notes.push(size);
  rest = rest.replace(/\(([^)]*)\)/g, (_, n) => { notes.push(n.trim()); return ' '; });
  const comma = rest.indexOf(',');
  if (comma > 0) { notes.push(rest.slice(comma + 1).trim()); rest = rest.slice(0, comma); }
  const tail = rest.match(/\s+(to taste|for serving|for garnish|as needed|optional|divided)$/i);
  if (tail) { notes.push(tail[1]); rest = rest.slice(0, tail.index); }
  // Packaged goods keep words like "diced" (a can of diced tomatoes is what you buy).
  const packaged = ['can', 'jar', 'package', 'bag', 'box', 'bottle', 'container'].includes(unit);
  let name = packaged ? cleanSpaces(rest.toLowerCase()) : (stripWords(rest, PREP_WORDS) || cleanSpaces(rest));
  name = name.replace(/^(a|an)\s+/i, '').replace(/[*†‡]+/g, '').trim();
  return {
    text,
    qty: qty ?? null,
    qtyMax: qtyMax ?? null,
    unit,
    name: name || text,
    note: notes.filter(Boolean).join(', ') || null,
    key: ingredientKey(name || text),
  };
}

// Pantry match on the loose key only ("all-purpose flour" = "flour", "large
// eggs" = "egg"). Looser word-overlap matching was tried and gave wrong
// "haves" (sugar ↔ brown sugar); a wrong "have" is worse than a tap to fix.
function keysMatch(a, b) {
  return !!a && !!b && a === b;
}

function alwaysHave(key) { return ALWAYS_HAVE.has(key); }

// "salt and pepper" → both must be in the pantry
function findPantryMatch(ing, pantry) {
  if (!ing || ing.header) return null;
  if (alwaysHave(ing.key)) return { always: true };
  const parts = ing.key.includes(' and ') ? ing.key.split(' and ').map(p => ingredientKey(p)) : [ing.key];
  const found = [];
  for (const part of parts) {
    const hit = pantry.find(p => keysMatch(p.key, part));
    if (!hit) return null;
    found.push(hit);
  }
  return { item: found[0], items: found };
}

const CATEGORY_RULES = [
  ['Baby', /\b(baby|diaper|huggies|pampers|wipes|formula|pouch)/],
  ['Pantry', /\b(broth|stock|peanut butter|soup|tomato paste|tomato sauce|pasta sauce|canned|bouillon|jam|jelly|spread|nutella)/],
  ['Baking', /\b(shortening|extract|pie crust|pie shell|pastry|chocolate chip)/],
  ['Spices & seasonings', /^ (ground )?(black |white )?pepper $/],
  ['Frozen', /\b(frozen|ice cream|waffle|pizza|fries|hash brown|popsicle)/],
  ['Spices & seasonings', /\b(dried (thyme|basil|oregano|rosemary|parsley|dill|sage|herb|chili|mint)|ground (black |white )?pepper|sage\b|salt\b|black pepper|pepper flake|peppercorn|paprika|cumin|oregano|cinnamon|nutmeg|chili powder|chilli powder|curry|turmeric|seasoning|spice|garlic powder|onion powder|bay lea|cayenne|vanilla|italian herb)/],
  ['Produce', /\b(apple|banana|berr|grape|orange|mandarin|lemon|lime|avocado|tomato|potato|yam|onion|garlic|ginger|carrot|celery|lettuce|spinach|kale|cucumber|pepper(?! flake)|zucchini|squash|broccoli|cauliflower|cabbage|mushroom|pea\b|peas|bean sprout|corn|herb|cilantro|parsley|basil|mint|dill|thyme|rosemary|scallion|green onion|leek|pear|peach|plum|melon|mango|pineapple|cherry|kiwi|fruit|vegetable|salad|radish|beet|asparagus|eggplant|jalape|shallot|sweet potato)/],
  ['Dairy & eggs', /\b(milk|cheese|butter|cream|yogurt|yoghurt|egg|sour cream|cheddar|mozzarella|parmesan|feta|ricotta|half and half|buttermilk|ghee)/],
  ['Meat & fish', /\b(chicken|beef|pork|bacon|sausage|ham|turkey|lamb|steak|ground|fish|salmon|tuna|shrimp|prawn|cod|tilapia|meat|pepperoni|salami|deli|hot dog|wiener|ribs)/],
  ['Bakery', /\b(bread|bagel|bun|roll|tortilla|wrap|pita|naan|croissant|muffin|english muffin|bake)/],
  ['Frozen', /\b(frozen|ice cream|waffle|pizza|fries|hash brown|popsicle)/],
  ['Spices & seasonings', /\b(salt|pepper flake|black pepper|paprika|cumin|oregano|cinnamon|nutmeg|chili powder|chilli powder|curry|turmeric|seasoning|spice|garlic powder|onion powder|bay lea|cayenne|vanilla|bouillon|stock cube)/],
  ['Baking', /\b(flour|sugar|baking soda|baking powder|yeast|cocoa|chocolate chip|cornstarch|corn starch|icing|syrup|honey|molasses|sprinkles)/],
  ['Pantry', /\b(rice|pasta|noodle|spaghetti|macaroni|oat|cereal|bean|lentil|chickpea|soup|broth|stock|sauce|salsa|ketchup|mustard|mayo|mayonnaise|vinegar|oil|peanut butter|jam|jelly|nut|almond|cracker|granola|tomato paste|canned|can of|flakes|dinner|kit)/],
  ['Drinks', /\b(juice|soda|pop|coffee|tea|water|coke|pepsi|7up|sprite|beer|wine|drink|lemonade|gatorade)/],
  ['Snacks', /\b(chip|cookie|candy|snack|popcorn|pretzel|bar\b|bars|dunkaroo|munchies|ritz|goldfish|fruit snack|crave)/],
  ['Baby', /\b(baby|diaper|huggies|pampers|wipes|formula|pouch)/],
  ['Household', /\b(soap|shampoo|conditioner|wash|detergent|paper towel|toilet|tissue|foil|wrap|bag|cleaner|brush|sponge|toothpaste|deodorant|lotion|battery|batteries|bleach)/],
];
function guessCategory(name) {
  const s = ' ' + String(name || '').toLowerCase() + ' ';
  for (const [cat, re] of CATEGORY_RULES) if (re.test(s)) return cat;
  return 'Other';
}

// What to put on the grocery list for a (scaled) ingredient: a plain name,
// with a count only for countable things ("2 onions"), never "2 cups flour".
function shoppingName(ing, scale = 1) {
  const name = ing.name.replace(/\b(to taste|optional)\b/gi, '').trim();
  if (ing.qty != null && !ing.unit && ing.key !== 'egg') {
    const n = Math.ceil(ing.qty * scale - 0.01);
    if (n > 1 && n <= 24) return `${n} ${name}`;
  }
  return name;
}

module.exports = { parseIngredient, ingredientKey, keysMatch, findPantryMatch, guessCategory, shoppingName, alwaysHave };
