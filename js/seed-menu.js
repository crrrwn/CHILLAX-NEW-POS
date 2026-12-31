import { authReady, db } from "./firebase-config.js";
import { collection, doc, getDocs, writeBatch } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

export const SEED_CATEGORIES = [];
export const SEED_MENU = [];

/* Adds the missing menu items ONCE. Never changes or deletes existing menu, orders or sales. */
const FLAG = "chillax-menu-import-v1";
const list = (price, names) => names.split("|").map(n => [n, price]);
const MENU = [
  ["Rice Meals", "Crispy Chicken:199|Creamy Beef:189|Burger Steak:219|Pork Adobo:189|Fried Liempo:189|Buffalo Shrimp:199|Breaded Pork Chop:189|Beef Tapa:179|Fried Bangus:189|Buttered Squid:179"],
  ["Flavored Chicken", "Garlic Parmesan Chicken:169|Buffalo Chicken:169|Sweet Chili Chicken:169|Buffalo Garlic Mayo Chicken:169|Salted Egg Chicken:169|Classic Chicken:159"],
  ["Alacarte", "Salted Egg:219|Buffalo Garlic Mayo:229|Garlic Parmesan:219|Sweet Chili:219|Buffalo:219|Classic:209|Tempura:279|Buffalo Shrimp:279|Lumpia Shanghai:149|Buttered Squid:249"],
  ["All Day Breakfast", "Cornsilog:149|Shanghai Silog:129|Longsilog:149|Spamsilog:169|Hungarian Silog:159|Chick Silog:149|Combo 1 Breakfast:279|Combo 2 Breakfast:249"],
  ["Sharing", "Canton Special:279|Bihon Special:279|Pakbet:299|Creamy Beef Broccoli:319|Half Crispy Chicken:349|Chopsuey:319|6pcs Fried Chicken:419|Shrimp Sinigang:399|Pork Sinigang:349|Yang Chow Rice:279|Java Rice:189|Egg Fried Rice:199|Tocino Rice:229|Whole Chicken:549"],
  ["Burger", "Overload Burger:229|Bacon Burger:219|Chicken Fillet Burger:189|Onion Burger:209|Aloha Burger:229"],
  ["Pasta", "Shrimp Pasta:169|Seafood Pasta:169|Chicken Carbonara:169|Chicken Spaghetti:169|Tuna Pasta:159"],
  ["Fries & Nachos", "Bacon Fries:169|Beef Fries:169|Overload Nachos:169|Overload Fries:189"],
  ["Iced Coffee (16oz)", "Spanish Latte:129|Matcha Latte:129|Caramel Macchiato:129|Mocha:129|Salted Caramel:129|Iced Americano:109"],
  ["Hot Coffee (12oz)", "Spanish Latte:89|Matcha Latte:89|Caramel Macchiato:89|Mocha:89|Salted Caramel:89|Cafe Americano:89"],
  ["Shake", "Dark Chocolate Shake:129|Fresh Mango Shake:149|Coffee Shake:129|Fresh Avocado Shake:149|Cookies & Cream Shake:129|Cucumber Shake:129"],
  ["Frappé", "Cookies & Cream Frappe:149|Matcha Frappe:149|Strawberry Frappe:149"],
  ["Milktea", "Wintermelon:85/95|Cookies & Cream:85/95|Taro:85/95|Chocolate:85/95|Okinawa:85/95|Matcha:85/95|Caramel:85/95|Red Velvet:85/95"],
  ["Fruit Tea", "Green Apple:85/95|Lemon:85/95|Strawberry:85/95|Blueberry:85/95|Kiwi:85/95|Passion Fruit:85/95"],
  ["Family Meals", "Pinoy Favorite Combo 1:1199|Pinoy Favorite Combo 2:1299|Pinoy Favorite Combo 3:1799"],
  ["Samyang & Ramen", "Creamy Buldak Ramen:169|Cheesy Samyang Carbonara:145|Cheesy Samyang Carbonara w/ Egg:169|Cheesy Samyang Carbonara w/ Hungarian:189|Cheesy Samyang Carbonara w/ Spam:179|Cheesy Samyang Carbonara w/ Dumplings:175"],
  ["Samyang & Ramen Add Ons", "Egg:15|Spam:20|Hungarian:49|Nori Seaweed:25|Dumpling (3pcs):45|Extra Cheese:30"],
  ["Salad", "Vegetable Salad:189|Cheesy Potato Croquette:149"],
  ["Add Ons", "Garlic Mayo:29|Ketchup:20|Cheese Sauce:29|Mayonaise:25|Plain Rice:20|Java:25|Fried Rice:30|Mineral Water 250ml:20|Coke In Can:49|Pine Apple Juice In Can:49|Take Out Box:15|Egg:20|Ice Tea Pitcher:125|Lettuce:50"],
  ["Party Box on the Go", "Party Box Set A:2200|Party Box Set B:2600"],
  ["Party Trays", [
    "Shrimp Pasta:S799,M999,L1399,X1699", "Seafood Pasta:S799,M999,L1399,X1699", "Cheesy Spaghetti:S699,M999,L1399,X1699",
    "Palabok Special:L1350,X1699", "Creamy Carbonara:S699,M999,L1399,X1699", "Sotanghon Canton:L1350,X1699",
    "Pansit Bihon:L1250,X1699", "Baked Mac:S699,M999,L1399,X1699", "Cheesy Lasagna with Mix Veggies:L1399,X1799",
    "Fried Chicken:M999,L1399,X1699", "Cordon Bleu:M999,L1699,X2099", "Fish Fillet:M999,L1399,X1699",
    "Creamy Beef Broccoli:L1699,X1899", "Cheesy Potato Croquette:L1100,X1599", "Assorted Chicken:24 pcs=899,40 pcs=1399,60 pcs=1699",
    "Lumpiang Shanghai:M950,L1200,X1699", "Menudo:L1599,X1999", "Pork Caldereta:L1599,X1999", "Chopsuey:L1300,X1599",
    "Buttered Shrimp:L1399,X1699", "Mixed Seafoods:L2200,X2699", "Puto Cheese Special:100 pcs=1100", "Graham:1 Tub=150",
  ].join("|")],
];
const COMBOS = {
  "Party Box Set A": ["Pansit Canton", "Baked Mac", "Spaghetti", "Lumpia (30 pcs)", "Pansit Bihon", "Classic Chicken (15 pcs)"],
  "Party Box Set B": ["Carbonara", "Buffalo Wings", "Seafood Pasta", "Buttered Shrimp", "Cordon Bleu", "Fish Fillet"],
};
const SIZES = { S: "Small", M: "Medium", L: "Large", X: "XL" };

