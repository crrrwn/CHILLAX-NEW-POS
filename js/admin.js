import { db, authReady } from "./firebase-config.js";
import { requireRole, logout, getPins, setPins } from "./auth.js";
import { SEED_CATEGORIES, SEED_MENU } from "./seed-menu.js";
import { printOrder, printFinanceReport } from "./receipt.js";
import {
  dayKey,
  pesos,
  countRevenue,
  orderBoxes,
  manualBoxesForOrder,
  repriceEditedOrder,
  boxTotal,
  lineDiscountAmount,
  itemDiscountTotal,
  isDiscountableFood
} from "./business.js";

import {
  collection,
  onSnapshot,
  query,
  orderBy,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  getDoc,
  setDoc,
  runTransaction,
  serverTimestamp,
  writeBatch
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

/* ================= ADMIN ACCESS ================= */

const session = requireRole(["admin"]);

document
  .getElementById("logout-btn")
  .addEventListener("click", logout);

/* ================= ONE-TIME SEED ================= */

/*
  Seed menu only when BOTH Firestore collections
  are completely empty and the initialization flag
  does not yet exist.

  IMPORTANT:
  Do not automatically restore deleted menu items.
*/

async function maybeSeedMenu() {
  await authReady;

  const seedFlag = doc(
    db,
    "settings",
    "menuInitialized"
  );

  const seedSnap = await getDoc(seedFlag);

  if (seedSnap.exists()) {
    return;
  }

  const [
    categoriesSnap,
    itemsSnap
  ] = await Promise.all([
    getDocs(collection(db, "categories")),
    getDocs(collection(db, "menu"))
  ]);

  if (
    !categoriesSnap.empty ||
    !itemsSnap.empty
  ) {
    await setDoc(seedFlag, {
      initialized: true
    });

    return;
  }

  await runTransaction(
    db,
    async tx => {
      const flag = await tx.get(seedFlag);

      if (flag.exists()) {
        return;
      }

      SEED_CATEGORIES.forEach(
        (name, index) => {
          tx.set(
            doc(collection(db, "categories")),
            {
              name,
              order: index
            }
          );
        }
      );

      SEED_MENU.forEach(item => {
        tx.set(
          doc(collection(db, "menu")),
          item
        );
      });

      tx.set(seedFlag, {
        initialized: true
      });
    }
  );
}

/* ================= DRINK CATEGORY MIGRATION ================= */

/*
  Existing products under "Shake & Frappé"
  are separated into Shake and Frappé.

  This only moves existing Firestore products.
  It does not restore deleted menu products.
*/

async function splitDrinkCategories() {
  const snap = await getDocs(
    collection(db, "categories")
  );

  const old = snap.docs.find(
    d => d.data().name === "Shake & Frappé"
  );

  if (!old) {
    return;
  }

  const existing = new Set(
    snap.docs.map(d => d.data().name)
  );

  const products = await getDocs(
    collection(db, "menu")
  );

  const batch = writeBatch(db);

  const order = Number(
    old.data().order || 10
  );

  if (!existing.has("Shake")) {
    batch.set(
      doc(collection(db, "categories")),
      {
        name: "Shake",
        order
      }
    );
  }

  if (!existing.has("Frappé")) {
    batch.set(
      doc(collection(db, "categories")),
      {
        name: "Frappé",
        order: order + 0.5
      }
    );
  }

  products.docs
    .filter(
      d =>
        d.data().category === "Shake & Frappé"
    )
    .forEach(d => {
      batch.update(
        d.ref,
        {
          category: /frapp|frappé/i.test(
            d.data().name || ""
          )
            ? "Frappé"
            : "Shake"
        }
      );
    });

  batch.delete(old.ref);

  await batch.commit();
}

/*
  IMPORTANT FIX:
  The old syncNewCatalog() function has been removed.

  It was automatically adding missing SEED_MENU items
  whenever Admin loaded. That could restore products
  that the owner had intentionally deleted.

  Firestore is now the source of truth for the menu.
*/

/* ================= TAB SWITCHING ================= */

const tabButtons = document.querySelectorAll(
  ".admin-nav button"
);

const sections = {
  dashboard: document.getElementById(
    "section-dashboard"
  ),

  menu: document.getElementById(
    "section-menu"
  ),

  settings: document.getElementById(
    "section-settings"
  ),

  finances: document.getElementById(
    "section-finances"
  )
};

tabButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    tabButtons.forEach(button => {
      button.classList.toggle(
        "active",
        button === btn
      );
    });

    Object.entries(sections).forEach(
      ([key, element]) => {
        if (element) {
          element.classList.toggle(
            "hidden",
            key !== btn.dataset.tab
          );
        }
      }
    );
  });
});

/* ================= DASHBOARD ================= */

const PAGE_SIZE = 5;

let allOrders = [];

let financeData = {
  expenses: [],
  cashEntries: [],
  gcashPayments: []
};

let currentRange = "today";

let customDateFrom = null;
let customDateTo = null;

let pagination = {
  salesBreakdown: 1,
  recentOrders: 1,
  menuCats: {}
};

/* ================= PAGINATION ================= */

function paginate(items, page) {
  const totalItems = items.length;

  const totalPages = Math.max(
    1,
    Math.ceil(totalItems / PAGE_SIZE)
  );

  const currentPage = Math.min(
    Math.max(1, page),
    totalPages
  );

  const start =
    (currentPage - 1) * PAGE_SIZE;

  return {
    items: items.slice(
      start,
      start + PAGE_SIZE
    ),

    totalPages,
    currentPage,
    totalItems
  };
}

function renderPagination(
  containerId,
  totalItems,
  currentPage,
  onPageChange,
  containerEl = null
) {
  const el =
    containerEl ||
    document.getElementById(containerId);

  if (!el) {
    return;
  }

  const totalPages = Math.max(
    1,
    Math.ceil(totalItems / PAGE_SIZE)
  );

  if (totalItems <= PAGE_SIZE) {
    el.innerHTML = "";
    el.classList.add("hidden");
    return;
  }

  el.classList.remove("hidden");

  el.innerHTML = `
    <span class="pagination-info">
      Page ${currentPage} of ${totalPages}
      (${totalItems} total)
    </span>

    <div class="pagination-controls">
      <button
        class="btn btn-sm btn-outline"
        data-page="prev"
        ${currentPage <= 1 ? "disabled" : ""}
      >
        Prev
      </button>

      <button
        class="btn btn-sm btn-outline"
        data-page="next"
        ${currentPage >= totalPages ? "disabled" : ""}
      >
        Next
      </button>
    </div>
  `;

  el.querySelectorAll("[data-page]").forEach(
    btn => {
      btn.addEventListener("click", () => {
        if (btn.disabled) {
          return;
        }

        const nextPage =
          btn.dataset.page === "prev"
            ? currentPage - 1
            : currentPage + 1;

        onPageChange(nextPage);
      });
    }
  );
}

/* ================= DATE HELPERS ================= */

function orderDate(order) {
  return order.createdAt?.toDate
    ? order.createdAt.toDate()
    : null;
}

function orderDay(order) {
  return (
    order.dayKey ||
    (
      orderDate(order)
        ? dayKey(orderDate(order))
        : ""
    )
  );
}

function rangeStart(range) {
  const today = dayKey();

  if (range === "today") {
    return today;
  }

  if (range === "month") {
    return today.slice(0, 7) + "-01";
  }

  if (range === "week") {
    const todayPh = new Date(
      `${today}T12:00:00+08:00`
    );

    const day = todayPh.getUTCDay();

    todayPh.setUTCDate(
      todayPh.getUTCDate() - day
    );

    return dayKey(todayPh);
  }

  return null;
}

/* ================= LISTEN ORDERS ================= */

async function listenOrders() {
  await authReady;

  onSnapshot(
    query(
      collection(db, "orders"),
      orderBy("createdAt", "desc")
    ),

    snap => {
      allOrders = snap.docs.map(d => ({
        id: d.id,
        ...d.data()
      }));

      renderDashboard();
    },

    error => {
      showError(
        `Orders could not load: ${error.message}`
      );
    }
  );
}

/* ================= DATE RANGE BUTTONS ================= */

document
  .querySelectorAll(".range-tabs button")
  .forEach(btn => {
    btn.addEventListener("click", () => {
      document
        .querySelectorAll(".range-tabs button")
        .forEach(button => {
          button.classList.remove("active");
        });

      btn.classList.add("active");

      currentRange = btn.dataset.range;

      customDateFrom = null;
      customDateTo = null;

      document.getElementById(
        "date-from"
      ).value = "";

      document.getElementById(
        "date-to"
      ).value = "";

      pagination.salesBreakdown = 1;
      pagination.recentOrders = 1;

      renderDashboard();
    });
  });

