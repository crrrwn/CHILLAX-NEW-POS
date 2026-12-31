import { authReady, db } from "./firebase-config.js";
import { dayKey, pesos } from "./business.js";
import { collection, getDocs, onSnapshot } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const SIZES = ["Small", "Medium", "Large", "XL"];
const clock = t => t ? new Date(`2000-01-01T${t}`).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
const timeText = o => [o.pickupTime, o.pickupTimeEnd].filter(Boolean).map(clock).join(" - ");
const money = n => "PHP " + Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function salesRange() {
  const range = document.querySelector(".range-tabs button.active")?.dataset.range, today = dayKey();
  if (!range) return [$("date-from").value, $("date-to").value || today];
  if (range === "today") return [today, today];
  if (range === "month") return [today.slice(0, 7) + "-01", today];
  if (range === "week") {
    const d = new Date(`${today}T12:00:00+08:00`);
    d.setUTCDate(d.getUTCDate() - d.getUTCDay());
    return [dayKey(d), today];
  }
  return ["", today];
}

/* Dishes to prepare: single orders plus the dishes chosen inside party boxes. */
const PASTA = /pasta|spaghetti|carbonara|baked ?mac|backed ?mac|pansit|canton|bihon|lasagna|palabok|sotanghon/i;

const piecesPer = l => Number(/(\d+)\s*pcs/i.exec(`${l.name} ${l.size || ""}`)?.[1]) || 1;

/* Also reads a size typed in an add-on name, e.g. "Palabok (Small)". */
function parts(l) {
  const found = /\b(small|medium|large|xl)\b/i.exec(l.size || l.name || "")?.[1];
  const size = found ? SIZES.find(s => s.toLowerCase() === found.toLowerCase()) : l.size;
  const name = l.size || !found ? l.name : l.name.replace(new RegExp(`\\(?\\b${found}\\b\\)?`, "i"), "").trim();
  return { name, size };
}

