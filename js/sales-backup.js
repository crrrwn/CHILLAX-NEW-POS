import { authReady, db } from "./firebase-config.js";
import { dayKey, pesos } from "./business.js";
import { collection, getDocs } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const SIZES = ["Small", "Medium", "Large", "XL"];
const money = n => "PHP " + Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function report(p) {
  await authReady;
  const advance = p === "adv";
  const from = advance ? $("adv-from").value : "", to = advance ? $("adv-to").value : dayKey();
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
      const category = l.category || "Add-on", qty = Number(l.qty) || 0;
      const id = `${category}|${l.name}`.toLowerCase();
      const row = items.get(id) || { name: l.name, category, qty: 0, sizes: [0, 0, 0, 0], amount: 0 };
      row.qty += qty;
      row.amount += qty * (Number(l.unitPrice) || 0);
      const i = SIZES.indexOf(l.size);
      if (i >= 0) { row.sizes[i] += qty; sizes[i] += qty; }
      items.set(id, row);
    }
  }
  return { advance, from, to: to || "onwards", label: from || "start", orders, sizes,
    total: orders.reduce((n, o) => n + (Number(o.total) || 0), 0),
    days: [...days],
    items: [...items.values()].sort((a, b) => a.category.localeCompare(b.category) || b.qty - a.qty) };
}

const lineText = o => [...(o.items || []), ...(o.addons || [])]
  .map(l => `${l.qty}x ${l.name}${l.size ? " (" + l.size + ")" : ""}`).join(", ");

async function show(p) {
  const r = await report(p);
  const list = !r.advance ? "" : `<h4>Orders</h4>` + (r.orders.map(o => `<div style="border-top:1px solid #ddd;padding:8px 0">
    <b>${esc(o.dayKey)} ${esc(o.pickupTime)} · #${o.orderNumber} ${esc(o.customerName)} · ${pesos(o.total)}</b><br>
    ${esc(o.contactNumber)} · ${esc(o.fulfillment)} ${esc(o.dropOff)} · ${esc(o.paymentMethod)}<br>${esc(lineText(o))}
    ${o.orderNote ? "<br>Note: " + esc(o.orderNote) : ""}</div>`).join("") || "No advance orders.");
  $(p + "-view").innerHTML = `<p><b>${r.orders.length} orders · ${pesos(r.total)}</b><br>${SIZES.map((s, i) => `${s}: <b>${r.sizes[i]}</b>`).join(" · ")}</p>
    <div style="overflow:auto;max-height:360px"><table style="width:100%;border-collapse:collapse;text-align:left">
    <tr>${["Food", "Category", "Qty", "S", "M", "L", "XL", "Amount"].map(h => `<th>${h}</th>`).join("")}</tr>
    ${r.items.map(x => `<tr style="border-top:1px solid #ddd"><td>${esc(x.name)}</td><td>${esc(x.category)}</td><td><b>${x.qty}</b></td>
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

async function pdf(p) {
  const r = await report(p);
  await load("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js");
  await load("https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js");
  const file = new window.jspdf.jsPDF();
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
  table("Food breakdown (amount is before discounts and box charges)", ["Food", "Category", "Qty", "S", "M", "L", "XL", "Amount"],
    r.items.map(x => [x.name, x.category, x.qty, ...x.sizes.map(n => n || ""), money(x.amount)]));
  if (r.advance) table("Orders", ["Date / Time", "No.", "Customer", "Delivery", "Items / Note", "Total"],
    r.orders.map(o => [`${o.dayKey} ${o.pickupTime || ""}`, o.orderNumber, `${o.customerName}\n${o.contactNumber}`,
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
  button.style.marginBottom = "12px";
  button.onclick = run(() => pdf("sb"));
  dashboard.prepend(button);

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