import { authReady, db } from "./firebase-config.js";
import { dayKey, pesos } from "./business.js";
import { collection, getDocs } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const SIZES = ["Small", "Medium", "Large", "XL"];
const money = n => "PHP " + Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function report() {
  await authReady;
  const from = $("sb-from").value, to = $("sb-to").value;
  const snap = await getDocs(collection(db, "orders"));
  const orders = snap.docs.map(d => d.data()).filter(o => o.dayKey >= from && o.dayKey <= to)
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
  return { from, to, orders, sizes,
    total: orders.reduce((n, o) => n + (Number(o.total) || 0), 0),
    days: [...days],
    items: [...items.values()].sort((a, b) => a.category.localeCompare(b.category) || b.qty - a.qty) };
}

async function show() {
  const r = await report();
  $("sb-view").innerHTML = `<p><b>${r.orders.length} orders · ${pesos(r.total)}</b><br>${SIZES.map((s, i) => `${s}: <b>${r.sizes[i]}</b>`).join(" · ")}</p>
    <div style="overflow:auto;max-height:360px"><table style="width:100%;border-collapse:collapse;text-align:left">
    <tr>${["Food", "Category", "Qty", "S", "M", "L", "XL", "Amount"].map(h => `<th>${h}</th>`).join("")}</tr>
    ${r.items.map(x => `<tr style="border-top:1px solid #ddd"><td>${esc(x.name)}</td><td>${esc(x.category)}</td><td><b>${x.qty}</b></td>
    ${x.sizes.map(n => `<td>${n || ""}</td>`).join("")}<td>${pesos(x.amount)}</td></tr>`).join("")}</table></div>`;
}

const load = src => new Promise((ok, fail) => {
  if (document.querySelector(`script[src="${src}"]`)) return ok();
  const s = document.createElement("script");
  s.src = src;
  s.onload = ok;
  s.onerror = () => { s.remove(); fail(new Error("Check your internet connection.")); };
  document.head.append(s);
});

async function pdf() {
  const r = await report();
  await load("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js");
  await load("https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js");
  const file = new window.jspdf.jsPDF();
  file.text("Chillax Cafe - Sales Breakdown", 14, 14);
  file.setFontSize(10);
  file.text(`${r.from} to ${r.to} | ${r.orders.length} orders | Total sales ${money(r.total)}`, 14, 21);
  const table = (title, head, body) => {
    let y = (file.lastAutoTable?.finalY || 22) + 9;
    if (y > 270) { file.addPage(); y = 16; }
    file.text(title, 14, y);
    file.autoTable({ startY: y + 2, head: [head], body, styles: { fontSize: 8 }, headStyles: { fillColor: [111, 67, 39] } });
  };
  table("Daily sales", ["Date", "Orders", "Sales"], r.days.map(([d, x]) => [d, x.count, money(x.total)]));
  table("Sizes sold", SIZES, [r.sizes]);
  table("Food breakdown (amount is before discounts and box charges)", ["Food", "Category", "Qty", "S", "M", "L", "XL", "Amount"],
    r.items.map(x => [x.name, x.category, x.qty, ...x.sizes.map(n => n || ""), money(x.amount)]));
  table("Orders", ["Date", "No.", "Items", "Payment", "Total"], r.orders.map(o => [o.dayKey, o.orderNumber,
    [...(o.items || []), ...(o.addons || [])].map(l => `${l.qty}x ${l.name}${l.size ? " (" + l.size + ")" : ""}`).join(", "),
    o.paymentMethod, money(o.total)]));
  file.save(`chillax-sales-${r.from}-to-${r.to}.pdf`);
}

const dashboard = $("section-dashboard");
if (dashboard) {
  const card = document.createElement("div");
  card.style.cssText = "background:#fff;color:#33231a;border:1px solid #e2d3c2;border-radius:16px;padding:16px;margin:0 0 16px";
  card.innerHTML = `<h3 style="margin-top:0">Sales breakdown and backup</h3>
    <label>From <input type="date" id="sb-from"></label> <label>To <input type="date" id="sb-to"></label>
    <p><button type="button" class="btn btn-outline" id="sb-show">View</button>
    <button type="button" class="btn btn-primary" id="sb-pdf">Download PDF</button>
    <button type="button" class="btn btn-outline" id="sb-data">Backup all data</button></p><div id="sb-view"></div>`;
  dashboard.prepend(card);
  $("sb-from").value = dayKey().slice(0, 8) + "01";
  $("sb-to").value = dayKey();
  const run = task => () => task().catch(e => alert(e.message));
  $("sb-show").onclick = run(show);
  $("sb-pdf").onclick = run(pdf);
  $("sb-data").onclick = () => {
    const data = Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith("chillax")));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
    a.download = `chillax-backup-${dayKey()}.json`;
    a.click();
  };
}