function prepare(orders) {
  const dishes = new Map(), boxes = new Map();
  const add = (name, field, qty, per = piecesPer({ name })) => {
    const label = String(name).replace(/\s*\(.*?\)/g, "").trim();
    const key = label.toLowerCase().replace(/[^a-z0-9]/g, "").replace("backedmac", "bakedmac");
    const row = dishes.get(key) || { name: label, single: 0, box: 0, pcs: 0 };
    row.pcs += qty * per;
    row[field] += qty;
    dishes.set(key, row);
  };
  for (const l of orders.flatMap(o => [...(o.items || []), ...(o.addons || [])])) {
    const qty = Number(l.qty) || 0;
    if (!/party box/i.test(`${l.category} ${l.name}`)) {
      add(parts(l).name, "single", qty, piecesPer(l));
      continue;
    }
    boxes.set(l.name, (boxes.get(l.name) || 0) + qty);
    const chosen = l.comboSelections?.length ? l.comboSelections
      : /Choices: ([^|]+)/.exec(l.note || "")?.[1].split(",") || [];
    chosen.forEach(dish => add(dish, "box", qty));
  }
  const rows = [...dishes.values()].map(d => ({ ...d, total: d.single + d.box }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return {
    rows,
    pasta: rows.filter(d => PASTA.test(d.name)).reduce((n, d) => n + d.total, 0),
    boxes: [...boxes],
    boxTotal: [...boxes.values()].reduce((n, q) => n + q, 0),
  };
}

async function report(p) {
  await authReady;
  const advance = p === "adv";
  const [from, to] = advance ? [$("adv-from").value, $("adv-to").value] : salesRange();
  const snap = await getDocs(collection(db, "orders"));
  const orders = snap.docs.map(d => d.data()).filter(o => Boolean(o.isAdvance) === advance && o.dayKey >= from && (!to || o.dayKey <= to))
    .sort((a, b) => a.dayKey.localeCompare(b.dayKey) || a.orderNumber - b.orderNumber);
  const items = new Map(), days = new Map(), sizes = [0, 0, 0, 0];
  for (const o of orders) {
    const day = days.get(o.dayKey) || { count: 0, total: 0 };
    day.count++;
    day.total += Number(o.total) || 0;
    days.set(o.dayKey, day);
    for (const l of [...(o.items || []), ...(o.addons || [])]) {
      const category = l.category || "Add-on", qty = Number(l.qty) || 0, { name, size } = parts(l);
      const id = `${category}|${name}`.toLowerCase();
      const row = items.get(id) || { name, category, qty: 0, pcs: 0, sizes: [0, 0, 0, 0], amount: 0 };
      row.qty += qty;
      row.pcs += qty * piecesPer(l);
      row.amount += qty * (Number(l.unitPrice) || 0);
      const i = SIZES.indexOf(size);
      if (i >= 0) { row.sizes[i] += qty; sizes[i] += qty; }
      items.set(id, row);
    }
  }
  return { advance, prep: prepare(orders), from, to: to || "onwards", label: from || "start", orders, sizes,
    total: orders.reduce((n, o) => n + (Number(o.total) || 0), 0),
    days: [...days],
    items: [...items.values()].sort((a, b) => a.category.localeCompare(b.category) || b.qty - a.qty) };
}

const lineText = o => [...(o.items || []), ...(o.addons || [])]
  .map(l => `${l.qty}x ${l.name}${l.size ? " (" + l.size + ")" : ""}`).join(", ");

async function show(p) {
  const r = await report(p);
  const list = !r.advance ? "" : `<h4>Orders</h4>` + (r.orders.map(o => `<div style="border-top:1px solid #ddd;padding:8px 0">
    <b>${esc(o.dayKey)} ${esc(timeText(o))} · #${o.orderNumber} ${esc(o.customerName)} · ${pesos(o.total)}</b><br>
    ${esc(o.contactNumber)} · ${esc(o.fulfillment)} ${esc(o.dropOff)} · ${esc(o.paymentMethod)}<br>${esc(lineText(o))}
    ${o.orderNote ? "<br>Note: " + esc(o.orderNote) : ""}</div>`).join("") || "No advance orders.");
  $(p + "-view").innerHTML = `<p><b>${r.orders.length} orders · ${pesos(r.total)}</b><br>${SIZES.map((s, i) => `${s}: <b>${r.sizes[i]}</b>`).join(" · ")}${r.advance ? ` · Party Box on the Go: <b>${r.prep.boxTotal}</b>
    ${r.prep.boxes.map(([n, q]) => `<br>${esc(n)}: <b>${q}</b>`).join("")}` : ""}</p>
    ${r.advance ? `<h4>Food to prepare</h4><div style="overflow:auto"><table style="width:100%;border-collapse:collapse;text-align:left">
    <tr><th>Food</th><th>Single order</th><th>From party box</th><th>Total</th><th>Pcs</th></tr>
    ${r.prep.rows.map(d => `<tr style="border-top:1px solid #ddd"><td>${esc(d.name)}</td><td>${d.single || ""}</td><td>${d.box || ""}</td><td><b>${d.total}</b></td><td>${d.pcs}</td></tr>`).join("")}</table></div><h4>Sales</h4>` : ""}
    <div style="overflow:auto;max-height:360px"><table style="width:100%;border-collapse:collapse;text-align:left">
    <tr>${["Food", "Category", "Qty", "Pcs", "S", "M", "L", "XL", "Amount"].map(h => `<th>${h}</th>`).join("")}</tr>
    ${r.items.map(x => `<tr style="border-top:1px solid #ddd"><td>${esc(x.name)}</td><td>${esc(x.category)}</td><td><b>${x.qty}</b></td><td>${x.pcs}</td>
    ${x.sizes.map(n => `<td>${n || ""}</td>`).join("")}<td>${pesos(x.amount)}</td></tr>`).join("")}</table></div>` + list;
}

const load = src => new Promise((ok, fail) => {
  if (document.querySelector(`script[src="${src}"]`)) return ok();
  const s = document.createElement("script");
  s.src = src;
  s.onload = ok;
  s.onerror = () => { s.remove(); fail(new Error("Check your internet connection.")); };
  document.head.append(s);
});

window.chillaxPdf = async () => {
  await load("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js");
  await load("https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js");
  return new window.jspdf.jsPDF();
};

async function pdf(p) {
  const r = await report(p);
  const file = await window.chillaxPdf();
  file.text(r.advance ? "Advance Orders" : "Sales Breakdown", 14, 14);
  file.setFontSize(10);
  file.text(`${r.label} to ${r.to} | ${r.orders.length} orders | Total sales ${money(r.total)}`, 14, 21);
  const table = (title, head, body) => {
    let y = (file.lastAutoTable?.finalY || 22) + 9;
    if (y > 270) { file.addPage(); y = 16; }
    file.text(title, 14, y);
    file.autoTable({ startY: y + 2, head: [head], body, theme: "grid",
      styles: { fontSize: 8, textColor: 0, lineColor: 0 }, headStyles: { fillColor: 255, textColor: 0, lineWidth: 0.1, lineColor: 0 } });
  };
  table("Daily sales", ["Date", "Orders", "Sales"], r.days.map(([d, x]) => [d, x.count, money(x.total)]));
  table("Sizes sold", SIZES, [r.sizes]);
  if (r.advance) {
    table("Party Box on the Go", ["Item", "Qty"],
      [...r.prep.boxes, ["Total party boxes", r.prep.boxTotal]]);
    table("Food to prepare", ["Food", "Single order", "From party box", "Total", "Pcs"],
      r.prep.rows.map(d => [d.name, d.single || "", d.box || "", d.total, d.pcs]));
  }
  table("Food breakdown (amount is before discounts and box charges)", ["Food", "Category", "Qty", "Pcs", "S", "M", "L", "XL", "Amount"],
    r.items.map(x => [x.name, x.category, x.qty, x.pcs, ...x.sizes.map(n => n || ""), money(x.amount)]));
  if (r.advance) table("Orders", ["Date / Time", "No.", "Customer", "Delivery", "Items / Note", "Total"],
    r.orders.map(o => [`${o.dayKey} ${timeText(o)}`, o.orderNumber, `${o.customerName}\n${o.contactNumber}`,
      `${o.fulfillment}\n${o.dropOff || ""}`, lineText(o) + (o.orderNote ? "\nNote: " + o.orderNote : ""), `${money(o.total)}\n${o.paymentMethod}`]));
  else table("Orders", ["Date", "No.", "Items", "Payment", "Total"],
    r.orders.map(o => [o.dayKey, o.orderNumber, lineText(o), o.paymentMethod, money(o.total)]));
  file.save(`chillax-${r.advance ? "advance" : "sales"}-${r.label}-to-${r.to}.pdf`);
}

const run = task => () => task().catch(e => alert(e.message));

function card(p, title, extra) {
  const box = document.createElement("div");
  box.style.cssText = "background:#fff;color:#33231a;border:1px solid #e2d3c2;border-radius:16px;padding:16px;margin:0 0 16px";
  box.innerHTML = `<h3 style="margin-top:0">${title}</h3>
    <label>From <input type="date" id="${p}-from"></label> <label>To <input type="date" id="${p}-to"></label>
    <p><button type="button" class="btn btn-outline" id="${p}-show">View</button>
    <button type="button" class="btn btn-primary" id="${p}-pdf">Download PDF</button> ${extra}</p><div id="${p}-view"></div>`;
  return box;
}

function wire(p) {
  $(p + "-from").value = dayKey().slice(0, 8) + "01";
  $(p + "-show").onclick = run(async () => {
    const view = $(p + "-view");
    if (view.innerHTML) view.innerHTML = "";
    else await show(p);
  });
  $(p + "-pdf").onclick = run(() => pdf(p));
}

const dashboard = $("section-dashboard");
if (dashboard) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn btn-primary";
  button.textContent = "Download PDF";
    button.onclick = run(() => pdf("sb"));
  document.querySelector(".range-tabs").after(button);
  document.head.insertAdjacentHTML("beforeend", `<style>
  .dashboard-filters{display:flex;flex-direction:row;flex-wrap:wrap;align-items:flex-end;justify-content:flex-end;gap:8px}
  #section-advance{min-width:0;max-width:100%;overflow-wrap:anywhere}
  #section-advance input{max-width:100%;font-size:16px;padding:8px;margin:4px 8px 4px 0}
  #section-advance table{min-width:560px}
  #section-advance td,#section-advance th{padding:6px;overflow-wrap:normal}
  @media(max-width:600px){#section-advance label{display:block}#section-advance input{width:100%}#section-advance .btn{width:100%;margin-bottom:6px}}
  </style>`);

  /* ADVANCE ORDERS SIDEBAR SECTION */
  const section = document.createElement("div");
  section.id = "section-advance";
  section.className = "hidden";
  section.innerHTML = `<div class="section-head"><div><p class="eyebrow">ADMIN · ORDERS</p><h2>Advance orders</h2></div>
    <button type="button" class="btn btn-primary" id="adv-new">New advance order</button></div>`;
  section.append(card("adv", "Advance order breakdown", ""));
  dashboard.parentElement.append(section);

  const nav = document.querySelector(".admin-nav");
  const tab = document.createElement("button");
  tab.type = "button";
  tab.dataset.tab = "advance";
  tab.innerHTML = `<svg class="sidebar-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
    <rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/></svg><span>Advance Orders</span>`;
  nav.querySelector('[data-tab="menu"]').before(tab);
  wire("adv");

  /* New, edited or deleted orders show in the breakdown right away. */
  authReady.then(() => onSnapshot(collection(db, "orders"), () => {
    if (!section.classList.contains("hidden")) run(() => show("adv"))();
  }));
  $("adv-new").onclick = () => $("ao-open")?.click();

  nav.addEventListener("click", e => {
    const button = e.target.closest("button[data-tab]");
    if (!button) return;
    if (button !== tab) {
      section.classList.add("hidden");
      tab.classList.remove("active");
      return;
    }
    [...section.parentElement.children].filter(el => el.id.startsWith("section-"))
      .forEach(el => el.classList.toggle("hidden", el !== section));
    nav.querySelectorAll("button").forEach(b => b.classList.toggle("active", b === tab));
    run(() => show("adv"))();
  });
}