document
  .getElementById("date-filter-apply")
  .addEventListener("click", () => {
    const fromVal =
      document.getElementById("date-from").value;

    const toVal =
      document.getElementById("date-to").value;

    if (!fromVal && !toVal) {
      return;
    }

    customDateFrom = fromVal || null;
    customDateTo = toVal || null;

    if (
      customDateFrom &&
      customDateTo &&
      customDateFrom > customDateTo
    ) {
      showError(
        "The start date must be before the end date."
      );

      return;
    }

    document
      .querySelectorAll(".range-tabs button")
      .forEach(button => {
        button.classList.remove("active");
      });

    pagination.salesBreakdown = 1;
    pagination.recentOrders = 1;

    renderDashboard();
  });

document
  .getElementById("date-filter-clear")
  .addEventListener("click", () => {
    customDateFrom = null;
    customDateTo = null;

    document.getElementById(
      "date-from"
    ).value = "";

    document.getElementById(
      "date-to"
    ).value = "";

    document
      .querySelectorAll(".range-tabs button")
      .forEach(button => {
        button.classList.toggle(
          "active",
          button.dataset.range === currentRange
        );
      });

    pagination.salesBreakdown = 1;
    pagination.recentOrders = 1;

    renderDashboard();
  });

/* ================= FILTER ORDERS ================= */

function getFilteredOrders() {
  if (customDateFrom || customDateTo) {
    return allOrders.filter(order => {
      const key = orderDay(order);

      return (
        key &&
        (!customDateFrom || key >= customDateFrom) &&
        (!customDateTo || key <= customDateTo)
      );
    });
  }

  const start = rangeStart(currentRange);
  const end = dayKey();

  return allOrders.filter(order => {
    const key = orderDay(order);

    return (
      key &&
      (!start || key >= start) &&
      key <= end
    );
  });
}

function peso(value) {
  return pesos(value);
}

/* ================= RENDER DASHBOARD ================= */

