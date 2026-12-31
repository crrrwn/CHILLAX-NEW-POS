import { db, authReady } from "./firebase-config.js";
import { dayKey, pesos, orderTotal, addonsTotal, boxesForCart, boxTotal, lineBoxPrice, manualBoxesForOrder, isMealItem, isDiscountableFood, itemDiscountTotal } from "./business.js";
import { collection, doc, onSnapshot, query, where, runTransaction, deleteDoc, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const isAddon = m => /add\s*-?ons?/i.test(m.category || "");
const admin = !!$("section-dashboard");
function comboDetails(name) {
  const n = /pinoy favorite combo ([123])(?!.*\+)/i.exec(name || "")?.[1];
  const dishes = {
    1: "Half Crispy Chicken + Chopsuey + Pork Sinigang",
    2: "6pcs Fried Chicken + Pakbet + Shrimp Sinigang",
    3: "T-Bone Steak + Creamy Beef Broccoli + Salmon Sinigang",
  };
  return n ? `<div>${dishes[n]} + 4 cups Rice + 1 Pitcher Iced Tea</div>` : "";
}

const clock = t => t ? new Date(`2000-01-01T${t}`).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
const timeText = o => [o.pickupTime, o.pickupTimeEnd].filter(Boolean).map(clock).join(" - ");

let menu = [], orders = [], lines = [], addons = [], editing = null, category = "All", shown = [];

const PARTY = {
  "party box set a": ["Pansit Canton", "Spaghetti", "Pansit Bihon", "Baked Mac", "Lumpia (30 pcs)", "Classic Chicken (15 pcs)"],
  "party box set b": ["Carbonara", "Seafood Pasta", "Cordon Bleu", "Buffalo Wings", "Buttered Shrimp", "Fish Fillet"],
};


const variantsOf = m => m.variants?.length ? m.variants
  : m.priceLarge ? [{ label: "Medium", price: m.price }, { label: "Large", price: m.priceLarge }]
  : [{ label: "Regular", price: m.price }];

/* CASHIER AND EDITOR ADD-ON BUTTONS */
function chips(box, pick) {
  const list = menu.filter(m => isAddon(m) && m.available !== false)
    .flatMap(m => variantsOf(m).map(v => ({ label: v.label === "Regular" ? m.name : `${m.name} (${v.label})`, price: Number(v.price) })));
  box.innerHTML = list.map((o, i) =>
    `<button type="button" class="btn btn-sm btn-outline" data-i="${i}" style="margin:2px">+ ${esc(o.label)} ${pesos(o.price)}</button>`).join("");
  box.onclick = e => {
    const b = e.target.closest("[data-i]");
    if (b) pick(list[b.dataset.i].label, list[b.dataset.i].price);
  };
}

function editorChips() {
  const add = $("edit-add-addon");
  if (!add || add.dataset.chips) return;
  add.dataset.chips = "1";
  const box = document.createElement("div");
  add.after(box);
  chips(box, (label, cost) => {
    const field = (row, f) => row.querySelector(`[data-field=${f}]`);
    const rows = () => [...document.querySelectorAll("[data-edit-addon]")];
    let row = rows().find(r => field(r, "name").value === label);
    if (row) field(row, "qty").value = Number(field(row, "qty").value) + 1;
    else {
      add.click();
      row = rows().pop();
      field(row, "name").value = label;
      field(row, "unitPrice").value = cost;
    }
    field(row, "qty").dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/* ADVANCE ORDER */
const count = id => Math.max(0, Math.floor(Number($(id).value) || 0));

function typedAddon() {
  const name = $("ao-an").value.trim(), qty = count("ao-aq"), unitPrice = Number($("ao-ap").value || 0);
  const size = $("ao-as").value;
  return name && qty && unitPrice >= 0 ? [{ name: size ? `${name} (${size})` : name, qty, unitPrice }] : [];
}

function build() {
  const items = lines.map(l => ({ ...l, boxUnitPrice: lineBoxPrice(l) }));
  const boxes = boxesForCart(items, { "15": count("ao-b15"), "25": count("ao-b25") });
  const data = { items, addons: [...addons, ...typedAddon()], boxes, packagingFee: boxTotal(boxes),
    discountMode: "perItem", discountRate: 0, discountAmount: itemDiscountTotal(items), legacyDiscountAmount: 0 };
  data.total = orderTotal(data);
  data.addOnTotal = addonsTotal(data);
  return data;
}

function totals() {
  const data = build();
  $("ao-total").innerHTML = `${data.packagingFee ? `<small>Box charge ${pesos(data.packagingFee)}</small>` : ""}${data.discountAmount ? `<small>Discount −${pesos(data.discountAmount)}</small>` : ""}<span>Total</span><span>${pesos(data.total)}</span>`;
}

const select = (field, value, choices) => `<select data-f="${field}">${choices.map(([v, t]) =>
  `<option value="${v}" ${String(value) === v ? "selected" : ""}>${t}</option>`).join("")}</select>`;

function draw() {
  $("ao-lines").innerHTML = (lines.map((l, i) => `<div class="ao-line" data-line="${i}">
    <div class="ao-row"><b>${esc(l.name)} ${esc(l.size || "")}</b><span>${pesos(l.qty * l.unitPrice)}</span></div>
    <div class="ao-row">${select("serveType", l.serveType, [["Dine In", "Dine In"], ["Take Out", "Take Out"]])}
    ${l.serveType === "Take Out" && isMealItem(l) ? select("boxChoice", l.boxChoice, [["auto", "Auto box"], ["15", "₱15 box"], ["25", "₱25 box"], ["0", "No box"]]) : ""}
    ${isDiscountableFood(l) ? select("discountRate", l.discountRate, [["0", "No discount"], ["10", "10% off"], ["20", "20% off"]]) : ""}</div>
    <input data-f="note" maxlength="450" placeholder="Notes (optional)" value="${esc(l.note)}">
    <div class="ao-row"><span><button type="button" data-act="dec">−</button> <b>${l.qty}</b> <button type="button" data-act="inc">+</button></span>
    ${l.qty > 1 ? `<button type="button" data-act="split">Split 1 serving</button>` : ""}<button type="button" data-act="remove">✕</button></div></div>`).join("")
    + addons.map((a, i) => `<div class="ao-line ao-row"><span>${a.qty}x ${esc(a.name)}</span><span>${pesos(a.qty * a.unitPrice)}</span><button type="button" data-addon="${i}">✕</button></div>`).join(""))
    || `<p>Select items from the menu.</p>`;
  totals();
}

function grid() {
  if (!$("ao-grid")) return;
  const term = $("ao-search").value.trim().toLowerCase();
  const names = ["All", ...new Set(menu.map(m => m.category))];
  if (!names.includes(category)) category = "All";
  $("ao-cats").innerHTML = names.map(n => `<button type="button" data-cat="${esc(n)}" class="${n === category ? "on" : ""}">${esc(n)}</button>`).join("");
  shown = menu.filter(m => term ? `${m.name} ${m.category}`.toLowerCase().includes(term) : category === "All" || m.category === category);
  $("ao-grid").innerHTML = shown.map((m, i) =>
    `<button type="button" data-i="${i}" ${m.available === false ? "disabled" : ""}><b>${esc(m.name)}</b><small>${esc(m.category)}</small><span>${variantsOf(m).map(v => pesos(v.price)).join(" / ")}</span></button>`).join("");
}

function addLine(m, v, note = "", comboSelections) {
  lines.push({ menuId: m.id, name: m.name, category: m.category, size: v.label === "Regular" ? null : v.label,
    unitPrice: Number(v.price), qty: 1, serveType: $("ao-serve").value, boxChoice: "auto",
    isAddon: isAddon(m), discountRate: 0, note, ...(comboSelections?.length ? { comboSelections } : {}) });
  draw();
}

function choose(m) {
  const variants = variantsOf(m), party = m.category === "Party Box on the Go";
  const choices = m.comboOptions?.length ? m.comboOptions : party ? PARTY[m.name.toLowerCase()] || [] : [];
  if (variants.length === 1 && !choices.length) return addLine(m, variants[0]);
  const pop = $("ao-pop");
  pop.hidden = false;
  pop.innerHTML = `<div><h3>${esc(m.name)}</h3>
    ${variants.map((v, i) => `<label><input type="radio" name="ao-v" value="${i}" ${i ? "" : "checked"}> ${esc(v.label)} ${pesos(v.price)}</label>`).join("")}
    ${choices.length ? `<hr>${choices.map((c, i) => `<label><input type="checkbox" value="${i}"> ${esc(c)}</label>`).join("")}<textarea id="ao-cn" maxlength="80" placeholder="Special instructions"></textarea>` : ""}
    <p><button type="button" id="ao-no">Cancel</button> <button type="button" id="ao-yes" class="on">Add to order</button></p></div>`;
  $("ao-no").onclick = () => pop.hidden = true;
  $("ao-yes").onclick = () => {
    const chosen = [...pop.querySelectorAll("[type=checkbox]:checked")].map(c => choices[c.value]);
    if (choices.length && !chosen.length) {
      pop.querySelector("h3").textContent = "Choose at least one dish";
      return;
    }
    const parts = chosen.length ? [`Choices: ${chosen.join(", ")}`] : [];
    if ($("ao-cn")?.value.trim()) parts.push($("ao-cn").value.trim());
    pop.hidden = true;
    addLine(m, variants[pop.querySelector("[name=ao-v]:checked").value], parts.join(" | "), chosen);
  };
}

function modal(message, yes) {
  const pop = $("ao-pop");
  pop.hidden = false;
  pop.innerHTML = `<div style="text-align:center"><h3>${yes ? "Please confirm" : "Notice"}</h3><p>${esc(message)}</p>
    ${yes ? `<button type="button" id="ao-mno">Cancel</button> ` : ""}<button type="button" id="ao-myes" class="on">${yes || "OK"}</button></div>`;
  return new Promise(done => {
    const close = value => { pop.hidden = true; done(value); };
    $("ao-myes").onclick = () => close(true);
    if (yes) $("ao-mno").onclick = () => close(false);
  });
}

const view = name => $("ao").dataset.view = name;

function reset() {
  editing = null;
  lines = [];
  addons = [];
  $("ao-form").reset();
  draw();
}

let page = 1;
function list() {
  if (!$("ao-list")) return;
  const sorted = [...orders].sort((a, b) => a.dayKey.localeCompare(b.dayKey) || a.orderNumber - b.orderNumber);
  const pages = Math.max(1, Math.ceil(sorted.length / 5));
  page = Math.min(Math.max(page, 1), pages);
  const rows = sorted.slice((page - 1) * 5, page * 5).map(o => `<tr>
    <td><b>${esc(o.dayKey)}</b><br>${esc(timeText(o))}</td>
    <td>#${o.orderNumber}</td>
    <td><b>${esc(o.customerName)}</b><br>${esc(o.contactNumber)}</td>
    <td>${esc(o.fulfillment)}<br>${esc(o.dropOff)}</td>
    <td>${[...(o.items || []), ...(o.addons || [])].map(l => `${l.qty}x ${esc(l.name)} ${esc(l.size || "")}${l.note ? `<small>${esc(l.note)}</small>` : ""}`).join("<br>")}
    ${o.orderNote ? `<small>Note: ${esc(o.orderNote)}</small>` : ""}</td>
    <td><b>${pesos(o.total)}</b><br>${esc(o.paymentMethod)}</td>
    <td><button type="button" data-print="${o.id}">Print</button> <button type="button" data-edit="${o.id}">Edit</button> <button type="button" data-del="${o.id}" class="del">Delete</button></td></tr>`).join("");
  $("ao-list").innerHTML = sorted.length ? `<div class="ao-scroll"><table>
    <thead><tr>${["Date / Time", "No.", "Customer", "Delivery", "Order", "Total", "Actions"].map(h => `<th>${h}</th>`).join("")}</tr></thead>
    <tbody>${rows}</tbody></table></div>
    <nav><button type="button" data-page="-1" ${page === 1 ? "disabled" : ""}>‹ Prev</button><span>Page ${page} of ${pages}</span><button type="button" data-page="1" ${page === pages ? "disabled" : ""}>Next ›</button></nav>`
    : `<p>No advance orders yet.</p>`;
}

function print(o) {
  const row = (a, b) => `<div style="display:flex;justify-content:space-between;gap:4px"><span>${a}</span><span>${b}</span></div>`;
  $("print-area").innerHTML = ["ADMIN COPY", "KITCHEN COPY"].map(copy => `<section class="receipt" style="break-after:page">
    <h2 style="text-align:center">${copy}</h2>
    <div>#${o.orderNumber}<br>Date: ${esc(o.dayKey)}<br>Time: ${esc(timeText(o))}<br>Name: ${esc(o.customerName)}<br>
    Contact: ${esc(o.contactNumber)}<br>${esc(o.fulfillment)}<br>${o.dropOff ? "Drop off: " + esc(o.dropOff) + "<br>" : ""}
    Payment: ${esc(o.paymentMethod)}</div><hr>
    ${o.items.map(l => row(`${l.qty}x ${esc(l.name)} ${esc(l.size || "")}`, pesos(l.qty * l.unitPrice))
      + comboDetails(l.name) + `<div>${esc(l.serveType)}${l.discountRate ? ` | ${l.discountRate}% off` : ""}${l.note ? "<br>" + esc(l.note) : ""}</div>`).join("")}
    ${(o.addons || []).map(a => row(`${a.qty}x ${esc(a.name)}`, pesos(a.qty * a.unitPrice))).join("")}
    ${o.packagingFee ? row("Box charge", pesos(o.packagingFee)) : ""}${o.discountAmount ? row("Discount", "−" + pesos(o.discountAmount)) : ""}<hr>${row("TOTAL", pesos(o.total))}
    <div>Note: ${esc(o.orderNote || "-")}</div></section>`).join("");
  window.print();
}

async function save(e) {
  e.preventDefault();
  const date = $("ao-date").value, type = $("ao-type").value, drop = $("ao-drop").value.trim();
  const built = build();
  if (date <= dayKey()) return modal("Choose a date after today.");
  if (!built.items.length && !built.addons.length) return modal("Add at least one item.");
  if (type === "Delivery" && !drop) return modal("Enter the drop off address.");
  const button = $("ao-save");
  button.disabled = true;
  try {
    await authReady;
    const old = editing;
    const ref = old ? doc(db, "orders", old.id) : doc(collection(db, "orders"));
    const data = { ...built, isAdvance: true, dayKey: date, createdAt: new Date(`${date}T12:00:00+08:00`),
      orderType: built.items.some(i => i.serveType === "Take Out") ? "Take Out" : $("ao-serve").value,
      paymentMethod: $("ao-pay").value, customerName: $("ao-name").value.trim(),
      contactNumber: $("ao-contact").value.trim(), fulfillment: type, dropOff: drop,
      pickupTime: $("ao-time").value, pickupTimeEnd: $("ao-time2").value, orderNote: $("ao-note").value.trim(), encodedAt: old?.encodedAt || serverTimestamp() };
    const number = await runTransaction(db, async tx => {
      let n = old?.orderNumber;
      if (!old || old.dayKey !== date) {
        const counter = doc(db, "counters", `orderNumber-${date}`);
        const snap = await tx.get(counter);
        n = Number(snap.exists() ? snap.data().value : 0) + 1;
        tx.set(counter, { value: n, dayKey: date });
      }
      tx.set(ref, { ...data, orderNumber: n });
      return n;
    });
    reset();
    print({ ...data, orderNumber: number });
  } catch (error) {
    modal("Not saved: " + error.message);
  } finally {
    button.disabled = false;
  }
}

function edit(o) {
  reset();
  editing = o;
  lines = o.items.map(l => ({ ...l, note: l.note || "" }));
  addons = (o.addons || []).map(a => ({ ...a }));
  const boxes = manualBoxesForOrder(o);
  const values = { date: o.dayKey, time: o.pickupTime, time2: o.pickupTimeEnd, name: o.customerName, contact: o.contactNumber,
    type: o.fulfillment, drop: o.dropOff, pay: o.paymentMethod, note: o.orderNote, serve: o.orderType,
    b15: boxes["15"] || 0, b25: boxes["25"] || 0 };
  Object.entries(values).forEach(([k, v]) => $("ao-" + k).value = v ?? "");
  view("new");
  draw();
}

const css = `
#ao-open{position:fixed;left:12px;bottom:12px;z-index:50;background:#6f4327;color:#fff;border:0;border-radius:99px;padding:13px 20px;font-weight:700;box-shadow:0 6px 18px #0004}
#ao{width:min(1100px,96vw);height:92vh;max-width:none;max-height:none;padding:0;border:0;border-radius:20px;background:#fbf6ef;color:#33231a;overflow:hidden}
#ao[open]{display:flex;flex-direction:column}
#ao::backdrop{background:#1e120999}
#ao *{box-sizing:border-box}
#ao header{display:flex;gap:8px;align-items:center;padding:12px 16px;background:#4a2c1a;color:#fff}
#ao header h3{margin:0 auto 0 0;color:#fff}
#ao button{font:inherit;cursor:pointer;border:1px solid #e2d3c2;border-radius:10px;background:#fff;color:#33231a;padding:7px 12px}
#ao button:disabled{opacity:.4}
#ao input,#ao select,#ao textarea{font:inherit;font-size:16px;width:100%;min-width:0;padding:9px;border:1px solid #e2d3c2;border-radius:10px;background:#fff;color:#33231a}
#ao [type=radio],#ao [type=checkbox]{width:auto}
#ao-body{flex:1;min-height:0;display:grid;grid-template-columns:1.3fr 1fr}
#ao-menu,#ao-form,#ao-list{overflow:auto;padding:14px;min-height:0}
#ao-form{display:grid;grid-template-columns:1fr 1fr;gap:8px;align-content:start;border-left:1px solid #e2d3c2;background:#fff}
#ao .wide{grid-column:1/-1}
#ao-cats{display:flex;gap:6px;overflow-x:auto;padding:10px 0}
#ao-cats button{white-space:nowrap;border-radius:99px}
#ao .on,#ao #ao-save{background:#6f4327;color:#fff;border-color:#6f4327}
#ao .del{color:#b3261e;border-color:#b3261e}
#ao-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px}
#ao-grid button{display:flex;flex-direction:column;text-align:left;gap:4px;min-height:96px;padding:12px}
#ao-grid span{margin-top:auto;color:#a4581f;font-weight:700}
#ao small{display:block;opacity:.65}
.ao-line{border:1px solid #e2d3c2;border-radius:12px;padding:8px;margin-bottom:8px}
.ao-row{display:flex;justify-content:space-between;align-items:center;gap:6px;margin:4px 0}
#ao-total{display:flex;flex-wrap:wrap;justify-content:space-between;font-size:22px;font-weight:800}
#ao-total small{width:100%;font-size:13px}
#ao-pop{position:absolute;inset:0;background:#1e120999;display:grid;place-items:center;z-index:2}
#ao-pop[hidden]{display:none}
#ao-pop>div{background:#fff;border-radius:16px;padding:18px;width:min(420px,92%);max-height:85%;overflow:auto}
#ao-pop label{display:block;padding:6px 0}
#ao-list{display:none;flex:1}
#ao .ao-scroll{overflow-x:auto;background:#fff;border:1px solid #e2d3c2;border-radius:12px}
#ao table{width:100%;min-width:720px;border-collapse:collapse;font-size:14px;text-align:left}
#ao th{background:#4a2c1a;color:#fff;padding:10px}
#ao td{padding:10px;border-top:1px solid #e2d3c2;vertical-align:top}
#ao td:last-child{white-space:nowrap}
#ao nav{display:flex;justify-content:center;align-items:center;gap:12px;padding:12px}
#ao[data-view=list] #ao-body{display:none}
#ao[data-view=list] #ao-list{display:block}
@media(max-width:760px){
#ao{width:100vw;height:100dvh;border-radius:0}
#ao header h3{font-size:15px}
#ao-body{display:block;overflow:auto}
#ao-menu,#ao-form{overflow:visible}
#ao-grid{max-height:45vh;overflow:auto}
}`;

function mount() {
  document.head.insertAdjacentHTML("beforeend", `<style>${css}</style>`);
  document.body.insertAdjacentHTML("beforeend", `
  <button type="button" id="ao-open">📅 Advance Order</button>
  <dialog id="ao">
    <header><h3>Advance Order</h3><button type="button" id="ao-new">New</button><button type="button" id="ao-show">Orders</button><button type="button" id="ao-close">✕</button></header>
    <div id="ao-body">
      <section id="ao-menu"><input id="ao-search" type="search" placeholder="Search menu"><div id="ao-cats"></div><div id="ao-grid"></div></section>
      <form id="ao-form">
        <input id="ao-name" class="wide" placeholder="Customer name" required>
        <input id="ao-contact" class="wide" type="tel" placeholder="Contact number" required>
        <label>Date<input id="ao-date" type="date" required></label>
        <span></span>
        <label>Time from<input id="ao-time" type="time"></label>
        <label>Time to<input id="ao-time2" type="time"></label>
        <select id="ao-type"><option>Pick up</option><option>Delivery</option></select>
        <input id="ao-drop" placeholder="Drop off address">
        <label>Order type<select id="ao-serve"><option>Dine In</option><option selected>Take Out</option></select></label>
        <label>Payment<select id="ao-pay"><option>Cash</option><option>GCash</option></select></label>
        <div id="ao-lines" class="wide"></div>
        <label>Extra ₱15 box<input id="ao-b15" type="number" min="0" value="0"></label>
        <label>Extra ₱25 box<input id="ao-b25" type="number" min="0" value="0"></label>
        <input id="ao-an" class="wide" maxlength="70" placeholder="Extra add-on name">
        <select id="ao-as" class="wide" aria-label="Add-on size"><option value="">No size</option><option>Small</option><option>Medium</option><option>Large</option><option>XL</option></select>
        <input id="ao-aq" type="number" min="1" value="1" aria-label="Add-on quantity">
        <input id="ao-ap" type="number" min="0" step="0.01" placeholder="Unit price">
        <button type="button" id="ao-addon" class="wide">+ Add add-on</button>
        <textarea id="ao-note" class="wide" placeholder="Order note"></textarea>
        <div id="ao-total" class="wide"></div>
        <button id="ao-save" class="wide">Save and Print</button>
      </form>
    </div>
    <div id="ao-list"></div>
    <div id="ao-pop" hidden></div>
  </dialog>`);
  $("ao-open").onclick = () => { $("ao").showModal(); grid(); draw(); list(); };
  $("ao-close").onclick = () => $("ao").close();
  $("ao-new").onclick = () => { reset(); view("new"); };
  $("ao-show").onclick = () => { page = 1; list(); view("list"); };
  $("ao-form").onsubmit = save;
  $("ao-search").oninput = grid;
  $("ao-cats").onclick = e => { if (e.target.dataset.cat) { category = e.target.dataset.cat; grid(); } };
  $("ao-grid").onclick = e => { const b = e.target.closest("[data-i]"); if (b) choose(shown[b.dataset.i]); };
  ["ao-b15", "ao-b25", "ao-an", "ao-as", "ao-aq", "ao-ap"].forEach(id => $(id).oninput = totals);
  $("ao-addon").onclick = () => {
    const [a] = typedAddon();
    if (!a) return modal("Enter add-on name, quantity and price.");
    addons.push(a);
    $("ao-an").value = $("ao-ap").value = $("ao-as").value = "";
    $("ao-aq").value = 1;
    draw();
  };
  $("ao-lines").oninput = e => {
    const f = e.target.dataset.f;
    if (!f) return;
    const line = lines[e.target.closest("[data-line]").dataset.line];
    line[f] = f === "discountRate" ? Number(e.target.value) : e.target.value;
    if (f !== "note") draw();
  };
  $("ao-lines").onclick = e => {
    const { act, addon } = e.target.dataset;
    if (addon !== undefined) addons.splice(addon, 1);
    else if (act) {
      const i = Number(e.target.closest("[data-line]").dataset.line), line = lines[i];
      if (act === "inc") line.qty++;
      if (act === "dec" && --line.qty < 1) lines.splice(i, 1);
      if (act === "remove") lines.splice(i, 1);
      if (act === "split") { line.qty--; lines.splice(i + 1, 0, { ...line, qty: 1 }); }
    } else return;
    draw();
  };
  $("ao-list").onclick = async e => {
    if (e.target.dataset.page) { page += Number(e.target.dataset.page); list(); return; }
    const d = e.target.dataset, o = orders.find(x => x.id === (d.print || d.edit || d.del));
    if (!o) return;
    if (d.print) print(o);
    else if (d.edit) edit(o);
    else if (await modal(`Delete order of ${o.customerName}?`, "Delete")) {
      try {
        await deleteDoc(doc(db, "orders", o.id));
        if (editing?.id === o.id) reset();
      } catch (error) { modal("Not deleted: " + error.message); }
    }
  };
}

if (admin) {
  mount();
  $("ao-open").hidden = true;
}
new MutationObserver(editorChips).observe(document.body, { childList: true, subtree: true });

authReady.then(() => {
  onSnapshot(collection(db, "menu"), s => {
    menu = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
    grid();
  });
  onSnapshot(query(collection(db, "orders"), where("isAdvance", "==", true)), s => {
    orders = s.docs.map(d => ({ id: d.id, ...d.data() }));
    list();
  });
});