const clean = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const key = s => clean(s).replace(/[^a-z0-9]/g, "");
function categoryKey(value) {
  const c = clean(value);
  if (/samyang|ramen/.test(c)) return /add/.test(c) ? "samyangadd" : "samyang";
  if (/ice.*coffee/.test(c)) return "iced";
  if (/hot.*coffee/.test(c)) return "hot";
  const known = [["addon", /add[\s-]?on/], ["partybox", /party box/], ["partytray", /party tray/], ["ricemeal", /rice meal/],
    ["flavored", /flavou?red/], ["alacarte", /carte/], ["breakfast", /breakfast|silog/], ["frappe", /frap/], ["shake", /shake/],
    ["milktea", /milk ?tea/], ["fruittea", /fruit/], ["family", /family/], ["burger", /burger/], ["pasta", /pasta/],
    ["fries", /fries|nacho/], ["salad", /salad/], ["sharing", /sharing/]];
  return known.find(([, r]) => r.test(c))?.[0] || key(c);
}
const itemKey = (category, name) => categoryKey(category) + "|" + key(name).replace(/^iced/, "ice").replace(/(shake|frappe)$/, "");

async function importMenu() {
  if (localStorage.getItem(FLAG)) return;
  await authReady;
  const [cats, items] = await Promise.all([getDocs(collection(db, "categories")), getDocs(collection(db, "menu"))]);
  const names = new Map(cats.docs.map(d => [categoryKey(d.data().name), d.data().name]));
  const present = new Set(items.docs.map(d => itemKey(d.data().category, d.data().name)));
  let order = Math.max(0, ...cats.docs.map(d => Number(d.data().order) || 0));
  let sortOrder = Math.max(0, ...items.docs.map(d => Number(d.data().sortOrder) || 0));
  const batch = writeBatch(db);
  for (const [group, text] of MENU) {
    let category = names.get(categoryKey(group));
    if (!category) {
      category = group;
      names.set(categoryKey(group), group);
      batch.set(doc(collection(db, "categories")), { name: group, order: ++order });
    }
    for (const entry of text.split("|")) {
      const [name, priceText] = entry.split(":");
      if (present.has(itemKey(category, name))) continue;
      const item = { category, name, available: true, sortOrder: ++sortOrder, priceLarge: null, variants: [] };
      if (group === "Party Trays") {
        item.variants = priceText.split(",").map(p => p.includes("=")
          ? { label: p.split("=")[0], price: Number(p.split("=")[1]) }
          : { label: SIZES[p[0]], price: Number(p.slice(1)) });
        item.price = item.variants[0].price;
      } else {
        const [price, large] = priceText.split("/").map(Number);
        item.price = price;
        if (large) item.priceLarge = large;
      }
      if (COMBOS[name]) item.comboOptions = COMBOS[name];
      batch.set(doc(collection(db, "menu")), item);
    }
  }
  await batch.commit();
  localStorage.setItem(FLAG, new Date().toISOString());
}
/* Puts the full contents on the Family Meals combos, ONCE. Old orders are not changed. */
const FAMILY_FLAG = "chillax-family-meals-v2";
const FAMILY = [
  ["Pinoy Favorite Combo 1: Half Crispy Chicken + Chopsuey + Pork Sinigang + 4 cups Rice + 1 Pitcher Iced Tea", 1199],
  ["Pinoy Favorite Combo 2: 6pcs Fried Chicken + Pakbet + Shrimp Sinigang + 4 cups Rice + 1 Pitcher Iced Tea", 1299],
  ["Pinoy Favorite Combo 3: T-Bone Steak + Creamy Beef Broccoli + Salmon Sinigang + 4 cups Rice + 1 Pitcher Iced Tea", 1799],
];
async function updateFamilyMeals() {
  if (localStorage.getItem(FAMILY_FLAG)) return;
  const items = await getDocs(collection(db, "menu"));
  const batch = writeBatch(db);
  FAMILY.forEach(([name, price], i) => {
    const found = items.docs.filter(d => key(d.data().name).includes(`pinoyfavoritecombo${i + 1}`));
    if (found.length) found.forEach(d => batch.update(d.ref, { name, price }));
    else batch.set(doc(collection(db, "menu")), { category: "Family Meals", name, price, priceLarge: null, variants: [], available: true, sortOrder: 9000 + i });
  });
  await batch.commit();
  localStorage.setItem(FAMILY_FLAG, new Date().toISOString());
}
/* Adds BBQ and Puto ONCE. */
const EXTRA_FLAG = "chillax-bbq-puto-v1";
async function addExtras() {
  if (localStorage.getItem(EXTRA_FLAG)) return;
  const items = await getDocs(collection(db, "menu"));
  const present = new Set(items.docs.map(d => key(d.data().name)));
  const batch = writeBatch(db);
  [["BBQ", 45], ["BBQ Legs", 65], ["Puto (50 pcs)", 550]].forEach(([name, price], i) => {
    if (!present.has(key(name)))
      batch.set(doc(collection(db, "menu")), { category: "BBQ & Puto", name, price, priceLarge: null, variants: [], available: true, sortOrder: 9100 + i });
  });
  const cats = await getDocs(collection(db, "categories"));
  if (!cats.docs.some(d => key(d.data().name) === key("BBQ & Puto")))
    batch.set(doc(collection(db, "categories")), { name: "BBQ & Puto", order: 900 });
  await batch.commit();
  localStorage.setItem(EXTRA_FLAG, new Date().toISOString());
}
if (document.getElementById("section-dashboard"))
  importMenu().then(updateFamilyMeals).then(addExtras).catch(e => alert("Menu import failed: " + e.message));