function renderDashboard() {
  const orders = getFilteredOrders();

  const {
    sales,
    boxes,
    addons,
    orders: orderCount
  } = countRevenue(orders);

  document.getElementById(
    "stat-sales"
  ).textContent = peso(sales);

  document.getElementById(
    "stat-orders"
  ).textContent = orderCount;

  document.getElementById(
    "stat-boxes"
  ).textContent = peso(boxes);

  document.getElementById(
    "stat-addons"
  ).textContent = peso(addons);

  /* CATEGORY SALES */

  const groupTotals = new Map(
    categories.map(category => [
      category.name,
      0
    ])
  );

  orders.forEach(order => {
    (order.items || []).forEach(item => {
      const matchingMenu = menuItems.find(
        menu => menu.name === item.name
      );

      const category =
        item.category ||
        matchingMenu?.category ||
        "Uncategorized";

      const amount =
        Number(item.unitPrice || 0) *
        Number(item.qty || 0) -
        (
          order.discountMode === "perItem"
            ? lineDiscountAmount(item)
            : 0
        );

      groupTotals.set(
        category,
        (groupTotals.get(category) || 0) + amount
      );
    });
  });

  groupTotals.set(
    "Additional add-on charges",

    orders.reduce(
      (sum, order) => {
        return (
          sum +
          (order.addons || []).reduce(
            (amount, item) => {
              return (
                amount +
                Number(item.qty || 0) *
                Number(item.unitPrice || 0)
              );
            },
            0
          )
        );
      },
      0
    )
  );

  groupTotals.set(
    "Takeout boxes",

    orders.reduce(
      (sum, order) => {
        return sum + orderBoxes(order);
      },
      0
    )
  );

  groupTotals.set(
    "Legacy discounts",

    -orders.reduce(
      (sum, order) => {
        return (
          sum +
          Number(
            order.legacyDiscountAmount ||
            (
              order.discountMode !== "perItem"
                ? order.discountAmount || 0
                : 0
            )
          )
        );
      },
      0
    )
  );

  const categoryRoot =
    document.getElementById("category-sales");

  categoryRoot.replaceChildren();

  groupTotals.forEach(
    (amount, category) => {
      const row = document.createElement("div");

      row.className = "group-stat";

      const name = document.createElement("span");
      name.textContent = category;

      const value = document.createElement("strong");
      value.textContent = peso(amount);

      row.append(name, value);

      categoryRoot.append(row);
    }
  );

  /* BEST SELLERS */

  const tally = new Map();

  orders.forEach(order => {
    (order.items || []).forEach(item => {
      const key =
        item.name +
        (item.size ? ` (${item.size})` : "");

      const current = tally.get(key) || {
        qty: 0,
        revenue: 0
      };

      current.qty += item.qty || 0;

      current.revenue +=
        Number(item.unitPrice || 0) *
        Number(item.qty || 0) -
        (
          order.discountMode === "perItem"
            ? lineDiscountAmount(item)
            : 0
        );

      tally.set(key, current);
    });
  });

  const ranked = [...tally.entries()]
    .map(([name, value]) => ({
      name,
      ...value
    }))
    .sort((a, b) => b.qty - a.qty);

  const top = ranked.slice(0, 10);

  const maxQty = top.length
    ? top[0].qty
    : 1;

  const bestSellersEl =
    document.getElementById("best-sellers");

  bestSellersEl.innerHTML = "";

  if (!top.length) {
    bestSellersEl.innerHTML = `
      <p style="opacity:.6;">
        No orders in this range yet.
      </p>
    `;
  }

  top.forEach(item => {
    const row = document.createElement("div");

    row.className = "bar-row";

    row.innerHTML = `
      <div class="bar-label">
        ${escapeHtml(item.name)}
      </div>

      <div class="bar-track">
        <div
          class="bar-fill"
          style="width:${(item.qty / maxQty) * 100}%"
        ></div>
      </div>

      <div class="bar-value">
        ${item.qty}
      </div>
    `;

    bestSellersEl.appendChild(row);
  });

  /* SALES BREAKDOWN TABLE */

  const salesPage = paginate(
    ranked,
    pagination.salesBreakdown
  );

  pagination.salesBreakdown =
    salesPage.currentPage;

  const tbody = document.getElementById(
    "sales-table-body"
  );

  tbody.innerHTML = salesPage.items
    .map(item => `
      <tr>
        <td>${escapeHtml(item.name)}</td>
        <td>${item.qty}</td>
        <td>${peso(item.revenue)}</td>
      </tr>
    `)
    .join("") || `
      <tr>
        <td colspan="3" style="opacity:.6;">
          No data yet.
        </td>
      </tr>
    `;

  renderPagination(
    "sales-table-pagination",
    ranked.length,
    salesPage.currentPage,
    page => {
      pagination.salesBreakdown = page;
      renderDashboard();
    }
  );

  /* RECENT ORDERS */

  const ordersPage = paginate(
    orders,
    pagination.recentOrders
  );

  pagination.recentOrders =
    ordersPage.currentPage;

  const recentBody = document.getElementById(
    "recent-orders-body"
  );

  recentBody.innerHTML = ordersPage.items
    .map(order => {
      const created = orderDate(order);

      const timeStr = created
        ? created.toLocaleString(
            "en-PH",
            {
              dateStyle: "short",
              timeStyle: "short"
            }
          )
        : "—";

      const itemSummary = [
        ...(order.items || []).map(item => {
          return (
            `${item.qty}x ${item.name}` +
            `${item.size ? ` (${item.size})` : ""}` +
            `${item.isAddon ? " [Add-on]" : ""}` +
            `${item.serveType ? ` · ${item.serveType}` : ""}`
          );
        }),

        ...(order.addons || []).map(item => {
          return `${item.qty}x ${item.name} [Add-on]`;
        }),

        ...(
          Number(order.boxes?.["15"] || 0)
            ? [`${order.boxes["15"]}x ₱15 box`]
            : []
        ),

        ...(
          Number(order.boxes?.["25"] || 0)
            ? [`${order.boxes["25"]}x ₱25 box`]
            : []
        )
      ].join(", ");

      return `
        <tr>
          <td>
            #${escapeHtml(order.orderNumber ?? "—")}
            <br>
            <small>${escapeHtml(orderDay(order))}</small>
          </td>

          <td>${timeStr}</td>

          <td style="max-width:320px;">
            ${escapeHtml(itemSummary)}
          </td>

          <td>
            ${peso(order.total || 0)}
            ${
              order.editCount
                ? `<br><small>Edited ${order.editCount}×</small>`
                : ""
            }
          </td>

          <td>
            <div class="action-btn-group">
              <button
                class="btn btn-sm btn-primary"
                data-edit-order="${order.id}"
              >
                Edit Order
              </button>

              <button
                class="btn btn-sm btn-secondary"
                data-reprint-order="${order.id}"
              >
                Reprint
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("") || `
      <tr>
        <td colspan="5" style="opacity:.6;">
          No orders yet.
        </td>
      </tr>
    `;

  recentBody
    .querySelectorAll("[data-reprint-order]")
    .forEach(btn => {
      btn.addEventListener("click", async () => {
        const order = allOrders.find(
          item => item.id === btn.dataset.reprintOrder
        );

        if (!order) {
          return;
        }

        try {
          await printOrder(
            categorizedOrder(order)
          );
        } catch (error) {
          showError(
            `Unable to print: ${error.message}`
          );
        }
      });
    });

  recentBody
    .querySelectorAll("[data-edit-order]")
    .forEach(btn => {
      btn.addEventListener("click", () => {
        const order = allOrders.find(
          item => item.id === btn.dataset.editOrder
        );

        if (order) {
          openOrderEditor(order);
        }
      });
    });

  renderPagination(
    "recent-orders-pagination",
    orders.length,
    ordersPage.currentPage,
    page => {
      pagination.recentOrders = page;
      renderDashboard();
    }
  );
}

/* ================= ORDER EDITOR ================= */

function orderEditFingerprint(order) {
  return JSON.stringify({
    items: order.items || [],
    addons: order.addons || [],
    boxes: order.boxes || null,
    total: order.total,
    packagingFee: order.packagingFee,
    legacyPackagingFee: order.legacyPackagingFee,
    customerName: order.customerName,
    orderType: order.orderType,
    paymentMethod: order.paymentMethod,
    updatedAt: order.updatedAt || null
  });
}

function categorizedOrder(order) {
  return {
    ...order,

    items: (order.items || []).map(item => ({
      ...item,

      category:
        item.category ||
        menuItems.find(menu => {
          return (
            (item.menuId && menu.id === item.menuId) ||
            menu.name === item.name
          );
        })?.category ||
        (
          item.isAddon
            ? "Add Ons"
            : "Category not recorded"
        )
    }))
  };
}

function openOrderEditor(order) {
  if (
    session?.role !== "admin" ||
    !order
  ) {
    return;
  }

  const original = categorizedOrder(order);

  const bases = (original.items || []).map(
    item => ({ ...item })
  );

  const addonBases = (original.addons || []).map(
    addon => ({ ...addon })
  );

  const manualBoxes =
    manualBoxesForOrder(original);

  const categoriesList = [
    ...new Set([
      ...categories.map(category => category.name),
      ...bases.map(item => item.category),
      "Uncategorized",
      "Add Ons"
    ].filter(Boolean))
  ];

  const categoryOptions = chosen => {
    return [
      ...new Set([
        ...categoriesList,
        chosen
      ])
    ].map(name => `
      <option
        value="${escapeHtml(name)}"
        ${name === chosen ? "selected" : ""}
      >
        ${escapeHtml(name)}
      </option>
    `).join("");
  };

  function itemRow(item) {
    const index = bases.push({
      ...item
    }) - 1;

    const category =
      item.category || "Uncategorized";

    return `
      <div
        class="order-edit-row"
        data-edit-item
        data-base="${index}"
      >
        <div class="edit-row-header">
          <strong>Product / Meal</strong>

          <button
            type="button"
            class="btn btn-sm btn-outline"
            data-remove-row
          >
            Remove
          </button>
        </div>

        <div class="edit-fields">
          <label class="field">
            Name
            <input
              data-field="name"
              type="text"
              maxlength="120"
              required
              value="${escapeHtml(item.name || "")}"
            >
          </label>

          <label class="field">
            Category
            <select data-field="category">
              ${categoryOptions(category)}
            </select>
          </label>

          <label class="field">
            Quantity
            <input
              data-field="qty"
              type="number"
              min="1"
              max="999"
              step="1"
              required
              value="${Number(item.qty || 1)}"
            >
          </label>

          <label class="field">
            Unit price (₱)
            <input
              data-field="unitPrice"
              type="number"
              min="0"
              max="1000000"
              step="0.01"
              required
              value="${Number(item.unitPrice || 0)}"
            >
          </label>

          <label class="field">
            Service
            <select data-field="serveType">
              <option
                value="Dine In"
                ${item.serveType !== "Take Out" ? "selected" : ""}
              >
                Dine In
              </option>

              <option
                value="Take Out"
                ${item.serveType === "Take Out" ? "selected" : ""}
              >
                Take Out
              </option>
            </select>
          </label>

          <label class="field">
            Box per serving
            <select data-field="boxChoice">
              <option
                value="auto"
                ${
                  item.boxChoice == null ||
                  item.boxChoice === "auto"
                    ? "selected"
                    : ""
                }
              >
                Auto (meals/fries ₱15; Sharing/Family none)
              </option>

              <option
                value="15"
                ${String(item.boxChoice) === "15" ? "selected" : ""}
              >
                ₱15
              </option>

              <option
                value="25"
                ${String(item.boxChoice) === "25" ? "selected" : ""}
              >
                ₱25
              </option>

              <option
                value="0"
                ${String(item.boxChoice) === "0" ? "selected" : ""}
              >
                No box
              </option>
            </select>
          </label>

          <label class="field">
            Size (optional)
            <input
              data-field="size"
              type="text"
              maxlength="40"
              value="${escapeHtml(item.size || "")}"
            >
          </label>

          <label class="field">
            Note (optional)
            <input
              data-field="note"
              type="text"
              maxlength="180"
              value="${escapeHtml(item.note || "")}"
            >
          </label>
        </div>

        ${
          isDiscountableFood(item)
            ? `
              <div class="edit-item-discount">
                <label class="edit-addon-check">
                  <input
                    data-field="discountEnabled"
                    type="checkbox"
                    ${
                      Number(item.discountRate || 0) > 0
                        ? "checked"
                        : ""
                    }
                  >
                  Discount this item
                </label>

                <select
                  data-field="discountRate"
                  aria-label="Item discount"
                  ${
                    Number(item.discountRate || 0) > 0
                      ? ""
                      : "disabled"
                  }
                >
                  <option
                    value="10"
                    ${Number(item.discountRate) === 10 ? "selected" : ""}
                  >
                    10% discount
                  </option>

                  <option
                    value="20"
                    ${Number(item.discountRate) === 20 ? "selected" : ""}
                  >
                    20% discount
                  </option>
                </select>
              </div>
            `
            : ""
        }

        <label class="edit-addon-check">
          <input
            data-field="isAddon"
            type="checkbox"
            ${item.isAddon ? "checked" : ""}
          >
          Include in add-on sales
        </label>
      </div>
    `;
  }

  function addonRow(addon) {
    const index = addonBases.push({
      ...addon
    }) - 1;

    return `
      <div
        class="order-edit-row order-edit-addon"
        data-edit-addon
        data-base="${index}"
      >
        <div class="edit-row-header">
          <strong>Extra add-on</strong>

          <button
            type="button"
            class="btn btn-sm btn-outline"
            data-remove-row
          >
            Remove
          </button>
        </div>

        <div class="edit-fields">
          <label class="field">
            Name
            <input
              data-field="name"
              type="text"
              maxlength="120"
              required
              value="${escapeHtml(addon.name || "")}"
            >
          </label>

          <label class="field">
            Quantity
            <input
              data-field="qty"
              type="number"
              min="1"
              max="999"
              step="1"
              required
              value="${Number(addon.qty || 1)}"
            >
          </label>

          <label class="field">
            Unit price (₱)
            <input
              data-field="unitPrice"
              type="number"
              min="0"
              max="1000000"
              step="0.01"
              required
              value="${Number(addon.unitPrice || 0)}"
            >
          </label>
        </div>
      </div>
    `;
  }

  modalRoot.innerHTML = `
    <div class="modal-backdrop order-edit-backdrop">
      <div
        class="modal-sheet order-edit-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="order-edit-heading"
      >
        <h3 id="order-edit-heading">
          Edit Order #${escapeHtml(order.orderNumber)}
          <small>(${escapeHtml(orderDay(order))})</small>
        </h3>

        <p class="modal-subtitle">
          Edit the saved customer's order.
          Changes recalculate sales and all 3 receipt copies;
          the original order number and date stay the same.
        </p>

        <form id="order-edit-form" class="modal-form">
          <div class="edit-top-fields">
            <label class="field">
              Customer
              <input
                id="edit-customer"
                type="text"
                maxlength="100"
                value="${escapeHtml(original.customerName || "")}"
              >
            </label>

            <label class="field">
              Order Type
              <select id="edit-order-type">
                <option
                  value="Dine In"
                  ${original.orderType !== "Take Out" ? "selected" : ""}
                >
                  Dine In
                </option>

                <option
                  value="Take Out"
                  ${original.orderType === "Take Out" ? "selected" : ""}
                >
                  Take Out
                </option>
              </select>
            </label>

            <label class="field">
              Payment (managed in Finance)
              <select id="edit-payment" disabled>
                <option
                  value="Cash"
                  ${original.paymentMethod !== "GCash" ? "selected" : ""}
                >
                  Cash
                </option>

                <option
                  value="GCash"
                  ${original.paymentMethod === "GCash" ? "selected" : ""}
                >
                  GCash
                </option>
              </select>
            </label>
          </div>

          <p class="modal-subtitle">
            <strong>Discount:</strong>
            tick “Discount this item” on the specific food item,
            then choose 10% or 20%. Other items and boxes are not discounted.
          </p>

          <h4>Ordered items</h4>

          <div id="edit-items">
            ${(original.items || []).map(itemRow).join("")}
          </div>

          <div class="edit-add-row">
            <select
              id="edit-product-choice"
              aria-label="Choose menu item to add"
            >
              <option value="">Custom item</option>

              ${menuItems.map(menu => `
                <option value="${escapeHtml(menu.id)}">
                  ${escapeHtml(menu.category)}
                  ·
                  ${escapeHtml(menu.name)}
                  (${peso(menu.price)})
                </option>
              `).join("")}
            </select>

            <button
              type="button"
              class="btn btn-sm btn-secondary"
              id="edit-add-product"
            >
              + Add product
            </button>
          </div>

          <h4>Extra add-ons</h4>

          <div id="edit-addons">
            ${(original.addons || []).map(addonRow).join("")}
          </div>

          <button
            type="button"
            class="btn btn-sm btn-outline"
            id="edit-add-addon"
          >
            + Add add-on
          </button>

          <h4>Extra takeout boxes</h4>

          <p class="modal-subtitle">
            These are manually punched extras.
            Meals/fries automatically use ₱15 for Take Out;
            Sharing/Family boxes are manual only.
          </p>

          <div class="edit-box-fields">
            <label class="field">
              Extra ₱15 boxes
              <input
                type="number"
                id="edit-box15"
                min="0"
                max="999"
                step="1"
                value="${manualBoxes["15"]}"
              >
            </label>

            <label class="field">
              Extra ₱25 boxes
              <input
                type="number"
                id="edit-box25"
                min="0"
                max="999"
                step="1"
                value="${manualBoxes["25"]}"
              >
            </label>
          </div>

          <div
            class="edit-price-summary"
            id="edit-price-summary"
            aria-live="polite"
          ></div>

          <p
            id="edit-order-error"
            class="form-error"
            role="alert"
          ></p>

          <div class="modal-actions edit-order-actions">
            <button
              class="btn btn-outline"
              type="button"
              id="edit-order-cancel"
            >
              Cancel
            </button>

            <button
              class="btn btn-primary"
              type="submit"
              id="edit-order-save"
            >
              Save updated order
            </button>
          </div>
        </form>
      </div>
    </div>
  `;

  const form = modalRoot.querySelector(
    "#order-edit-form"
  );

  const input = (row, field) => {
    return row.querySelector(
      `[data-field="${field}"]`
    );
  };

  const numeric = (row, field) => {
    const raw = input(row, field).value.trim();

    return raw === ""
      ? NaN
      : Number(raw);
  };

  function draft() {
    const items = [
      ...form.querySelectorAll("[data-edit-item]")
    ].map(row => ({
      ...bases[Number(row.dataset.base)],

      name: input(row, "name").value,

      category: input(row, "category").value,

      qty: numeric(row, "qty"),

      unitPrice: numeric(row, "unitPrice"),

      serveType: input(row, "serveType").value,

      boxChoice: input(row, "boxChoice").value,

      size: input(row, "size").value,

      note: input(row, "note").value,

      isAddon: input(row, "isAddon").checked,

      discountRate:
        input(row, "discountEnabled")?.checked
          ? Number(input(row, "discountRate").value)
          : 0
    }));

    const addons = [
      ...form.querySelectorAll("[data-edit-addon]")
    ].map(row => ({
      ...addonBases[Number(row.dataset.base)],

      name: input(row, "name").value,

      qty: numeric(row, "qty"),

      unitPrice: numeric(row, "unitPrice")
    }));

    return {
      items,
      addons,

      customerName:
        form.querySelector("#edit-customer").value,

      orderType:
        form.querySelector("#edit-order-type").value,

      paymentMethod:
        form.querySelector("#edit-payment").value,

      manualBoxes: {
        "15": Number(
          form.querySelector("#edit-box15").value
        ),

        "25": Number(
          form.querySelector("#edit-box25").value
        )
      }
    };
  }

  function refreshTotal() {
    const preview = form.querySelector(
      "#edit-price-summary"
    );

    try {
      const priced = repriceEditedOrder(
        original,
        draft()
      );

      const productTotal =
        priced.items.reduce(
          (sum, item) => {
            return (
              sum +
              item.qty * item.unitPrice
            );
          },
          0
        );

      const extraTotal =
        priced.addons.reduce(
          (sum, item) => {
            return (
              sum +
              item.qty * item.unitPrice
            );
          },
          0
        );

      preview.innerHTML = `
        <div>
          Products:
          <strong>${peso(productTotal)}</strong>
        </div>

        <div>
          Selected item discounts:
          <strong>−${peso(itemDiscountTotal(priced.items))}</strong>
        </div>

        <div>
          Extra add-ons:
          <strong>${peso(extraTotal)}</strong>
        </div>

        <div>
          Takeout boxes:
          <strong>${peso(boxTotal(priced.boxes))}</strong>
        </div>

        ${
          priced.legacyPackagingFee
            ? `
              <div>
                Previous packaging:
                <strong>${peso(priced.legacyPackagingFee)}</strong>
              </div>
            `
            : ""
        }

        <div class="edit-summary-total">
          New Total:
          <strong>${peso(priced.total)}</strong>
        </div>

        <div class="edit-summary-old">
          Previous Total:
          ${peso(original.total)}
        </div>
      `;
    } catch (error) {
      preview.textContent =
        `Complete all required quantities and prices to preview the new total. ${error.message}`;
    }
  }

  form.addEventListener(
    "input",
    refreshTotal
  );

  form.addEventListener(
    "change",
    event => {
      if (
        event.target.matches(
          '[data-field="discountEnabled"]'
        )
      ) {
        const row = event.target.closest(
          "[data-edit-item]"
        );

        row
          .querySelector(
            '[data-field="discountRate"]'
          )
          .disabled = !event.target.checked;
      }
    }
  );

  form.addEventListener(
    "change",
    refreshTotal
  );

  form.addEventListener(
    "click",
    event => {
      const remove = event.target.closest(
        "[data-remove-row]"
      );

      if (remove) {
        remove
          .closest(".order-edit-row")
          .remove();

        refreshTotal();
      }
    }
  );

  form.querySelector(
    "#edit-add-product"
  ).onclick = () => {
    const chosen = menuItems.find(
      menu =>
        menu.id ===
        form.querySelector(
          "#edit-product-choice"
        ).value
    );

    const next = chosen
      ? {
          menuId: chosen.id,
          name: chosen.name,
          category: chosen.category,
          qty: 1,
          unitPrice: Number(chosen.price),
          serveType: original.orderType,
          boxChoice: "auto",
          size: null,
          note: "",
          isAddon: /add\s*ons?/i.test(
            chosen.category
          ),
          discountRate: 0
        }
      : {
          name: "",
          category:
            categoriesList[0] || "Uncategorized",
          qty: 1,
          unitPrice: 0,
          serveType: "Dine In",
          boxChoice: "auto",
          size: null,
          note: "",
          isAddon: false
        };

    form
      .querySelector("#edit-items")
      .insertAdjacentHTML(
        "beforeend",
        itemRow(next)
      );

    refreshTotal();

    form
      .querySelector(
        "#edit-items .order-edit-row:last-child [data-field=name]"
      )
      .focus();
  };

  form.querySelector(
    "#edit-add-addon"
  ).onclick = () => {
    form
      .querySelector("#edit-addons")
      .insertAdjacentHTML(
        "beforeend",
        addonRow({
          name: "",
          qty: 1,
          unitPrice: 0
        })
      );

    refreshTotal();

    form
      .querySelector(
        "#edit-addons .order-edit-row:last-child [data-field=name]"
      )
      .focus();
  };

  const close = () => {
    modalRoot.replaceChildren();
  };

  form.querySelector(
    "#edit-order-cancel"
  ).onclick = close;

  modalRoot
    .querySelector(".order-edit-backdrop")
    .addEventListener("click", event => {
      if (
        event.target.classList.contains(
          "order-edit-backdrop"
        )
      ) {
        close();
      }
    });

  form.addEventListener(
    "submit",
    async event => {
      event.preventDefault();

      const button = form.querySelector(
        "#edit-order-save"
      );

      const errorNode = form.querySelector(
        "#edit-order-error"
      );

      errorNode.textContent = "";

      try {
        const payload = repriceEditedOrder(
          original,
          draft()
        );

        button.disabled = true;
        button.textContent = "Saving changes…";

        await authReady;

        await runTransaction(
          db,
          async tx => {
            const ref = doc(
              db,
              "orders",
              order.id
            );

            const snapshot = await tx.get(ref);

            if (!snapshot.exists()) {
              throw Error(
                "Order no longer exists."
              );
            }

            const current = snapshot.data();

            const gcashSnap = await tx.get(
              doc(
                db,
                "gcashPayments",
                order.id
              )
            );

            if (
              gcashSnap.exists() &&
              Number(gcashSnap.data().amount || 0) >
                payload.total
            ) {
              throw Error(
                "This order has a GCash payment higher than the new total. Update the GCash entry first."
              );
            }

            if (
              Number(current.editCount || 0) !==
              Number(order.editCount || 0)
            ) {
              throw Error(
                "A newer edit exists. Reopen this order before saving again."
              );
            }

            tx.update(ref, {
              ...payload,

              paymentMethod: gcashSnap.exists()
                ? "GCash"
                : payload.paymentMethod,

              updatedAt: serverTimestamp(),

              editCount:
                Number(current.editCount || 0) + 1,

              editHistory: [
                ...(current.editHistory || []).slice(-19),

                {
                  editedAt: new Date().toISOString(),

                  previousTotal: Number(
                    current.total || 0
                  ),

                  newTotal: payload.total,

                  source: "Admin order editor"
                }
              ]
            });
          }
        );

        close();
      } catch (error) {
        errorNode.textContent =
          `Unable to save: ${error.message}`;

        button.disabled = false;
        button.textContent = "Save updated order";
      }
    }
  );

  refreshTotal();
}

/* ================= MENU MANAGEMENT ================= */

let categories = [];

let menuItems = [];

async function listenMenuAdmin() {
  await authReady;

  onSnapshot(
    query(
      collection(db, "categories"),
      orderBy("order")
    ),

    snap => {
      categories = snap.docs.map(d => ({
        id: d.id,
        ...d.data()
      }));

      renderMenuAdmin();
      fillCategorySelect();
      renderDashboard();
    },

    error => {
      showError(
        `Categories could not load: ${error.message}`
      );
    }
  );

  onSnapshot(
    query(
      collection(db, "menu"),
      orderBy("sortOrder")
    ),

    snap => {
      menuItems = snap.docs.map(d => ({
        id: d.id,
        ...d.data()
      }));

      renderMenuAdmin();
      renderDashboard();
    },

    error => {
      showError(
        `Menu could not load: ${error.message}`
      );
    }
  );
}

/* ================= RENDER MENU ================= */

function renderMenuAdmin() {
  const root = document.getElementById(
    "menu-admin-root"
  );

  root.innerHTML = "";

  categories.forEach(category => {
    const items = menuItems.filter(
      item => item.category === category.name
    );

    if (!pagination.menuCats[category.id]) {
      pagination.menuCats[category.id] = 1;
    }

    const itemsPage = paginate(
      items,
      pagination.menuCats[category.id]
    );

    pagination.menuCats[category.id] =
      itemsPage.currentPage;

    const block = document.createElement("div");

    block.className = "menu-cat-block";

    block.innerHTML = `
      <div class="menu-cat-header">
        <div class="menu-cat-title">
          <h3>${escapeHtml(category.name)}</h3>

          <span class="count">
            ${items.length}
            item${items.length === 1 ? "" : "s"}
          </span>
        </div>

        <div class="menu-cat-actions">
          <button
            class="btn btn-sm btn-outline"
            data-add-item="${escapeHtml(category.name)}"
          >
            + Add item
          </button>

          <button
            class="btn btn-sm btn-icon-only btn-outline"
            data-del-cat="${category.id}"
            title="Delete empty category"
            aria-label="Delete category"
          >
            🗑
          </button>
        </div>
      </div>

      <div class="table-scroll-wrap">
        <table class="data-table menu-table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Price</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>

          <tbody>
            ${
              itemsPage.items
                .map(item => `
                  <tr class="${
                    item.available === false
                      ? "row-unavailable"
                      : ""
                  }">
                    <td data-label="Item">
                      ${escapeHtml(item.name)}
                    </td>

                    <td data-label="Price">
                      ${
                        item.priceLarge
                          ? (
                              peso(item.price) +
                              " / " +
                              peso(item.priceLarge) +
                              " (M/L)"
                            )
                          : peso(item.price)
                      }
                    </td>

                    <td data-label="Status">
                      <select
                        class="menu-availability-select"
                        data-availability="${item.id}"
                        aria-label="Availability for ${escapeHtml(item.name)}"
                      >
                        <option
                          value="available"
                          ${
                            item.available === false
                              ? ""
                              : "selected"
                          }
                        >
                          Available
                        </option>

                        <option
                          value="unavailable"
                          ${
                            item.available === false
                              ? "selected"
                              : ""
                          }
                        >
                          Not Available
                        </option>
                      </select>
                    </td>

                    <td data-label="Actions">
                      <div class="action-btn-group">
                        <button
                          class="btn btn-sm btn-outline"
                          data-edit="${item.id}"
                        >
                          Edit
                        </button>

                        <button
                          class="btn btn-sm btn-danger"
                          data-del="${item.id}"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                `)
                .join("")
              ||
              `
                <tr class="empty-row">
                  <td colspan="4">
                    No items yet — add one above.
                  </td>
                </tr>
              `
            }
          </tbody>
        </table>
      </div>

      <div
        class="table-pagination"
        data-cat-pagination="${category.id}"
      ></div>
    `;

    root.appendChild(block);

    renderPagination(
      null,
      items.length,
      itemsPage.currentPage,

      page => {
        pagination.menuCats[category.id] = page;
        renderMenuAdmin();
      },

      block.querySelector(
        `[data-cat-pagination="${category.id}"]`
      )
    );
  });

  /* ADD ITEM */

  root
    .querySelectorAll("[data-add-item]")
    .forEach(button => {
      button.addEventListener("click", () => {
        openItemModal(
          null,
          button.dataset.addItem
        );
      });
    });

  /* EDIT ITEM */

  root
    .querySelectorAll("[data-edit]")
    .forEach(button => {
      button.addEventListener("click", () => {
        const item = menuItems.find(
          product =>
            product.id === button.dataset.edit
        );

        openItemModal(item);
      });
    });

  /* DELETE ITEM */

  root
    .querySelectorAll("[data-del]")
    .forEach(button => {
      button.addEventListener(
        "click",
        async () => {
          await confirmDialog(
            "Delete menu item?",

            "This permanently removes the product from the menu.",

            async () => {
              await deleteDoc(
                doc(
                  db,
                  "menu",
                  button.dataset.del
                )
              );
            }
          );
        }
      );
    });

  /* AVAILABLE / NOT AVAILABLE */

  root
    .querySelectorAll("[data-availability]")
    .forEach(select => {
      select.addEventListener(
        "change",
        async () => {
          const item = menuItems.find(
            product =>
              product.id === select.dataset.availability
          );

          if (!item) {
            return;
          }

          const desired =
            select.value === "available";

          select.disabled = true;

          try {
            await updateDoc(
              doc(db, "menu", item.id),
              {
                available: desired
              }
            );
          } catch (error) {
            select.value =
              item.available === false
                ? "unavailable"
                : "available";

            showError(
              `Could not update availability: ${error.message}`
            );
          } finally {
            select.disabled = false;
          }
        }
      );
    });

  /* DELETE CATEGORY */

  root
    .querySelectorAll("[data-del-cat]")
    .forEach(button => {
      button.addEventListener(
        "click",
        async () => {
          const category = categories.find(
            item =>
              item.id === button.dataset.delCat
          );

          if (!category) {
            return;
          }

          const hasItems = menuItems.some(
            item =>
              item.category === category.name
          );

          if (hasItems) {
            showError(
              "Move or delete every item in this category first."
            );

            return;
          }

          await confirmDialog(
            "Delete category?",

            `Remove “${category.name}” from the menu?`,

            async () => {
              await deleteDoc(
                doc(
                  db,
                  "categories",
                  category.id
                )
              );
            }
          );
        }
      );
    });
}

/* ================= HTML ESCAPE ================= */

function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,

    character => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[character]
  );
}

/* ================= ADD CATEGORY ================= */

function openCategoryModal() {
  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-sheet category-modal">
        <h3>Add category</h3>

        <p class="modal-subtitle">
          Create a new menu group for your items.
        </p>

        <form id="category-form" class="modal-form">
          <div class="field">
            <span class="field-label">
              Category name
            </span>

            <input
              type="text"
              id="category-name"
              required
              placeholder="e.g. Seasonal Drinks"
              autofocus
            >
          </div>

          <div class="modal-actions">
            <button
              type="button"
              class="btn btn-outline btn-block"
              id="modal-cancel"
            >
              Cancel
            </button>

            <button
              type="submit"
              class="btn btn-primary btn-block"
            >
              Add category
            </button>
          </div>
        </form>
      </div>
    </div>
  `;

  modalRoot
    .querySelector("#modal-cancel")
    .addEventListener("click", () => {
      modalRoot.innerHTML = "";
    });

  modalRoot
    .querySelector("#category-form")
    .addEventListener(
      "submit",
      async event => {
        event.preventDefault();

        const name = document.getElementById(
          "category-name"
        ).value.trim();

        if (!name) {
          return;
        }

        if (
          categories.some(
            category =>
              category.name.toLowerCase() ===
              name.toLowerCase()
          )
        ) {
          showFormError(
            modalRoot.querySelector("#category-form"),
            "A category with that name already exists."
          );

          return;
        }

        const nextOrder = categories.length
          ? Math.max(
              ...categories.map(
                category => category.order
              )
            ) + 1
          : 0;

        const save = modalRoot.querySelector(
          'button[type="submit"]'
        );

        save.disabled = true;

        try {
          await addDoc(
            collection(db, "categories"),
            {
              name,
              order: nextOrder
            }
          );

          modalRoot.innerHTML = "";
        } catch (error) {
          save.disabled = false;

          showFormError(
            modalRoot.querySelector("#category-form"),
            error.message
          );
        }
      }
    );
}

document
  .getElementById("add-category-btn")
  .addEventListener(
    "click",
    openCategoryModal
  );

/* ================= MODAL ROOT ================= */

const modalRoot = document.getElementById(
  "modal-root"
);

/* ================= CATEGORY SELECT ================= */

function fillCategorySelect() {
  const select = document.getElementById(
    "item-category-select"
  );

  if (!select) {
    return;
  }

  const current = select.value;

  select.innerHTML = categories
    .map(category => `
      <option value="${escapeHtml(category.name)}">
        ${escapeHtml(category.name)}
      </option>
    `)
    .join("");

  if (current) {
    select.value = current;
  }
}

/* ================= ADD / EDIT MENU ITEM ================= */

function openItemModal(item, defaultCategory) {
  const isEdit = !!item;

  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-sheet">
        <h3>
          ${isEdit ? "Edit item" : "Add item"}
        </h3>

        <form id="item-form" class="modal-form">
          <div class="field">
            <span class="field-label">
              Category
            </span>

            <select id="item-category-select"></select>
          </div>

          <div class="field">
            <span class="field-label">
              Item name
            </span>

            <input
              type="text"
              id="item-name"
              required
              value="${
                item
                  ? escapeHtml(item.name)
                  : ""
              }"
            >
          </div>

          <div class="field">
            <span class="field-label">
              Price (₱)
            </span>

            <input
              type="number"
              id="item-price"
              min="0"
              step="1"
              required
              value="${
                item
                  ? item.price
                  : ""
              }"
            >
          </div>

          <div class="field">
            <span class="field-label">
              Large size price (₱) — leave blank if this item has no M/L sizes
            </span>

            <input
              type="number"
              id="item-price-large"
              min="0"
              step="1"
              value="${
                item && item.priceLarge
                  ? item.priceLarge
                  : ""
              }"
            >
          </div>

          <div class="field">
            <span class="field-label">
              Availability
            </span>

            <select id="item-availability">
              <option
                value="available"
                ${item?.available === false ? "" : "selected"}
              >
                Available
              </option>

              <option
                value="unavailable"
                ${item?.available === false ? "selected" : ""}
              >
                Not Available
              </option>
            </select>
          </div>

          <div class="field">
            <span class="field-label">
              Sizes / variants (Size | Price, one per line, optional)
            </span>

            <textarea
              id="item-variants"
              rows="3"
              placeholder="Small | 699&#10;Large | 1399"
            >${
              item?.variants
                ?.map(variant =>
                  escapeHtml(
                    `${variant.label} | ${variant.price}`
                  )
                )
                .join("\n") || ""
            }</textarea>
          </div>

          <div class="field">
            <span class="field-label">
              Description (optional)
            </span>

            <textarea
              id="item-description"
              rows="2"
            >${escapeHtml(item?.description || "")}</textarea>
          </div>

          <div class="field">
            <span class="field-label">
              Party Box choices (one per line, optional)
            </span>

            <textarea
              id="item-combo-options"
              rows="3"
            >${
              (item?.comboOptions || [])
                .map(escapeHtml)
                .join("\n")
            }</textarea>
          </div>

          <div class="modal-actions">
            <button
              type="button"
              class="btn btn-outline btn-block"
              id="modal-cancel"
            >
              Cancel
            </button>

            <button
              type="submit"
              class="btn btn-primary btn-block"
            >
              ${isEdit ? "Save" : "Add item"}
            </button>
          </div>
        </form>
      </div>
    </div>
  `;

  fillCategorySelect();

  const select = document.getElementById(
    "item-category-select"
  );

  if (item) {
    select.value = item.category;
  } else if (defaultCategory) {
    select.value = defaultCategory;
  }

  modalRoot
    .querySelector("#modal-cancel")
    .addEventListener("click", () => {
      modalRoot.innerHTML = "";
    });

  modalRoot
    .querySelector("#item-form")
    .addEventListener(
      "submit",
      async event => {
        event.preventDefault();

        const name = document.getElementById(
          "item-name"
        ).value.trim();

        const price = Number(
          document.getElementById(
            "item-price"
          ).value
        );

        const priceLargeRaw =
          document.getElementById(
            "item-price-large"
          ).value;

        const priceLarge = priceLargeRaw
          ? Number(priceLargeRaw)
          : null;

        const category = select.value;

        if (
          !name ||
          !category ||
          !Number.isFinite(price) ||
          price < 0 ||
          (
            priceLarge !== null &&
            (
              !Number.isFinite(priceLarge) ||
              priceLarge < price
            )
          )
        ) {
          showFormError(
            modalRoot.querySelector("#item-form"),
            "Enter a valid price. Large size must cost at least the base price."
          );

          return;
        }

        const rawVariants = document.getElementById(
          "item-variants"
        ).value.trim();

        let variants = [];

        if (rawVariants) {
          try {
            variants = rawVariants
              .split(/\r?\n/)
              .filter(Boolean)
              .map(line => {
                const parts = line.split("|");

                if (parts.length !== 2) {
                  throw Error(
                    "Use Size | Price for each variant."
                  );
                }

                const label = parts[0].trim();

                const variantPrice = Number(
                  parts[1].trim()
                );

                if (
                  !label ||
                  !Number.isFinite(variantPrice) ||
                  variantPrice < 0
                ) {
                  throw Error(
                    "Invalid variant: " + line
                  );
                }

                return {
                  label,
                  price: variantPrice
                };
              });
          } catch (error) {
            showFormError(
              modalRoot.querySelector("#item-form"),
              error.message
            );

            return;
          }
        }

        const payload = {
          name,
          category,
          price,
          priceLarge,
          variants,

          description: document
            .getElementById("item-description")
            .value.trim()
            .slice(0, 500),

          comboOptions: document
            .getElementById("item-combo-options")
            .value
            .split(/\r?\n/)
            .map(value => value.trim())
            .filter(Boolean)
            .slice(0, 25),

          available:
            document.getElementById(
              "item-availability"
            ).value === "available"
        };

        const save = modalRoot.querySelector(
          'button[type="submit"]'
        );

        save.disabled = true;

        try {
          if (isEdit) {
            await updateDoc(
              doc(db, "menu", item.id),
              payload
            );
          } else {
            const maxSort = menuItems.length
              ? Math.max(
                  ...menuItems.map(
                    product => product.sortOrder || 0
                  )
                )
              : 0;

            await addDoc(
              collection(db, "menu"),
              {
                ...payload,
                sortOrder: maxSort + 1
              }
            );
          }

          modalRoot.innerHTML = "";
        } catch (error) {
          save.disabled = false;

          showFormError(
            modalRoot.querySelector("#item-form"),
            error.message
          );
        }
      }
    );
}

/* ================= SETTINGS ================= */

async function loadSettingsForm() {
  const pins = await getPins();

  document.getElementById(
    "admin-pin-input"
  ).value = pins.adminPin;

  document.getElementById(
    "staff-pin-input"
  ).value = pins.staffPin;
}

document
  .getElementById("save-pins-btn")
  .addEventListener(
    "click",
    async () => {
      const adminPin = document.getElementById(
        "admin-pin-input"
      ).value.trim();

      const staffPin = document.getElementById(
        "staff-pin-input"
      ).value.trim();

      const msg = document.getElementById(
        "settings-msg"
      );

      if (
        !/^\d{4,6}$/.test(adminPin) ||
        !/^\d{4,6}$/.test(staffPin)
      ) {
        msg.textContent =
          "PINs must be 4–6 digits.";

        msg.style.color = "var(--red)";

        return;
      }

      try {
        await setPins({
          adminPin,
          staffPin
        });

        msg.textContent = "PINs saved.";
        msg.style.color = "var(--green)";
      } catch (error) {
        msg.textContent =
          `Could not save: ${error.message}`;

        msg.style.color = "var(--red)";

        return;
      }

      setTimeout(() => {
        msg.textContent = "";
      }, 2500);
    }
  );

/* ================= BOOT ================= */

(async function init() {
  try {
    await maybeSeedMenu();

    try {
      await splitDrinkCategories();
    } catch (error) {
      console.error(
        "Drink category migration failed",
        error
      );

      showError(
        `Check Shake / Frappé categories in Menu: ${error.message}`
      );
    }

    /*
      Do not call syncNewCatalog() here.

      This prevents deleted seed products
      from being automatically restored.
    */

    await Promise.all([
      listenOrders(),
      listenMenuAdmin(),
      loadSettingsForm()
    ]);
  } catch (error) {
    console.error(
      "Admin initialization failed:",
      error
    );

    showError(
      `Unable to load admin data: ${error.message}`
    );
  }
})();

/* ================= ERROR DISPLAY ================= */

function showError(message) {
  const banner = document.getElementById(
    "connection-banner"
  );

  banner.textContent = message;

  banner.classList.remove("hidden");
}

function showFormError(form, message) {
  let element = form.querySelector(
    ".form-error"
  );

  if (!element) {
    element = document.createElement("p");

    element.className = "form-error";

    element.setAttribute(
      "role",
      "alert"
    );

    form.appendChild(element);
  }

  element.textContent = message;
}

/* ================= CONFIRMATION MODAL ================= */

async function confirmDialog(
  title,
  message,
  onConfirm
) {
  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div
        class="modal-sheet confirmation-modal"
        role="dialog"
        aria-modal="true"
        aria-label="${escapeHtml(title)}"
      >
        <h3>${escapeHtml(title)}</h3>

        <p class="modal-subtitle">
          ${escapeHtml(message)}
        </p>

        <p class="form-error" role="alert"></p>

        <div class="modal-actions">
          <button
            class="btn btn-outline"
            type="button"
            data-cancel
          >
            Cancel
          </button>

          <button
            class="btn btn-danger"
            type="button"
            data-confirm
          >
            Yes, delete
          </button>
        </div>
      </div>
    </div>
  `;

  const dialog = modalRoot.querySelector(
    ".modal-backdrop"
  );

  const close = () => {
    modalRoot.replaceChildren();
  };

  dialog
    .querySelector("[data-cancel]")
    .onclick = close;

  dialog.addEventListener(
    "click",
    event => {
      if (event.target === dialog) {
        close();
      }
    }
  );

  dialog
    .querySelector("[data-confirm]")
    .onclick = async event => {
      event.currentTarget.disabled = true;

      try {
        await onConfirm();
        close();
      } catch (error) {
        dialog
          .querySelector(".form-error")
          .textContent = error.message;

        event.currentTarget.disabled = false;
      }
    };
}

