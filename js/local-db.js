const P = "chillax:";
const read = c => JSON.parse(localStorage.getItem(P + c) || "{}");
const listeners = new Set();
const notify = c => listeners.forEach(l => l.c === c && queueMicrotask(l.fire));
globalThis.addEventListener?.("storage", e => e.key?.startsWith(P) && notify(e.key.slice(P.length)));

class Timestamp {
  constructor(ms) { this.seconds = Math.floor(ms / 1000); this.nanoseconds = (ms % 1000) * 1e6; }
  toMillis() { return this.seconds * 1000 + this.nanoseconds / 1e6; }
  toDate() { return new Date(this.toMillis()); }
}

export function encode(v) {
  if (v?.__op === "now") return { __t: Date.now() };
  if (v instanceof Date) return { __t: v.getTime() };
  if (v?.toDate) return { __t: v.toDate().getTime() };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x?.__op !== "del").map(([k, x]) => [k, encode(x)]));
  return v;
}
function decode(v) {
  if (v && typeof v === "object") {
    if ("__t" in v) return new Timestamp(v.__t);
    if (Array.isArray(v)) return v.map(decode);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
  }
  return v;
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
export const initializeApp = () => ({});
export const initializeFirestore = () => ({});
export const getFirestore = () => ({});
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const getAuth = () => ({ currentUser: { uid: "local" } });
export const signInAnonymously = async () => ({ user: { uid: "local" } });
export const onAuthStateChanged = (auth, next) => { queueMicrotask(() => next({ uid: "local" })); return () => {}; };

export const collection = (db, c) => ({ type: "col", c, cs: [] });
export function doc(a, ...parts) {
  const [c, id] = a.type === "col" ? [a.c, parts[0] || newId()] : parts;
  return { type: "doc", c, id, path: `${c}/${id}` };
}
export const query = (col, ...cs) => ({ ...col, cs: [...col.cs, ...cs] });
export const where = (field, op, value) => ({ field, op, value });
export const orderBy = (field, dir = "asc") => ({ order: field, dir });
export const serverTimestamp = () => ({ __op: "now" });
export const deleteField = () => ({ __op: "del" });

const snap = (c, id, raw) => ({
  id, ref: { type: "doc", c, id, path: `${c}/${id}` },
  exists: () => raw !== undefined,
  data: () => raw === undefined ? undefined : decode(raw),
  get: f => decode(raw?.[f]),
});

const plain = v => v?.__t ?? v?.toMillis?.() ?? (v instanceof Date ? v.getTime() : v);
const tests = {
  "==": (a, b) => a === b, "!=": (a, b) => a !== b, ">": (a, b) => a > b, ">=": (a, b) => a >= b,
  "<": (a, b) => a < b, "<=": (a, b) => a <= b, in: (a, b) => b.includes(a),
};

function result(t) {
  const all = read(t.c);
  if (t.type === "doc") return snap(t.c, t.id, all[t.id]);
  let rows = Object.entries(all);
  for (const q of t.cs) {
    if (q.op) rows = rows.filter(([, d]) => tests[q.op](plain(d[q.field]), plain(q.value)));
    if (q.order) rows.sort(([, a], [, b]) => {
      const x = plain(a[q.order]) ?? 0, y = plain(b[q.order]) ?? 0;
      return (x > y ? 1 : x < y ? -1 : 0) * (q.dir === "desc" ? -1 : 1);
    });
  }
  const docs = rows.map(([id, d]) => snap(t.c, id, d));
  return { docs, size: docs.length, empty: !docs.length, forEach: f => docs.forEach(f),
    docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } };
}

export const getDoc = async ref => result(ref);
export const getDocs = async q => result(q);

export function onSnapshot(target, ...args) {
  const functions = args.filter(a => typeof a === "function");
  const next = functions[0] || args.find(a => a?.next)?.next;
  const fail = functions[1] || console.error;
  const l = { c: target.c, fire: () => {
    if (!listeners.has(l)) return;
    try { next(result(target)); } catch (e) { fail(e); }
  } };
  listeners.add(l);
  queueMicrotask(l.fire);
  return () => listeners.delete(l);
}

function merge(old = {}, data) {
  const out = { ...old };
  for (const [k, v] of Object.entries(data)) {
    if (v?.__op === "del") delete out[k];
    else if (v && Object.getPrototypeOf(v) === Object.prototype && !v.__op) out[k] = merge(out[k], v);
    else out[k] = encode(v);
  }
  return out;
}

function commit(ops) {
  const changed = {};
  for (const { type, ref, data, options } of ops) {
    const all = changed[ref.c] ||= read(ref.c);
    if (type === "delete") delete all[ref.id];
    else if (type === "set") all[ref.id] = options?.merge ? merge(all[ref.id], data) : encode(data);
    else {
      if (!all[ref.id]) throw new Error("Document not found: " + ref.path);
      for (const [key, value] of Object.entries(data)) {
        const path = key.split("."), last = path.pop();
        const target = path.reduce((o, p) => o[p] ||= {}, all[ref.id]);
        if (value?.__op === "del") delete target[last];
        else target[last] = encode(value);
      }
    }
  }
  /* A deleted last order frees its order number. */
  const days = ops.filter(o => o.type === "delete" && o.ref.c === "orders")
    .map(o => JSON.parse(localStorage.getItem(P + "orders") || "{}")[o.ref.id]?.dayKey).filter(Boolean);
  for (const day of days) {
    const counters = changed.counters ||= read("counters");
    const value = Math.max(0, ...Object.values(changed.orders).filter(o => o.dayKey === day).map(o => Number(o.orderNumber) || 0));
    counters[`orderNumber-${day}`] = { value, dayKey: day };
  }
  for (const [c, all] of Object.entries(changed)) {
    localStorage.setItem(P + c, JSON.stringify(all));
    notify(c);
  }
}

function batch() {
  const ops = [];
  const api = {
    ops,
    set: (ref, data, options) => { ops.push({ type: "set", ref, data, options }); return api; },
    update: (ref, data) => { ops.push({ type: "update", ref, data }); return api; },
    delete: ref => { ops.push({ type: "delete", ref }); return api; },
  };
  return api;
}

export const writeBatch = () => { const b = batch(); b.commit = async () => commit(b.ops); return b; };
export const setDoc = async (ref, data, options) => commit([{ type: "set", ref, data, options }]);
export const updateDoc = async (ref, data) => commit([{ type: "update", ref, data }]);
export const deleteDoc = async ref => commit([{ type: "delete", ref }]);
export const addDoc = async (col, data) => { const ref = doc(col); await setDoc(ref, data); return ref; };

export function runTransaction(db, work) {
  const run = async () => {
    const tx = batch();
    tx.get = async ref => result(ref);
    const value = await work(tx);
    commit(tx.ops);
    return value;
  };
  return globalThis.navigator?.locks ? navigator.locks.request("chillax-db", run) : run();
}