document.addEventListener(
  "keydown",
  event => {
    if (
      event.key === "Escape" &&
      modalRoot.hasChildNodes()
    ) {
      modalRoot.replaceChildren();
    }
  }
);

/* ================= FINANCE LEDGER ================= */

function openFormModal(
  title,
  fields,
  onSave
) {
  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div
        class="modal-sheet finance-modal"
        role="dialog"
        aria-modal="true"
        aria-label="${escapeHtml(title)}"
      >
        <h3>${escapeHtml(title)}</h3>

        <form id="unified-form" class="modal-form">
          ${
            fields.map(field => `
              <label class="field">
                <span class="field-label">
                  ${escapeHtml(field.label)}
                </span>

                ${
                  field.kind === "textarea"
                    ? `
                      <textarea
                        name="${field.key}"
                        rows="3"
                      >${escapeHtml(String(field.value ?? ""))}</textarea>
                    `
                    : `
                      <input
                        name="${field.key}"
                        type="${field.kind || "text"}"
                        ${
                          field.kind === "number"
                            ? 'min="0" step="0.01"'
                            : ""
                        }
                        value="${escapeHtml(String(field.value ?? ""))}"
                        ${
                          field.required === false
                            ? ""
                            : "required"
                        }
                      >
                    `
                }
              </label>
            `).join("")
          }

          <p
            class="form-error"
            id="unified-error"
            role="alert"
          ></p>

          <div class="modal-actions">
            <button
              type="button"
              class="btn btn-outline"
              id="unified-cancel"
            >
              Cancel
            </button>

            <button
              type="submit"
              class="btn btn-primary"
              id="unified-save"
            >
              Save
            </button>
          </div>
        </form>
      </div>
    </div>
  `;

  const form = modalRoot.querySelector(
    "#unified-form"
  );

  const close = () => {
    modalRoot.replaceChildren();
  };

  modalRoot
    .querySelector("#unified-cancel")
    .onclick = close;

  modalRoot
    .querySelector(".modal-backdrop")
    .onclick = event => {
      if (
        event.target.classList.contains(
          "modal-backdrop"
        )
      ) {
        close();
      }
    };

  form.addEventListener(
    "submit",
    async event => {
      event.preventDefault();

      const values = Object.fromEntries(
        new FormData(form).entries()
      );

      const save = form.querySelector(
        "#unified-save"
      );

      save.disabled = true;
      save.textContent = "Saving…";

      try {
        await onSave(values);
        close();
      } catch (error) {
        form.querySelector(
          "#unified-error"
        ).textContent = error.message;

        save.disabled = false;
        save.textContent = "Try again";
      }
    }
  );
}

/* ================= EXPENSES / CASH EDITOR ================= */

function financeEditor(type, entry = null) {
  const label =
    type === "expenses"
      ? "Expense"
      : "Cash on Hand";

  openFormModal(
    `${entry ? "Edit" : "Add"} ${label}`,

    [
      {
        key: "description",
        label: "Description",
        value: entry?.description || ""
      },

      {
        key: "amount",
        label: "Amount (₱)",
        kind: "number",
        value: entry?.amount ?? ""
      }
    ],

    async values => {
      const amount = Number(values.amount);

      if (
        !values.description.trim() ||
        !Number.isFinite(amount) ||
        amount < 0
      ) {
        throw Error(
          "Enter a description and valid amount."
        );
      }

      const data = {
        description: values.description.trim(),
        amount,
        updatedAt: serverTimestamp()
      };

      if (entry) {
        await updateDoc(
          doc(db, type, entry.id),
          data
        );
      } else {
        await addDoc(
          collection(db, type),
          {
            ...data,
            dayKey: selectedFinanceDay(),
            createdAt: serverTimestamp()
          }
        );
      }
    }
  );
}

/* ================= FINANCE DATE HELPERS ================= */

function financeDay(entry) {
  return (
    entry.dayKey ||
    (
      entry.createdAt?.toDate
        ? dayKey(entry.createdAt.toDate())
        : ""
    )
  );
}

function selectedFinanceDay() {
  return (
    document.getElementById("finance-date").value ||
    dayKey()
  );
}

function financeForDay(type) {
  return financeData[type].filter(
    entry =>
      financeDay(entry) === selectedFinanceDay()
  );
}

/* ================= GCash ORDER OPTIONS ================= */

function gcashOrderOptions(day) {
  return allOrders
    .filter(order => orderDay(order) === day)
    .sort(
      (a, b) =>
        Number(a.orderNumber || 0) -
        Number(b.orderNumber || 0)
    );
}

/*
  The styled GCash add/edit modal is handled by
  js/gcash-multi.js, which is loaded separately
  in admin.html.

  Avoid attaching a second direct click handler here.
*/

/* ================= FINANCE TABLES ================= */

const FINANCE_ROWS_PER_TABLE = 5;

const financePages = {
  expenses: 1,
  cashEntries: 1,
  gcashPayments: 1
};

function renderFinance() {
  const expenses = financeForDay("expenses");

  const cash = financeForDay("cashEntries");

  const gcash = financeForDay("gcashPayments");

  const sum = rows => {
    return rows.reduce(
      (amount, row) => {
        return amount + Number(row.amount || 0);
      },
      0
    );
  };

  document.getElementById(
    "finance-expenses-total"
  ).textContent = peso(sum(expenses));

  document.getElementById(
    "finance-cash-total"
  ).textContent = peso(sum(cash));

  document.getElementById(
    "finance-gcash-total"
  ).textContent = peso(sum(gcash));

  const root = document.getElementById(
    "combined-finance-list"
  );

  root.replaceChildren();

  for (const [
    type,
    title,
    entries
  ] of [
    [
      "expenses",
      "Expenses",
      expenses
    ],

    [
      "gcashPayments",
      "GCash Payments",
      gcash
    ],

    [
      "cashEntries",
      "Cash on Hand",
      cash
    ]
  ]) {
    const sorted = [...entries].sort(
      (a, b) =>
        Number(b.createdAt?.seconds || 0) -
        Number(a.createdAt?.seconds || 0)
    );

    const pages = Math.max(
      1,
      Math.ceil(
        sorted.length / FINANCE_ROWS_PER_TABLE
      )
    );

    financePages[type] = Math.min(
      Math.max(1, financePages[type]),
      pages
    );

    const start =
      (financePages[type] - 1) *
      FINANCE_ROWS_PER_TABLE;

    const currentRows = sorted.slice(
      start,
      start + FINANCE_ROWS_PER_TABLE
    );

    const section = document.createElement(
      "section"
    );

    section.className =
      "card finance-separated-section";

    const heading = document.createElement("h3");

    heading.textContent =
      `${title} — ${peso(sum(entries))}`;

    section.appendChild(heading);

    const wrap = document.createElement("div");

    wrap.className = "table-scroll-wrap";

    const table = document.createElement("table");

    table.className = "data-table";

    table.innerHTML = `
      <thead>
        <tr>
          <th>
            ${type === "gcashPayments" ? "Order #" : "Date"}
          </th>

          <th>Description</th>
          <th>Amount</th>
          <th>Actions</th>
        </tr>
      </thead>
    `;

    const tbody = document.createElement("tbody");

    currentRows.forEach(entry => {
      const tr = document.createElement("tr");

      const labels = [
        type === "gcashPayments"
          ? `#${entry.orderNumber ?? "—"}`
          : financeDay(entry),

        entry.description || "—",

        peso(entry.amount)
      ];

      labels.forEach(label => {
        const td = document.createElement("td");

        td.textContent = label;

        tr.appendChild(td);
      });

      const actions = document.createElement("td");

      actions.className =
        "finance-table-actions";

      const edit = document.createElement("button");

      edit.type = "button";

      edit.className =
        "btn btn-sm btn-outline";

      edit.textContent = "Edit";

      /*
        GCash edit is delegated to gcash-multi.js.
        Expenses and Cash entries use financeEditor().
      */

      if (type !== "gcashPayments") {
        edit.onclick = () => {
          financeEditor(type, entry);
        };
      }

      const del = document.createElement("button");

      del.type = "button";

      del.className =
        "btn btn-sm btn-outline";

      del.textContent = "Delete";

      del.onclick = () => {
        openFormModal(
          "Delete entry",

          [
            {
              key: "confirmation",

              label:
                `Type DELETE to remove ${entry.description}`
            }
          ],

          async values => {
            if (
              values.confirmation !== "DELETE"
            ) {
              throw Error(
                "Type DELETE to confirm."
              );
            }

            if (type === "gcashPayments") {
              await runTransaction(
                db,
                async tx => {
                  const paymentRef = doc(
                    db,
                    "gcashPayments",
                    entry.id
                  );

                  const orderRef = doc(
                    db,
                    "orders",
                    entry.orderId
                  );

                  const [
                    paymentSnap,
                    orderSnap
                  ] = await Promise.all([
                    tx.get(paymentRef),
                    tx.get(orderRef)
                  ]);

                  if (!paymentSnap.exists()) {
                    throw Error(
                      "Payment was already removed."
                    );
                  }

                  tx.delete(paymentRef);

                  if (orderSnap.exists()) {
                    tx.update(
                      orderRef,
                      {
                        paymentMethod: "Cash"
                      }
                    );
                  }
                }
              );
            } else {
              await deleteDoc(
                doc(
                  db,
                  type,
                  entry.id
                )
              );
            }
          }
        );
      };

      actions.append(edit, del);

      tr.appendChild(actions);

      tbody.appendChild(tr);
    });

    if (!currentRows.length) {
      const tr = document.createElement("tr");

      const td = document.createElement("td");

      td.colSpan = 4;

      td.textContent =
        `No ${title.toLowerCase()} for this day.`;

      tr.appendChild(td);

      tbody.appendChild(tr);
    }

    table.appendChild(tbody);

    wrap.appendChild(table);

    section.appendChild(wrap);

    const pager = document.createElement("div");

    pager.className = "table-pagination";

    const label = document.createElement("span");

    label.textContent =
      `Page ${financePages[type]} of ${pages} (${entries.length} records)`;

    const prev = document.createElement("button");

    const next = document.createElement("button");

    for (const button of [prev, next]) {
      button.type = "button";

      button.className =
        "btn btn-sm btn-outline";
    }

    prev.textContent = "Prev";
    next.textContent = "Next";

    prev.disabled = financePages[type] <= 1;

    next.disabled = financePages[type] >= pages;

    prev.onclick = () => {
      financePages[type]--;

      renderFinance();
    };

    next.onclick = () => {
      financePages[type]++;

      renderFinance();
    };

    pager.append(label, prev, next);

    section.appendChild(pager);

    root.appendChild(section);
  }
}

/* ================= FINANCE INITIALIZATION ================= */

document.getElementById(
  "finance-date"
).value = dayKey();

document.getElementById(
  "finance-date"
).onchange = renderFinance;

document.getElementById(
  "finance-today"
).onclick = () => {
  document.getElementById(
    "finance-date"
  ).value = dayKey();

  renderFinance();
};

document.getElementById(
  "print-finances"
).onclick = async () => {
  try {
    await printFinanceReport(
      selectedFinanceDay(),

      financeForDay("expenses"),

      financeForDay("cashEntries"),

      financeForDay("gcashPayments")
    );
  } catch (error) {
    showError(
      `Finance printing failed: ${error.message}`
    );
  }
};

/*
  GCash add button is handled by gcash-multi.js.
  Do not attach another onclick handler here.
*/

document
  .querySelectorAll("[data-finance-add]")
  .forEach(button => {
    button.onclick = () => {
      financeEditor(
        button.dataset.financeAdd
      );
    };
  });

authReady
  .then(() => {
    [
      "expenses",
      "cashEntries",
      "gcashPayments"
    ].forEach(type => {
      onSnapshot(
        collection(db, type),

        snap => {
          financeData[type] = snap.docs.map(
            d => ({
              id: d.id,
              ...d.data()
            })
          );

          renderFinance();
        },

        error => {
          showError(
            `Unable to load ${type}: ${error.message}`
          );
        }
      );
    });
  })
  .catch(console.error);

/* ================= PHILIPPINE DAY REFRESH ================= */

let lastDate = dayKey();

setInterval(() => {
  const today = dayKey();

  if (today === lastDate) {
    return;
  }

  if (
    document.getElementById("finance-date").value ===
    lastDate
  ) {
    document.getElementById(
      "finance-date"
    ).value = today;
  }

  lastDate = today;

  renderDashboard();
  renderFinance();
}, 60000);

/* ================= ADMIN ENHANCEMENT STYLES ================= */

const adminEnhanceStyles =
  document.createElement("style");

adminEnhanceStyles.textContent = `
  @media screen {
    .edit-item-discount {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
      margin: 9px 0;
      padding: 9px;
      background: #fff1f7;
      border-radius: 9px;
    }

    .edit-item-discount select {
      max-width: 150px;
      min-height: 35px;
    }

    .menu-availability-select {
      padding: 6px;
      border: 1px solid #d9c8bc;
      border-radius: 8px;
      min-width: 125px;
      background: #fff;
    }

    .finance-separated-section {
      margin-top: 16px;
      padding: 15px;
      overflow: hidden;
    }

    .finance-separated-section h3 {
      margin: 0 0 10px;
    }

    .finance-table-actions {
      white-space: nowrap;
    }

    .finance-table-actions .btn + .btn {
      margin-left: 6px;
    }

    .finance-separated-section .table-pagination {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 10px;
    }
  }
`;

document.head.append(adminEnhanceStyles);
