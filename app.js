// app.js — RVU Tracker UI
import * as C from "./core.js";
import * as FX from "./fx.js";
import * as OCR from "./inbox-ocr.js";

/* ================================================================ storage */
const K = { state: "rvu.state.v1", hist: "rvu.hist.v1", sync: "rvu.sync.v1", ui: "rvu.ui.v1", pomo: "rvu.pomo.v1", etag: "rvu.etag.v1" };
const load = (k, fb = null) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch { return fb; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast("Couldn't save on this device: " + e.message); } };

const todayStr = () => C.ymd(new Date());
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60; };
const FIRST_LIVE_DAY = "2026-10-17"; // day after the last imported spreadsheet day

let state = load(K.state) || C.emptyState(FIRST_LIVE_DAY);
state.settings = { ...C.defaultSettings(state.settings?.startDate || FIRST_LIVE_DAY), ...state.settings };
C.withDefaultRates(state.settings);
let hist = load(K.hist, { days: {} });
let sync = { owner: "ShawnJSpencer", repo: "RVU-tracker-data", token: "", lastSync: 0, status: "idle", message: "", ...load(K.sync, {}) };
let ui = { page: "calendar", view: "day", date: todayStr(), ...load(K.ui, {}) };
ui.date = todayStr(); // always open on today
let range = { start: state.settings.dayStart, end: state.settings.dayEnd };

const persist = () => save(K.state, state);
// Privacy blur (per device, never synced): hides every dollar amount and money word.
// Clinic hours (Mon–Fri 8 AM–5 PM): blurred by default; double-tapping the RVU logo peeks for a few seconds.
// Outside clinic hours: clear by default; double-tap toggles the blur until clinic hours start again.
const PEEK_MS = 6000;
const clinicHours = (d = new Date()) => { const w = d.getDay(), m = d.getHours() * 60 + d.getMinutes(); return w >= 1 && w <= 5 && m >= 480 && m < 1020; };
let peekUntil = 0, offHoursBlur = false, wasClinic = clinicHours(), privacy = wasClinic;
const applyPrivacy = () => { document.documentElement.classList.toggle("privacy", privacy); FX.setPrivacy?.(privacy); };
function checkPrivacy() {
  const clinic = clinicHours();
  if (clinic !== wasClinic) { wasClinic = clinic; offHoursBlur = false; peekUntil = 0; }
  const want = clinic ? Date.now() >= peekUntil : offHoursBlur;
  if (want !== privacy) { privacy = want; applyPrivacy(); }
}
setInterval(checkPrivacy, 1000);
let lastBrandTap = 0, lastBrandEvent = 0, brandBlockUntil = 0;
const persistUi = () => save(K.ui, { page: ui.page, view: ui.view, zoom: ui.zoom });
/* calendar zoom (pinch on phone/iPad, pinch or Ctrl+scroll on a trackpad, + / − keys) */
const ZMIN = 0.3, ZMAX = 3;
const zoomFor = (v = ui.view) => (ui.zoom && ui.zoom[v]) || 1;
const clampZoom = (z) => Math.min(ZMAX, Math.max(ZMIN, z));
// Smallest zoom where the hours currently shown still fill the screen (don't zoom out past them).
function minZoomFor(base) {
  const sc = $(".tl-scroll");
  if (!sc || !base) return ZMIN;
  let avail = sc.clientHeight;
  for (const h of sc.querySelectorAll(".pull-hint")) avail -= h.offsetHeight;
  return Math.max(0.05, avail / ((range.end - range.start) * base));
}
let pinchState = null, pinchEndedAt = 0;
const swipe = { active: false, axis: null, x0: 0, y0: 0, t0: 0, dx: 0, el: null }; // left/right swipe between days

/* ================================================================ utils */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => (n == null ? "—" : n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }));
const r2 = (n) => (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
const r1 = (n) => (Math.round(n * 10) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 });
const snap = (m, step = 15) => Math.round(m / step) * step;
const uid = (date) => `${date}~u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const isHistDate = (d) => d < state.settings.startDate;
const dateLong = (d) => C.parseYmd(d).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const dateShort = (d) => C.parseYmd(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const timeOfMs = (ms) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase().replace(" ", "");
const slotEndMs = (date, s) => { const d = C.parseYmd(date); d.setHours(0, 0, 0, 0); return d.getTime() + (s.start + s.dur) * 60000; };
let toastTimer;
function toast(msg, ms = 2400) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), ms); }
function buzz(p) { try { navigator.vibrate?.(p); } catch { /* iOS */ } }

/* ================================================================ data mutations */
function dayRec(date) { return (state.days[date] ||= { slots: {} }); }
function getSlot(date, id) {
  if (isHistDate(date)) { const s = state.days[date]?.slots?.[id]; return s && !s.deleted ? { ...s, id } : null; }
  return C.resolveDay(state, date).find((s) => s.id === id) || null;
}
function putSlot(date, slot) {
  const { gen, ...rest } = slot;
  void gen;
  dayRec(date).slots[slot.id] = { ...rest, updatedAt: Date.now() };
  changed();
}
function removeSlot(date, id) { dayRec(date).slots[id] = { deleted: true, updatedAt: Date.now() }; changed(); }
function setDayOff(date, off, label = "") {
  const d = dayRec(date);
  d.off = off; d.offAt = Date.now();
  if (off) d.offLabel = label || "Day off"; else delete d.offLabel;
}
function changed() { persist(); scheduleSync(); }

// Freeze past days so later template edits never rewrite history.
function freezePast() {
  const t = todayStr();
  let d = state.settings.startDate, n = 0;
  while (d < t && n < 4000) {
    const day = state.days[d];
    if (!day?.frozen) {
      const gen = C.generateDay(d, state.settings);
      if (gen.length || day) {
        const rec = dayRec(d);
        for (const g of gen) if (!rec.slots[g.id]) { const { gen: _g, ...rest } = g; void _g; rec.slots[g.id] = { ...rest, updatedAt: 1 }; }
        rec.frozen = true;
      }
    }
    d = C.addDays(d, 1); n++;
  }
}

/* ================================================================ stats helpers */
const stats = (date) => C.dayStats(state, hist.days, date, Date.now());
// Every note still to write, on any day up to today (imported history included), and the oldest such day.
function allOpenNotes() {
  const today = todayStr(); let n = 0, oldest = null;
  const start = state.settings.startDate;
  // imported days before the app took over, then every day since (template days included)
  const dates = [...new Set([...Object.keys(hist.days || {}), ...Object.keys(state.days || {})])].filter((d) => d < start).sort();
  for (let d = start; d <= today; d = C.addDays(d, 1)) dates.push(d);
  for (const d of dates) {
    const p = stats(d).pending || 0;
    if (p) { n += p; oldest ??= d; }
  }
  return { n, oldest };
}
function updateOpenBadge(open = allOpenNotes()) {
  setDamage(open.n);
  const b = $("#openBadge"); if (!b) return;
  b.hidden = !open.n; b.textContent = open.n > 99 ? "99+" : String(open.n);
}
function streakInfo() { return computeStreaks(); }

/* ================================================================ theme */
const THEMES = {
  "blue-mountain": { name: "Blue Mountain", colors: ["#16537e", "#448cc2", "#81b669", "#b6d7a8", "#fce5cd"] },
  "bluey-heeler": { name: "Bluey Heeler", colors: ["#88cafc", "#2276c4", "#f5a15a", "#ffd166", "#8cc152"] },
  "tropical-keys": { name: "Tropical Keys", colors: ["#d4973b", "#48cb98", "#51ebd5", "#f1df68", "#a03f6d"] },
  "minty-mountain": { name: "Minty Mountain", colors: ["#a0f9f3", "#55e4c0", "#40a792", "#4b7669", "#495269"] },
  daywater: { name: "Daywater", colors: ["#074342", "#39795c", "#d1aa6e", "#734036", "#471f21"] },
  spring: { name: "Spring", colors: ["#226b71", "#588c73", "#d9a450", "#f2e394", "#ead7b2"] },
  "ih-no-c": { name: "IH no C", colors: ["#110057", "#FFFFFF", "#4A00E2", "#FF5D55", "#7CAFD0", "#FF0044"] },
};
function applyTheme() {
  const t = THEMES[state.settings.theme] ? state.settings.theme : "blue-mountain";
  document.documentElement.dataset.theme = t;
  const cs = getComputedStyle(document.documentElement);
  $('meta[name="theme-color"]').content = cs.getPropertyValue("--surface").trim() || "#16537e";
  FX.setPalette([...THEMES[t].colors.filter((c) => c.toLowerCase() !== "#ffffff"), "#ffd34d", "#ffffff"]);
}

/* ================================================================ routing & header */
const inboxOn = () => !!state.settings.showInbox;
function go(page) { closeCountPop(); if (page === "inbox" && !inboxOn()) page = "calendar"; ui.page = page; persistUi(); closeSheet(); render(); }
function nav(dir) {
  if (dir === "today") { ui.date = todayStr(); render(); scrollToNow(); return; }
  const n = Number(dir), d = C.parseYmd(ui.date);
  const v = ui.page === "hours" ? "week" : ui.view;
  if (v === "day") d.setDate(d.getDate() + n);
  else if (v === "week") d.setDate(d.getDate() + 7 * n);
  else if (v === "month") { d.setDate(1); d.setMonth(d.getMonth() + n); }
  else d.setFullYear(d.getFullYear() + n);
  ui.date = C.ymd(d);
  render();
}
function headerTitle() {
  const d = C.parseYmd(ui.date);
  const v = ui.page === "hours" ? "week" : ui.view;
  if (v === "day") return dateShort(ui.date) + (ui.date === todayStr() ? " · Today" : "");
  if (v === "week") {
    const s = C.parseYmd(C.weekStart(ui.date)), e = C.parseYmd(C.addDays(C.weekStart(ui.date), 6));
    const f = (x, y) => x.toLocaleDateString("en-US", y);
    return s.getMonth() === e.getMonth() ? `${f(s, { month: "short", day: "numeric" })}–${e.getDate()}, ${e.getFullYear()}` : `${f(s, { month: "short", day: "numeric" })} – ${f(e, { month: "short", day: "numeric" })}`;
  }
  if (v === "month") return `${C.MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
  return String(d.getFullYear());
}

function render() {
  applyTheme();
  const cal = ui.page === "calendar";
  $("#viewSeg").hidden = !cal;
  $(".nav-date").style.visibility = cal || ui.page === "hours" ? "visible" : "hidden";
  $("#dateTitle").textContent = headerTitle();
  $$("#viewSeg button").forEach((b) => b.classList.toggle("on", b.dataset.view === ui.view));
  $$("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.go === ui.page));
  { // keep the active tab visible when the bottom bar scrolls sideways (iPhone)
    const tabs = $("#tabs"), on = $("#tabs .on");
    if (on && tabs.scrollWidth > tabs.clientWidth + 2) {
      const l = on.offsetLeft, r = l + on.offsetWidth;
      if (l < tabs.scrollLeft) tabs.scrollTo({ left: l, behavior: "smooth" });
      else if (r > tabs.scrollLeft + tabs.clientWidth) tabs.scrollTo({ left: r - tabs.clientWidth, behavior: "smooth" });
    }
  }
  if (ui.page === "inbox" && !inboxOn()) ui.page = "calendar";
  $$('[data-go="inbox"]').forEach((b) => (b.hidden = !inboxOn()));
  updateInboxBadge(); updateCmeBadge();
  renderDaybar();
  const main = $("#main");
  const keepScroll = main.querySelector(".tl-scroll")?.scrollTop;
  if (cal) {
    if (ui.view === "day") main.innerHTML = isHistDate(ui.date) ? renderHistDay(ui.date) : renderTimeline([ui.date]);
    else if (ui.view === "week") main.innerHTML = renderTimeline(Array.from({ length: 7 }, (_, i) => C.addDays(C.weekStart(ui.date), i)));
    else if (ui.view === "month") main.innerHTML = renderMonth();
    else main.innerHTML = renderYear();
    if (ui.view === "day" || ui.view === "week") bindTimeline(keepScroll);
  } else if (ui.page === "hours") main.innerHTML = renderHours();
  else if (ui.page === "reports") { main.innerHTML = renderReports(); }
  else if (ui.page === "insights") main.innerHTML = renderInsights();
  else if (ui.page === "settings") main.innerHTML = renderSettings();
  else if (ui.page === "inbox") main.innerHTML = renderInbox();
  else if (ui.page === "cme") main.innerHTML = renderCme();
  updateSyncDot();
}

/* ================================================================ day bar */
function renderDaybar() {
  const bar = $("#daybar");
  if (!bar.dataset.popBound) { bar.dataset.popBound = "1"; bar.addEventListener("scroll", closeCountPop, { passive: true }); }
  if (ui.page !== "calendar") { bar.hidden = true; updateOpenBadge(); return; }
  bar.hidden = false;
  let dates;
  if (ui.view === "day") dates = [ui.date];
  else if (ui.view === "week") dates = Array.from({ length: 7 }, (_, i) => C.addDays(C.weekStart(ui.date), i));
  else if (ui.view === "month") { const y = C.yearOf(ui.date), m = C.monthOf(ui.date); dates = Array.from({ length: C.daysInMonth(y, m) }, (_, i) => `${y}-${C.pad(m)}-${C.pad(i + 1)}`); }
  else { const y = C.yearOf(ui.date); dates = []; for (let d = `${y}-01-01`; d <= `${y}-12-31`; d = C.addDays(d, 1)) dates.push(d); }
  let seen = 0, billed = 0, rvu = 0, money$ = 0, hasRate = false, overdue = 0;
  for (const d of dates) {
    const s = stats(d);
    seen += ui.view === "day" ? s.expected : s.seen; billed += s.billed; rvu += s.rvu; overdue += s.overdue || 0;
    const rate = C.dollarRate(state.settings, C.yearOf(d));
    if (rate != null) { money$ += s.rvu * rate; hasRate = true; }
  }
  const st = streakInfo();
  const allDone = seen > 0 && billed >= seen;
  const open = allOpenNotes(); updateOpenBadge(open);
  let html = `
    <button class="stat open-all ${open.n ? "" : "done"}" ${open.oldest ? `data-openjump="${open.oldest}"` : ""} title="${open.n ? "Notes still to write, all days — tap to go to the oldest" : "No notes left to write"}"><b>📝 ${open.n}</b><small>${open.n ? "to do, all days" : "all caught up ✓"}</small></button>
    ${(() => { const p = cxPending(); return p.n ? `<button class="stat cx-stat-chip ${p.overdue ? "hot" : ""}" data-cxjump="1" title="CME expenses to submit"><b>🧾 ${p.n}</b><small>${p.overdue ? `${p.overdue} overdue` : "to submit"}</small></button>` : ""; })()}
    <div class="stat ${allDone ? "done" : ""} ${overdue ? "hot" : ""}"><b>${billed}/${seen}</b><small>notes${allDone ? " ✓" : ""}</small></div>
    ${overdue ? `<div class="stat hot"><b>${overdue}</b><small>waiting</small></div>` : ""}
    <div class="stat"><b>${r2(rvu)}</b><small>RVU</small></div>
    <div class="stat money"><b>${hasRate ? money(money$) : "—"}</b><small>earned</small></div>
    <div class="stat"><b>🔥${st.closer.current}</b><small>day streak</small></div>`;
  if (ui.view === "day" && !isHistDate(ui.date)) {
    // the three most common Epic folders, live from the Inbox (only on today's page)
    if (ui.date === todayStr() && inboxOn()) html += `
      <button class="counter" data-count="msg" title="Pt Advice Request">💬 <b>${ibGet("msg").total}</b></button>
      <button class="counter" data-count="rx" title="Rx Request">💊 <b>${ibGet("rx").total}</b></button>
      <button class="counter" data-count="call" title="Patient Calls">📞 <b>${ibGet("call").total}</b></button>`;
    html += `<button class="counter" data-daymenu="1" title="Day options">⋯</button>`;
  }
  bar.innerHTML = html;
}
/* ---------------------------------------------------------------- Epic In Basket */
// state.inbox.cats[key] = { total, new, updatedAt } is the live inbox. Each day's arrivals/clears are
// logged in state.counters[date] as `${key}In` / `${key}Done` (plus `${key}` = latest total) for the Habits tab.
const INBOX = C.INBOX_CATS;
const CAT = Object.fromEntries(INBOX.map((c) => [c.key, c]));
const inbox = () => (state.inbox ||= { cats: {}, lastImport: 0 });
const ibGet = (k) => { const c = inbox().cats[k]; return { total: c?.total || 0 }; };
const ibTotal = () => INBOX.reduce((t, c) => t + ibGet(c.key).total, 0);
function ibSet(k, total, now = Date.now()) {
  const prev = ibGet(k);
  total = Math.max(0, Math.round(total) || 0);
  if (total === prev.total) return 0;
  inbox().cats[k] = { total, updatedAt: now };
  const day = (state.counters[todayStr()] ||= {});
  if (total > prev.total) day[k + "In"] = (day[k + "In"] || 0) + (total - prev.total);
  if (total < prev.total) day[k + "Done"] = (day[k + "Done"] || 0) + (prev.total - total);
  day[k] = total; day.updatedAt = now;
  return prev.total - total; // how many were cleared
}
function updateInboxBadge() {
  const b = $("#ibBadge"); if (!b) return;
  const n = ibTotal(); b.hidden = !n || !inboxOn(); b.textContent = n > 99 ? "99+" : String(n);
}
// After any inbox change: save, refresh what's on screen, and celebrate clears.
function afterInboxChange(cleared, x = innerWidth / 2, y = innerHeight / 2, folderKey = null) {
  changed(); renderDaybar(); updateInboxBadge();
  if (ui.page === "inbox") render();
  if (cleared > 0) {
    if (ibTotal() === 0) setTimeout(() => FX.celebrateDay(), 150);          // inbox zero!
    else if (folderKey && ibGet(folderKey).total === 0) FX.celebrateNote(x, y); // folder emptied
    else FX.celebrateTiny(x, y);
  }
}
// + = one came in, − = one handled.
function bumpCounter(key, delta) {
  const cur = ibGet(key);
  if (delta < 0 && cur.total <= 0) return false;
  ibSet(key, cur.total + (delta > 0 ? 1 : -1));
  const el = $(`[data-count="${key}"]`); el?.classList.add("bump");
  buzz(10);
  return true;
}
const COUNT_NAMES = Object.fromEntries(INBOX.map((c) => [c.key, c.name]));
let countPopTimer;
function closeCountPop() { $(".count-pop")?.remove(); $$(".counter.open").forEach((b) => b.classList.remove("open")); clearTimeout(countPopTimer); }
function openCountPop(key) {
  const already = $(`.count-pop[data-for="${key}"]`);
  closeCountPop();
  if (already) return;
  const btn = $(`[data-count="${key}"]`); if (!btn) return;
  btn.classList.add("open");
  const pop = document.createElement("div");
  pop.className = "count-pop"; pop.dataset.for = key;
  const val = () => ibGet(key).total;
  pop.innerHTML = `<button class="minus" aria-label="Handled one">−</button><b>${val()}</b><button class="plus" aria-label="Add one">+</button><small>${COUNT_NAMES[key]}</small>`;
  document.body.appendChild(pop);
  const place = () => {
    const r = btn.getBoundingClientRect(), w = pop.offsetWidth;
    const left = Math.min(innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2));
    pop.style.left = `${left}px`; pop.style.top = `${r.bottom + 10}px`;
    pop.style.setProperty("--arrow", `${r.left + r.width / 2 - left}px`);
  };
  place();
  const refresh = () => { $("b", pop).textContent = val(); const b2 = $(`[data-count="${key}"]`); b2?.classList.add("open"); };
  const keepOpen = () => { clearTimeout(countPopTimer); countPopTimer = setTimeout(closeCountPop, 5000); };
  $(".plus", pop).onclick = (e) => { e.stopPropagation(); bumpCounter(key, 1); afterInboxChange(0); refresh(); keepOpen(); };
  $(".minus", pop).onclick = (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    if (bumpCounter(key, -1)) afterInboxChange(1, r.left + r.width / 2, r.top + r.height / 2);
    else toast(`Nothing in ${COUNT_NAMES[key]}`, 1200);
    refresh(); keepOpen();
  };
  keepOpen();
}

/* ================================================================ timeline (day / week) */
function layoutLanes(slots) {
  // assign each slot a lane within its overlap cluster
  const out = new Map(); let cluster = [], clusterEnd = -1;
  const flush = () => {
    const lanes = [];
    for (const s of cluster) {
      let li = lanes.findIndex((end) => end <= s.start);
      if (li < 0) { li = lanes.length; lanes.push(0); }
      lanes[li] = s.start + s.dur;
      out.set(s.id, { lane: li });
    }
    for (const s of cluster) out.get(s.id).lanes = lanes.length;
    cluster = []; clusterEnd = -1;
  };
  for (const s of slots) {
    if (cluster.length && s.start >= clusterEnd) flush();
    cluster.push(s); clusterEnd = Math.max(clusterEnd, s.start + s.dur);
  }
  if (cluster.length) flush();
  return out;
}
function slotLabel(s) {
  if (C.isPatient(s)) return C.TYPES[s.type].short === "Tx" ? "Therapy" : C.TYPES[s.type].short;
  if (s.type === "MTG") return s.title || "Meeting";
  if (s.type === "MD" || s.type === "APD") return s.comment || `${s.type} time`;
  return s.title || s.comment || "Blocked";
}
function slotHtml(date, s, ppm, lay, compact) {
  const top = (s.start - range.start) * ppm, h = Math.max(s.dur * ppm - 3, 14);
  const lanes = lay?.lanes || 1, lane = lay?.lane || 0;
  const overdue = C.isPatient(s) && s.status === "scheduled" && slotEndMs(date, s) <= Date.now();
  const role = C.roleOf(s);
  const cls = ["slot", s.type, s.status, overdue ? "overdue" : "", role && s.type === "MTG" ? "role-MD" : "", compact || h < 34 ? "compact" : "", h < 20 ? "tiny" : ""].join(" ");
  const codes = s.status === "billed" && s.codes?.length ? `<span class="code">${s.codes.join(" + ")}</span>` : "";
  const status = s.status === "noshow" ? " · no-show" : s.status === "canceled" ? " · canceled" : "";
  const w = `calc(${100 / lanes}% - 5px)`, l = `calc(${(100 / lanes) * lane}% + 2px)`;
  return `<div class="${cls}" data-id="${esc(s.id)}" data-date="${date}" data-m="${s.start}" data-dur="${s.dur}" data-wk="${compact ? 1 : 0}" style="top:${top}px;height:${h}px;left:${l};width:${w};right:auto" role="button" tabindex="0">
    <span class="t">${C.fmtTime(s.start)}–${C.fmtTime(s.start + s.dur)}</span>
    <span class="n">${esc(slotLabel(s))}${status} ${codes}</span></div>`;
}
function renderTimeline(dates) {
  const isWeek = dates.length > 1;
  const narrow = innerWidth < 700;
  const ppm = (isWeek ? (narrow ? 1.05 : 1.15) : (narrow ? 1.6 : 1.8)) * zoomFor(isWeek ? "week" : "day");
  const perDay = dates.map((d) => ({ d, hist: isHistDate(d), off: C.isDayOff(state, d) || !!hist.days[d]?.off, slots: isHistDate(d) ? [] : C.resolveDay(state, d) }));
  // grow range to fit anything scheduled outside it
  for (const x of perDay) for (const s of x.slots) { range.start = Math.min(range.start, Math.floor(s.start / 60) * 60); range.end = Math.max(range.end, Math.ceil((s.start + s.dur) / 60) * 60); }
  const H = (range.end - range.start) * ppm;
  const cols = perDay.map((x) => {
    const wk = [0, 6].includes(C.weekday(x.d));
    return isWeek && wk && !x.slots.length ? "minmax(26px,.35fr)" : "minmax(0,1fr)";
  });
  const tmpl = `44px ${cols.join(" ")}`;
  const today = todayStr();
  let head = "";
  if (isWeek) {
    head = `<div class="tl-head" style="grid-template-columns:${tmpl}"><div></div>` + perDay.map((x) => {
      const s = stats(x.d);
      const wk = [0, 6].includes(C.weekday(x.d));
      const name = wk && !x.slots.length ? C.DAY_SHORT[C.weekday(x.d)][0] : C.DAY_SHORT[C.weekday(x.d)];
      return `<button class="h ${x.d === today ? "today" : ""}" data-goday="${x.d}">${name}<b>${C.parseYmd(x.d).getDate()}</b><small>${x.off ? "off" : s.expected ? `${s.billed}/${s.expected}` : "&nbsp;"}</small></button>`;
    }).join("") + `</div>`;
  }
  let gutter = "", lines = "";
  for (let m = range.start; m <= range.end; m += 30) {
    const y = (m - range.start) * ppm;
    if (m % 60 === 0 && m < range.end) gutter += `<span data-m="${m}" style="top:${y + (m === range.start ? 8 : 0)}px">${C.fmtTime(m, { compact: true })}</span>`;
    lines += `<div class="tl-line ${m % 60 ? "half" : ""}" data-m="${m}" style="top:${y}px"></div>`;
  }
  const colsHtml = perDay.map((x) => {
    const wk = [0, 6].includes(C.weekday(x.d));
    let inner = lines;
    if (x.hist) {
      const s = stats(x.d);
      inner += x.off || s.seen ? `<div class="slot BLK ${s.pending ? "overdue" : ""} ${isWeek ? "compact" : ""}" data-goday="${x.d}" style="top:4px;left:3px;right:3px;height:${Math.min(H - 8, 140)}px">
        <span class="n">${x.off ? esc(hist.days[x.d]?.label || "Off") : `${s.seen} pts`}</span><span class="n">${x.off ? "" : r2(s.rvu) + " RVU"}</span>${s.pending ? `<span class="n">${s.pending} open</span>` : ""}</div>` : "";
    } else if (x.off) {
      inner += `<div class="slot BLK offblock ${isWeek ? "compact" : ""}" data-goday="${x.d}" data-full="1" style="top:4px;left:3px;right:3px;height:${H - 8}px"><span class="n">🏖️<br>${esc(state.days[x.d]?.offLabel || "Day off")}</span>${isWeek ? "" : `<button class="btn sm" data-daymenu="1">Change</button>`}</div>`;
    } else {
      const lay = layoutLanes(x.slots);
      inner += x.slots.map((s) => slotHtml(x.d, s, ppm, lay.get(s.id), isWeek)).join("");
    }
    if (x.d === today && !x.off) inner += `<div class="now-line" style="top:${(nowMin() - range.start) * ppm}px"></div>`;
    return `<div class="tl-col ${wk ? "weekend" : ""} ${x.off ? "off" : ""}" data-date="${x.d}">${inner}</div>`;
  }).join("");
  const canEarlier = range.start > 300, canLater = range.end < 22 * 60;
  return `<div class="tl-wrap" data-ppm="${ppm}">
    ${head}
    <div class="tl-scroll">
      <div class="pull-ind top">↓ Pull to open earlier slots</div>
      ${canEarlier ? `<div class="pull-hint"><button data-extend="-60">▲ ${C.fmtTime(range.start - 60, { compact: true })}</button></div>` : ""}
      <div class="tl-inner" style="grid-template-columns:${tmpl};height:${H}px">
        <div class="tl-gutter">${gutter}</div>${colsHtml}
      </div>
      ${canLater ? `<div class="pull-hint"><button data-extend="60">▼ ${C.fmtTime(range.end + 60, { compact: true })}</button></div>` : ""}
      <div class="pull-ind bottom">↑ Pull to open later slots</div>
    </div></div>`;
}

let didInitialScroll = false;
function scrollToNow() {
  const sc = $(".tl-scroll"), wrap = $(".tl-wrap");
  if (!sc || !wrap) return;
  const ppm = Number(wrap.dataset.ppm);
  const target = (Math.max(range.start, Math.min(nowMin(), range.end)) - range.start) * ppm - sc.clientHeight / 3;
  sc.scrollTop = Math.max(0, target);
}
function extendRange(delta) {
  if (delta < 0) range.start = Math.max(300, range.start + delta);
  else range.end = Math.min(22 * 60, range.end + delta);
  buzz(15);
  const sc = $(".tl-scroll"); const prev = sc?.scrollTop || 0;
  render();
  const sc2 = $(".tl-scroll");
  if (sc2) sc2.scrollTop = delta < 0 ? 0 : (delta > 0 ? sc2.scrollHeight : prev);
}

// Re-lays the timeline out at a new scale in place (no re-render), so a pinch stays smooth.
function applyPpm(ppm) {
  const wrap = $(".tl-wrap"), inner = $(".tl-inner");
  if (!inner) return;
  wrap.dataset.ppm = ppm;
  const H = (range.end - range.start) * ppm;
  inner.style.height = `${H}px`;
  for (const el of inner.querySelectorAll(".tl-line[data-m]")) el.style.top = `${(el.dataset.m - range.start) * ppm}px`;
  for (const el of inner.querySelectorAll(".tl-gutter span[data-m]")) { const m = Number(el.dataset.m); el.style.top = `${(m - range.start) * ppm + (m === range.start ? 8 : 0)}px`; }
  for (const el of inner.querySelectorAll(".slot[data-m]")) {
    const h = Math.max(el.dataset.dur * ppm - 3, 14);
    el.style.top = `${(el.dataset.m - range.start) * ppm}px`; el.style.height = `${h}px`;
    el.classList.toggle("compact", el.dataset.wk === "1" || h < 34); el.classList.toggle("tiny", h < 20);
  }
  for (const el of inner.querySelectorAll("[data-full]")) el.style.height = `${H - 8}px`;
  const nl = $(".now-line"); if (nl) nl.style.top = `${(nowMin() - range.start) * ppm}px`;
}
// Zoom to `z`, keeping the time under screen position `clientY` where it is.
function zoomTimelineTo(z, clientY, minute) {
  const sc = $(".tl-scroll"), inner = $(".tl-inner"), wrap = $(".tl-wrap");
  if (!sc || !inner) return;
  const v = ui.view === "week" ? "week" : "day";
  const ppm0 = Number(wrap.dataset.ppm), base = ppm0 / zoomFor(v);
  const zmin = minZoomFor(base);
  z = Math.min(Math.max(ZMAX, zmin), Math.max(zmin, z));
  const scTop = sc.getBoundingClientRect().top;
  if (minute == null) minute = range.start + (clientY - inner.getBoundingClientRect().top) / ppm0;
  (ui.zoom ||= {})[v] = z;
  applyPpm(base * z);
  sc.scrollTop = inner.offsetTop + (minute - range.start) * base * z - (clientY - scTop);
}
let zoomSaveTimer;
function commitZoom(showToast = true) {
  clearTimeout(zoomSaveTimer);
  zoomSaveTimer = setTimeout(() => { persistUi(); if (!pinchState) render(); }, 250);
  if (showToast) toast(`🔍 ${Math.round(zoomFor(ui.view === "week" ? "week" : "day") * 100)}%`, 900);
}

function bindTimeline(keepScroll) {
  const sc = $(".tl-scroll"), inner = $(".tl-inner"), wrap = $(".tl-wrap");
  if (!sc) return;
  {
    // keep the shown hours filling the screen (e.g. after rotating or switching views)
    const v = ui.view === "week" ? "week" : "day", ppm0 = Number(wrap.dataset.ppm), base = ppm0 / zoomFor(v), zmin = minZoomFor(base);
    if (zoomFor(v) < zmin - 1e-6) { (ui.zoom ||= {})[v] = zmin; applyPpm(base * zmin); }
  }
  if (keepScroll != null) sc.scrollTop = keepScroll;
  else if (!didInitialScroll || ui.date === todayStr()) { scrollToNow(); didInitialScroll = true; }

  /* elastic pull: past the top opens earlier slots, past the bottom opens later ones */
  const indTop = $(".pull-ind.top", sc), indBot = $(".pull-ind.bottom", sc);
  let ty0 = null, tx0 = 0, pull = 0, edge = null;
  const THRESH = 70;
  sc.addEventListener("touchstart", (e) => {
    if (drag.active) return;
    ty0 = e.touches[0].clientY; tx0 = e.touches[0].clientX; pull = 0;
    // both can be true when the whole day fits on screen; the drag direction picks one
    edge = { top: sc.scrollTop <= 0, bottom: sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 1 };
  }, { passive: true });
  sc.addEventListener("touchmove", (e) => {
    if (drag.active) { e.preventDefault(); return; }
    if (pinchState || e.touches.length > 1 || ty0 == null || !edge) return;
    const dy = e.touches[0].clientY - ty0;
    if (swipe.axis === "x") return; // sideways swipe changes the day instead
    if (typeof edge === "object" && (Math.abs(dy) < 10 || Math.abs(e.touches[0].clientX - tx0) > Math.abs(dy))) return;
    if (typeof edge === "object") { edge = dy > 0 && edge.top ? "top" : dy < 0 && edge.bottom ? "bottom" : edge.top || edge.bottom ? edge : null; if (typeof edge === "object") return; }
    if ((edge === "top" && dy > 0) || (edge === "bottom" && dy < 0)) {
      pull = dy * 0.45;
      inner.classList.add("pulling");
      inner.style.transform = `translateY(${pull}px)`;
      const ind = edge === "top" ? indTop : indBot;
      ind.classList.add("show");
      const ready = Math.abs(pull) > THRESH;
      ind.classList.toggle("ready", ready);
      ind.textContent = edge === "top"
        ? (ready ? `Release for ${C.fmtTime(range.start - 60, { compact: true })} slots` : "↓ Pull to open earlier slots")
        : (ready ? `Release for slots until ${C.fmtTime(range.end + 60, { compact: true })}` : "↑ Pull to open later slots");
      if (e.cancelable) e.preventDefault();
    }
  }, { passive: false });
  sc.addEventListener("touchend", () => {
    if (!pinchState && pull && Math.abs(pull) > THRESH) {
      const dir = pull > 0 ? -60 : 60;
      if ((dir < 0 && range.start > 300) || (dir > 0 && range.end < 22 * 60)) { inner.style.transform = ""; extendRange(dir); return; }
    }
    inner.classList.remove("pulling"); inner.style.transform = ""; indTop.classList.remove("show"); indBot.classList.remove("show");
    ty0 = null; pull = 0; edge = null;
  });
  let wheelAcc = 0, wheelTimer;
  sc.addEventListener("wheel", (e) => {
    if (e.ctrlKey) return;
    const atTop = sc.scrollTop <= 0 && e.deltaY < 0, atBot = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 1 && e.deltaY > 0;
    if (!atTop && !atBot) { wheelAcc = 0; return; }
    wheelAcc += e.deltaY;
    clearTimeout(wheelTimer); wheelTimer = setTimeout(() => (wheelAcc = 0), 400);
    const ind = atTop ? indTop : indBot; ind.classList.add("show");
    setTimeout(() => ind.classList.remove("show"), 600);
    if (Math.abs(wheelAcc) > 420) { wheelAcc = 0; extendRange(atTop ? -60 : 60); }
  }, { passive: true });

  /* pinch to zoom (two fingers on phone / iPad) */
  sc.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 2 || drag.active) return;
    const [a, b] = e.touches, mid = (a.clientY + b.clientY) / 2;
    const ppm0 = Number(wrap.dataset.ppm);
    pinchState = { d0: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, z0: zoomFor(ui.view === "week" ? "week" : "day"), minute: range.start + (mid - inner.getBoundingClientRect().top) / ppm0 };
    ty0 = null; pull = 0; edge = null;
    inner.classList.remove("pulling"); inner.style.transform = ""; indTop.classList.remove("show"); indBot.classList.remove("show");
  }, { passive: true });
  let pinchRaf = 0;
  sc.addEventListener("touchmove", (e) => {
    if (!pinchState || e.touches.length < 2) return;
    if (e.cancelable) e.preventDefault();
    const [a, b] = e.touches;
    const z = pinchState.z0 * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinchState.d0;
    const mid = (a.clientY + b.clientY) / 2;
    cancelAnimationFrame(pinchRaf);
    pinchRaf = requestAnimationFrame(() => zoomTimelineTo(z, mid, pinchState?.minute));
  }, { passive: false });
  const endPinch = (e) => {
    if (!pinchState || e.touches.length >= 2) return;
    pinchState = null; pinchEndedAt = Date.now();
    commitZoom();
  };
  sc.addEventListener("touchend", endPinch);
  sc.addEventListener("touchcancel", endPinch);
  /* trackpad pinch / Ctrl+scroll on a computer */
  sc.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomTimelineTo(zoomFor(ui.view === "week" ? "week" : "day") * Math.exp(-e.deltaY * 0.01), e.clientY);
    commitZoom(false);
  }, { passive: false });
  /* Safari on a Mac sends gesture events for trackpad pinches */
  if (!("ontouchstart" in window)) {
    let gz0 = 1;
    sc.addEventListener("gesturestart", (e) => { e.preventDefault(); gz0 = zoomFor(ui.view === "week" ? "week" : "day"); });
    sc.addEventListener("gesturechange", (e) => { e.preventDefault(); zoomTimelineTo(gz0 * e.scale, e.clientY); });
    sc.addEventListener("gestureend", (e) => { e.preventDefault(); commitZoom(); });
  }

  /* tap empty space → add; press-and-hold a slot → drag in 15-minute steps */
  inner.addEventListener("pointerdown", (e) => { if (!pinchState) onSlotPointerDown(e, Number(wrap.dataset.ppm)); });
  inner.addEventListener("click", (e) => {
    if (drag.justDropped) { drag.justDropped = false; return; }
    const g = e.target.closest("[data-goday]");
    if (g) { ui.date = g.dataset.goday; ui.view = "day"; persistUi(); render(); return; }
    const slot = e.target.closest(".slot[data-id]");
    if (slot) { openSlotSheet(slot.dataset.date, slot.dataset.id, slot); return; }
    const col = e.target.closest(".tl-col");
    if (!col || col.classList.contains("off")) return;
    const y = e.clientY - col.getBoundingClientRect().top;
    const m = Math.max(0, snap(range.start + y / Number(wrap.dataset.ppm) - 15));
    openAddSheet(col.dataset.date, m);
  });
}

/* ---------------------------------------------------------------- drag */
const drag = { active: false, justDropped: false };
function onSlotPointerDown(e, ppm) {
  const el = e.target.closest(".slot[data-id]");
  if (!el || e.button > 0) return;
  const date = el.dataset.date, s = getSlot(date, el.dataset.id);
  if (!s) return;
  const start = { x: e.clientX, y: e.clientY }, touch = e.pointerType !== "mouse";
  const cols = $$(".tl-col").map((c) => ({ date: c.dataset.date, rect: c.getBoundingClientRect(), off: c.classList.contains("off") }));
  const homeCol = cols.find((c) => c.date === date);
  let timer = null, newStart = s.start, newDate = date;
  const begin = () => {
    if (pinchState) { cleanup(); return; }
    drag.active = true; el.classList.add("dragging"); buzz(12);
    el.setPointerCapture?.(e.pointerId);
  };
  if (touch) timer = setTimeout(begin, 380);
  const move = (ev) => {
    const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
    if (!drag.active) {
      if (touch && Math.hypot(dx, dy) > 8) { clearTimeout(timer); cleanup(); }
      else if (!touch && Math.hypot(dx, dy) > 5) begin();
      if (!drag.active) return;
    }
    newStart = Math.max(300, Math.min(22 * 60 - s.dur, snap(s.start + dy / ppm)));
    const over = cols.find((c) => ev.clientX >= c.rect.left && ev.clientX < c.rect.right && !c.off && !isHistDate(c.date)) || homeCol;
    newDate = over.date;
    el.style.top = `${(newStart - range.start) * ppm}px`;
    el.style.transform = `translateX(${over.rect.left - homeCol.rect.left}px) scale(1.03)`;
    $(".t", el).textContent = `${C.fmtTime(newStart)}–${C.fmtTime(newStart + s.dur)}`;
  };
  const up = () => {
    clearTimeout(timer);
    if (drag.active) {
      drag.active = false; drag.justDropped = true;
      setTimeout(() => (drag.justDropped = false), 350);
      if (newDate !== date) { removeSlot(date, s.id); putSlot(newDate, { ...s, id: uid(newDate), start: newStart }); }
      else if (newStart !== s.start) putSlot(date, { ...s, start: newStart });
      if (newDate !== date || newStart !== s.start) toast(`Moved to ${C.fmtTime(newStart)}${newDate !== date ? " " + dateShort(newDate) : ""}`);
      render();
    }
    cleanup();
  };
  function cleanup() { removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); }
  addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
}

/* ================================================================ history day (imported) */
function renderHistDay(date) {
  const s = stats(date), h = hist.days[date];
  const off = h?.off;
  const chips = Object.entries(s.codes).sort().map(([c, n]) => `<span class="chip"><b>${esc(c)}</b> × ${n}</span>`).join("");
  const filled = Object.entries(state.days[date]?.slots || {}).filter(([, x]) => !x.deleted && x.histFill);
  return `<div class="page"><div class="card hist-day">
    <h2 style="margin-top:0">${dateLong(date)}</h2>
    <p class="muted">Imported from your spreadsheet${C.yearOf(date) >= 2025 ? "" : ""}.</p>
    ${off ? `<div class="banner">🏖️ Day off (X in the spreadsheet)</div>` : !h && !filled.length ? `<div class="empty"><span class="e">🗓️</span>Nothing recorded this day.</div>` : `
      <div class="kpis">
        <div class="kpi"><small>Patients</small><b>${s.seen}</b></div>
        <div class="kpi"><small>Notes billed</small><b>${s.billed}</b></div>
        <div class="kpi"><small>No-shows</small><b>${s.noshow ?? "—"}</b></div>
        <div class="kpi hero"><small>RVU</small><b>${r2(s.rvu)}</b><em class="money">${money(C.dollarRate(state.settings, C.yearOf(date)) != null ? s.rvu * C.dollarRate(state.settings, C.yearOf(date)) : null)}</em></div>
      </div>
      <div class="chips">${chips || '<span class="muted">No codes</span>'}</div>`}
    ${Array.from({ length: s.pending }, (_, i) => `<button class="pending-note" data-histfill="${date}">⏳ Open note ${i + 1} — tap when it's done</button>`).join("")}
    ${filled.length ? `<h3>Finished in the app</h3>` + filled.map(([id, x]) => `<button class="entry" data-slot="${esc(id)}" data-date="${date}"><span class="when">${x.billedAt ? timeOfMs(x.billedAt) : ""}</span><span class="what">${esc((x.codes || []).join(" + "))}</span></button>`).join("") : ""}
    ${off ? "" : `<div class="row" style="margin-top:12px"><button class="btn sm" data-histadd="${date}">+ Add a visit to this day</button></div>`}
  </div></div>`;
}

/* ================================================================ month view */
function renderMonth() {
  const y = C.yearOf(ui.date), m = C.monthOf(ui.date);
  const first = `${y}-${C.pad(m)}-01`;
  let d = C.weekStart(first);
  const today = todayStr();
  let cells = C.DAY_SHORT.map((n) => `<div class="dow">${n}</div>`).join("");
  let tot = { rvu: 0, seen: 0, ns: 0, cx: 0, days: 0, pending: 0 };
  for (let i = 0; i < 42; i++) {
    const inMonth = C.monthOf(d) === m;
    if (!inMonth && i >= 35) break;
    const s = stats(d);
    const off = C.isDayOff(state, d) || s.off;
    if (inMonth) { tot.rvu += s.rvu; tot.seen += s.seen; tot.ns += s.noshow || 0; tot.cx += s.canceled || 0; tot.days += s.working ? 1 : 0; tot.pending += s.pending; }
    const wk = [0, 6].includes(C.weekday(d));
    const pct = s.seen ? Math.round((s.billed / s.seen) * 100) : 0;
    const overdue = (s.overdue || 0) > 0 && d <= today;
    const label = off ? esc(state.days[d]?.offLabel || hist.days[d]?.label || "Off") : "";
    cells += `<button class="mcell ${inMonth ? "" : "other"} ${wk ? "weekend" : ""} ${d === today ? "today" : ""} ${off ? "off" : ""} ${overdue ? "overdue" : ""}" data-goday="${d}">
      <span class="d">${C.parseYmd(d).getDate()}</span>
      ${off ? `<span class="p">🏖️ ${label}</span>` : s.seen ? `<span class="p">${s.billed}/${s.seen} notes</span>` : ""}
      ${s.rvu ? `<span class="r">${r1(s.rvu)}<small> RVU</small></span>` : ""}
      ${s.seen ? `<span class="bar"><i style="width:${pct}%"></i></span>` : ""}
    </button>`;
    d = C.addDays(d, 1);
  }
  const rate = C.dollarRate(state.settings, y);
  return `<div class="page">
    <div class="month-sum">
      <div class="kpi hero"><small>RVU</small><b>${r2(tot.rvu)}</b><em class="money">${rate != null ? money(tot.rvu * rate) : "no $/RVU rate for " + y}</em></div>
      <div class="kpi"><small>Patients</small><b>${tot.seen}</b><em>${tot.days} working days</em></div>
      <div class="kpi"><small>Avg RVU / day</small><b>${tot.days ? r2(tot.rvu / tot.days) : "—"}</b></div>
      <div class="kpi"><small>No-shows · cancels</small><b>${tot.ns} · ${tot.cx}</b></div>
      ${tot.pending ? `<div class="kpi" style="border-color:var(--accent)"><small>Open notes</small><b>${tot.pending}</b></div>` : ""}
    </div>
    <div class="month" id="monthGrid">${cells}</div></div>`;
}

/* ================================================================ year view */
function renderYear() {
  const y = C.yearOf(ui.date);
  const rate = C.dollarRate(state.settings, y);
  let yt = 0, yd = 0;
  const cards = C.MONTH_NAMES.map((name, i) => {
    const m = i + 1, dim = C.daysInMonth(y, m);
    const lead = C.weekday(`${y}-${C.pad(m)}-01`);
    let cells = Array.from({ length: lead }, () => `<i class="blank"></i>`).join(""), tot = 0, days = 0;
    for (let dd = 1; dd <= dim; dd++) {
      const d = `${y}-${C.pad(m)}-${C.pad(dd)}`, s = stats(d);
      tot += s.rvu; days += s.working ? 1 : 0;
      const off = C.isDayOff(state, d) || s.off;
      const pct = Math.min(100, Math.round((s.rvu / 24) * 100));
      cells += `<i title="${d}: ${r2(s.rvu)} RVU" style="${off ? "background:repeating-linear-gradient(135deg,var(--surface-2) 0 2px,var(--line) 2px 4px)" : s.rvu ? `background:color-mix(in srgb, var(--primary) ${20 + pct * 0.8}%, var(--surface-2))` : ""}"></i>`;
    }
    yt += tot; yd += days;
    return `<button class="ycard" data-gomonth="${y}-${C.pad(m)}-01"><h4>${name.slice(0, 3)}<span>${tot ? r1(tot) : ""}</span></h4><div class="ygrid">${cells}</div>
      <div class="foot"><span>${days ? days + " days" : ""}</span><span class="money">${rate != null && tot ? money(tot * rate) : ""}</span></div></button>`;
  }).join("");
  return `<div class="page">
    <div class="kpis">
      <div class="kpi hero"><small>${y} RVU</small><b>${r2(yt)}</b><em class="money">${rate != null ? money(yt * rate) : "Set a $/RVU rate for " + y + " in Settings"}</em></div>
      <div class="kpi"><small>Working days</small><b>${yd}</b></div>
      <div class="kpi"><small>Avg RVU / day</small><b>${yd ? r2(yt / yd) : "—"}</b></div>
    </div>
    <div class="year">${cards}</div></div>`;
}

/* ================================================================ sheets */
let sheetOnClose = null;
function openSheet(html, onClose) {
  const sh = $("#sheet");
  sh.innerHTML = `<div class="grab-zone" aria-label="Swipe down to close"><div class="grab"></div></div>${html}`;
  sh.style.transform = ""; sh.style.transition = ""; $("#scrim").style.opacity = "";
  sh.hidden = false; $("#scrim").hidden = false;
  sheetOnClose = onClose || null;
  sh.scrollTop = 0;
}
function closeSheet() {
  if ($("#sheet").hidden) return;
  $("#sheet").hidden = true; $("#scrim").hidden = true;
  $("#sheet").style.transform = ""; $("#sheet").style.transition = ""; $("#scrim").style.opacity = "";
  const cb = sheetOnClose; sheetOnClose = null; cb?.();
}

/* Swipe the sheet down to close it: drag the handle, or drag down anywhere while the sheet is scrolled to the top. */
(() => {
  const sh = $("#sheet"), scrim = $("#scrim");
  let y0 = 0, x0 = 0, t0 = 0, dy = 0, fromGrab = false, dragging = false, armed = false, samples = [];
  const isBottomSheet = () => innerWidth < 900;
  sh.addEventListener("touchstart", (e) => {
    if (!isBottomSheet() || e.touches.length > 1) { armed = false; return; }
    const t = e.touches[0];
    fromGrab = !!e.target.closest(".grab-zone");
    armed = fromGrab || (sh.scrollTop <= 0 && !e.target.closest("input, textarea, select"));
    y0 = t.clientY; x0 = t.clientX; t0 = performance.now(); dy = 0; dragging = false; samples = [];
  }, { passive: true });
  sh.addEventListener("touchmove", (e) => {
    if (!armed) return;
    const t = e.touches[0], d = t.clientY - y0, dx = t.clientX - x0;
    if (!dragging) {
      if (d > 6 && Math.abs(d) > Math.abs(dx) && (fromGrab || sh.scrollTop <= 0)) dragging = true;
      else if (d < -6 && !fromGrab) { armed = false; return; }
      else return;
    }
    if (e.cancelable) e.preventDefault();
    dy = Math.max(0, t.clientY - y0);
    const now = performance.now();
    samples.push([now, dy]); while (samples.length > 2 && now - samples[0][0] > 100) samples.shift();
    sh.style.transition = "none";
    sh.style.transform = `translateY(${dy}px)`;
    scrim.style.opacity = String(Math.max(0.15, 1 - dy / (sh.offsetHeight || 600)));
  }, { passive: false });
  const end = () => {
    if (!armed) return;
    armed = false;
    if (!dragging) {
      if (fromGrab && performance.now() - t0 < 300) closeSheet(); // a quick tap on the handle closes too
      return;
    }
    dragging = false;
    // speed over the last ~100 ms, so a quick flick closes it even if it's short
    const [ta, ya] = samples[0] || [t0, 0], [tb, yb] = samples[samples.length - 1] || [performance.now(), dy];
    const v = (yb - ya) / Math.max(1, tb - ta); // px per ms
    if (dy > 110 || (v > 0.45 && dy > 30)) {
      sh.style.transition = "transform .22s cubic-bezier(.4,0,1,1)";
      sh.style.transform = "translateY(105%)";
      scrim.style.transition = "opacity .22s"; scrim.style.opacity = "0";
      setTimeout(() => { closeSheet(); scrim.style.transition = ""; }, 220);
    } else {
      sh.style.transition = "transform .25s cubic-bezier(.2,1.2,.4,1)";
      sh.style.transform = "translateY(0)";
      scrim.style.opacity = "";
    }
  };
  sh.addEventListener("touchend", end);
  sh.addEventListener("touchcancel", end);
})();

// ---- add sheet
function openAddSheet(date, minute) {
  openSheet(`<h3>Add at ${C.fmtTime(minute)}</h3><div class="sub">${dateLong(date)}</div>
    <div class="actions">
      <button class="btn" data-add="NP">🆕 New patient · 90m</button>
      <button class="btn" data-add="FU">🔁 Follow-up · 45m</button>
      <button class="btn" data-add="TH">💬 Therapy · 45m</button>
      <button class="btn" data-add="MD">🏥 Medical Director time</button>
      <button class="btn" data-add="APD">🎓 APD time</button>
      <button class="btn" data-add="MTG">👥 Meeting</button>
      <button class="btn" data-add="BLK">⛔ Block / admin</button>
    </div>`);
  $$("[data-add]", $("#sheet")).forEach((b) => b.onclick = () => {
    const type = b.dataset.add;
    const s = { id: uid(date), start: minute, dur: C.TYPES[type].dur, type, status: "scheduled" };
    if (type === "MTG") { s.title = "Meeting"; s.role = "MD"; }
    putSlot(date, s); render();
    openSlotSheet(date, s.id);
  });
}

// ---- slot sheet
function openSlotSheet(date, id, anchorEl) {
  const s = getSlot(date, id);
  if (!s) return;
  if (C.isPatient(s)) return openPatientSheet(date, s, anchorEl);
  return openOtherSheet(date, s);
}

function visibleCodes(type, selected) {
  const base = C.CODE_PICKS[type] || [];
  return [...new Set([...base, ...(state.settings.extraCodes || []), ...selected])];
}
function codeRvuText(date, code) {
  const v = C.rvuTable(state.settings, C.yearOf(date))[code];
  return typeof v === "number" ? `${v} RVU` : "no RVU set";
}

function openPatientSheet(date, s, anchorEl) {
  const sel = new Set(s.codes?.length ? s.codes : (C.CODE_PICKS[s.type]?.length === 1 ? C.CODE_PICKS[s.type] : []));
  const day = isHistDate(date) ? [] : C.resolveDay(state, date);
  const next = day.filter((x) => C.isPatient(x) && x.start === s.start + s.dur && x.status === "scheduled" && x.id !== s.id)[0];
  const billed = s.status === "billed";
  const draw = () => {
    const codes = visibleCodes(s.type, [...sel]);
    const rvu = [...sel].reduce((t, c) => t + C.codeRvu(state.settings, C.yearOf(date), c), 0);
    const when = billed ? `Note done ${s.billedAt ? timeOfMs(s.billedAt) + " " + (C.ymd(new Date(s.billedAt)) === date ? "same day" : dateShort(C.ymd(new Date(s.billedAt)))) : ""}` : s.status === "noshow" ? "No-show" : s.status === "canceled" ? "Canceled" : "Note not done yet";
    openSheet(`
      <h3>${C.TYPES[s.type].label} · ${s.histFill ? "imported day" : `${C.fmtTime(s.start)}–${C.fmtTime(s.start + s.dur)}`}</h3>
      <div class="sub">${dateShort(date)} · ${when}</div>
      <section><div class="typeseg">${["NP", "FU", "TH"].map((t) => `<button data-type="${t}" class="${s.type === t ? "on" : ""}">${C.TYPES[t].label}</button>`).join("")}</div></section>
      <section>
        <label class="lbl">Billing code</label>
        <div class="code-grid">${codes.map((c) => `<button class="code-btn ${sel.has(c) ? "on" : ""}" data-code="${esc(c)}"><b>${esc(c)}</b><small>${esc(C.CODE_HINTS[c] || "")}${C.CODE_HINTS[c] ? " · " : ""}${codeRvuText(date, c)}</small></button>`).join("")}
          <button class="code-btn" data-othercode="1"><b>+</b><small>Other code…</small></button></div>
        <div id="otherBox" hidden style="margin-top:8px" class="row">
          <input id="otherCode" placeholder="CPT code, e.g. 90833" maxlength="7" style="flex:2;text-transform:uppercase">
          <input id="otherRvu" placeholder="RVU (optional)" inputmode="decimal" style="flex:1">
          <label class="check"><input type="checkbox" id="otherKeep" checked> Keep visible</label>
          <button class="btn sm primary" id="otherAdd">Add</button>
        </div>
        <div class="rvu-preview">${sel.size ? `${[...sel].join(" + ")} = ${r2(rvu)} RVU` : "Pick the code(s) you billed"}</div>
        <button class="big-done" id="doneBtn" ${sel.size ? "" : "disabled"}>${billed ? "✓ Update codes" : "✓ Note done"}</button>
      </section>
      <section>
        <label class="lbl">Didn't happen?</label>
        <div class="actions">
          <button class="btn ${s.status === "canceled" ? "on" : ""}" data-status="canceled">🚫 Canceled</button>
          <button class="btn ${s.status === "noshow" ? "on" : ""}" data-status="noshow">👻 No-show</button>
          ${billed ? `<button class="btn" data-status="scheduled">↩︎ Mark note not done</button>` : ""}
        </div>
      </section>
      ${s.histFill ? `<section><button class="btn danger" id="delSlot">Delete</button></section>` : `
      <section>
        <label class="lbl">Slot</label>
        <div class="actions">
          ${s.type === "NP" ? `<button class="btn" id="splitBtn">✂️ Split into 2 F/U</button>` : ""}
          ${s.type !== "NP" && next ? `<button class="btn" id="mergeBtn">🔗 Combine with ${C.fmtTime(next.start)} → NP</button>` : ""}
          <button class="btn danger" id="delSlot">🗑️ Delete slot</button>
        </div>
        <div class="row" style="margin-top:10px">
          <div class="stepper"><button class="btn sm" data-mv="-15">−15</button><b>${C.fmtTime(s.start)}</b><button class="btn sm" data-mv="15">+15</button></div>
          <input type="date" id="moveDate" value="${date}" style="width:auto" min="${state.settings.startDate}">
        </div>
      </section>`}
      <section>
        <label class="lbl">Private note (optional — no patient identifiers)</label>
        <input id="slotComment" value="${esc(s.comment || "")}" placeholder="e.g. ran long, interpreter">
      </section>`);
    const sh = $("#sheet");
    $$("[data-type]", sh).forEach((b) => b.onclick = () => changeType(b.dataset.type));
    $$("[data-code]", sh).forEach((b) => b.onclick = () => { const c = b.dataset.code; sel.has(c) ? sel.delete(c) : sel.add(c); buzz(8); draw(); });
    $("[data-othercode]", sh).onclick = () => { $("#otherBox").hidden = false; $("#otherCode").focus(); };
    $("#otherAdd", sh).onclick = () => {
      const code = $("#otherCode").value.trim().toUpperCase();
      if (!/^[0-9A-Z]{4,6}$/.test(code)) { toast("Enter a CPT/HCPCS code"); return; }
      const rv = parseFloat($("#otherRvu").value);
      const st = state.settings, yr = C.yearOf(date);
      const tblYear = Object.keys(st.rvu).map(Number).filter((y) => y <= yr).sort((a, b) => b - a)[0] ?? Math.min(...Object.keys(st.rvu).map(Number));
      if (!isNaN(rv)) st.rvu[tblYear][code] = rv;
      else if (!(code in st.rvu[tblYear])) st.rvu[tblYear][code] = null;
      if ($("#otherKeep").checked && !st.extraCodes.includes(code)) st.extraCodes.push(code);
      st.updatedAt = Date.now(); changed();
      sel.add(code); draw();
    };
    $("#doneBtn", sh).onclick = () => finishNote(date, s, [...sel], anchorEl);
    $$("[data-status]", sh).forEach((b) => b.onclick = () => {
      const st = b.dataset.status;
      const nextStatus = s.status === st ? "scheduled" : st;
      const upd = { ...s, status: nextStatus, comment: $("#slotComment").value.trim() };
      if (nextStatus !== "billed") { delete upd.billedAt; delete upd.codes; }
      if (s.histFill && nextStatus !== "billed") { removeSlot(date, s.id); closeSheet(); render(); return; }
      putSlot(date, upd); closeSheet(); render();
      if (nextStatus === "noshow" || nextStatus === "canceled") toast(nextStatus === "noshow" ? "Marked no-show" : "Marked canceled");
    });
    $("#delSlot", sh).onclick = () => { if (s.status === "billed" && !confirm("This note is marked done. Delete it anyway?")) return; removeSlot(date, s.id); closeSheet(); render(); };
    $("#splitBtn", sh)?.addEventListener("click", () => {
      removeSlot(date, s.id);
      putSlot(date, { id: `${s.id}a`, start: s.start, dur: 45, type: "FU", status: "scheduled" });
      putSlot(date, { id: `${s.id}b`, start: s.start + 45, dur: 45, type: "FU", status: "scheduled" });
      closeSheet(); render(); toast("Split into two follow-ups");
    });
    $("#mergeBtn", sh)?.addEventListener("click", () => {
      removeSlot(date, next.id);
      putSlot(date, { ...s, type: "NP", dur: 90 });
      closeSheet(); render(); toast("Combined into a new-patient slot");
    });
    $$("[data-mv]", sh).forEach((b) => b.onclick = () => { s.start = Math.max(300, Math.min(22 * 60 - s.dur, s.start + Number(b.dataset.mv))); putSlot(date, { ...s }); render(); draw(); });
    $("#moveDate", sh)?.addEventListener("change", (e) => {
      const nd = e.target.value;
      if (!nd || nd === date || isHistDate(nd)) return;
      removeSlot(date, s.id); const ns = { ...s, id: uid(nd) }; putSlot(nd, ns);
      closeSheet(); ui.date = nd; render(); toast(`Moved to ${dateShort(nd)}`);
    });
    $("#slotComment", sh).onchange = (e) => { s.comment = e.target.value.trim(); putSlot(date, { ...s }); };
  };
  function changeType(t) {
    if (t === s.type) return;
    if (t === "NP" && s.type !== "NP") {
      // a NP needs 90 minutes — absorb the next back-to-back follow-up if there is one
      if (next) removeSlot(date, next.id);
      s.dur = 90;
    } else if (s.type === "NP") s.dur = 45;
    s.type = t;
    if (!s.codes?.length) { sel.clear(); if (C.CODE_PICKS[t]?.length === 1) sel.add(C.CODE_PICKS[t][0]); }
    putSlot(date, { ...s }); render(); draw();
  }
  draw();
}

function finishNote(date, s, codes, anchorEl) {
  if (!codes.length) return;
  const before = stats(date);
  const wasBilled = s.status === "billed";
  const upd = { ...s, codes, status: "billed", billedAt: wasBilled && s.billedAt ? s.billedAt : Date.now(), comment: $("#slotComment")?.value.trim() || s.comment || "" };
  putSlot(date, upd);
  closeSheet(); render();
  if (wasBilled) { toast("Codes updated"); return; }
  const after = stats(date);
  moneyPop(date, after.rvu - before.rvu, anchorEl);
  const el = anchorEl && document.body.contains(anchorEl) ? anchorEl : $(`.slot[data-id="${CSS.escape(s.id)}"]`);
  const r = el?.getBoundingClientRect();
  FX.celebrateNote(r ? r.left + r.width / 2 : innerWidth / 2, r ? r.top + r.height / 2 : innerHeight / 2);
  showProgress(date, before, after);
  if (after.expected > 0 && after.billed >= after.expected && before.billed < before.expected) setTimeout(() => FX.celebrateDay(), 1300);
  pomoNoteDone();
}

// Video-game style "+$97" that floats up off the "earned" total when a note is finished (only while money is showing)
function moneyPop(date, dRvu, fallbackEl) {
  if (privacy || !(dRvu > 0)) return;
  const rate = C.dollarRate(state.settings, C.yearOf(date));
  if (rate == null) return;
  const amt = Math.round(dRvu * rate);
  if (!amt) return;
  const vis = (e) => { const r = e?.getBoundingClientRect(); return r && r.width && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth ? r : null; };
  const stat = $("#daybar .stat.money");
  const r = vis(stat) || vis(fallbackEl) || { left: innerWidth / 2 - 40, width: 80, top: innerHeight * 0.3, bottom: innerHeight * 0.3 };
  const big = amt >= 200;
  const el = document.createElement("div");
  el.className = `money-pop${big ? " crit" : ""}`;
  el.textContent = `+$${amt.toLocaleString()}`;
  el.style.left = `${r.left + r.width / 2 + (Math.random() * 24 - 12)}px`;
  el.style.top = `${r.top + 4}px`;
  el.style.setProperty("--drift", `${Math.round(Math.random() * 36 - 18)}px`);
  document.body.appendChild(el);
  el.addEventListener("animationend", () => el.remove(), { once: true });
  setTimeout(() => el.remove(), 2600);
  if (stat) { stat.classList.remove("cha-ching"); void stat.offsetWidth; stat.classList.add("cha-ching"); }
}

// ---- non-patient sheet (meetings, MD/APD time, blocks)
function openOtherSheet(date, s) {
  const draw = () => {
    const role = C.roleOf(s);
    openSheet(`
      <h3>${s.type === "MTG" ? "👥 Meeting" : s.type === "MD" ? "🏥 Medical Director time" : s.type === "APD" ? "🎓 APD time" : "⛔ Blocked"}</h3>
      <div class="sub">${dateShort(date)} · ${C.fmtTime(s.start)}–${C.fmtTime(s.start + s.dur)} · ${C.fmtDuration(s.dur)}${s.status === "canceled" ? " · canceled" : ""}</div>
      ${s.type === "MTG" || s.type === "BLK" ? `<section><label class="lbl">Title</label><input id="oTitle" value="${esc(s.title || "")}"></section>` : ""}
      ${s.type === "MTG" ? `<section><label class="lbl">Counts toward</label><div class="pills">
        <button data-role="MD" class="${role === "MD" ? "on" : ""}">Medical Director</button>
        <button data-role="APD" class="${role === "APD" ? "on" : ""}">APD</button>
        <button data-role="" class="${!role ? "on" : ""}">Neither</button></div></section>` : ""}
      ${s.type === "MD" || s.type === "APD" ? `<section><label class="lbl">Role</label><div class="pills">
        <button data-type2="MD" class="${s.type === "MD" ? "on" : ""}">Medical Director</button>
        <button data-type2="APD" class="${s.type === "APD" ? "on" : ""}">Associate Program Director</button></div></section>` : ""}
      <section><label class="lbl">${role ? "What did you do? (shows in the Friday email)" : "Note"}</label>
        <textarea id="oComment" rows="2" placeholder="${role ? "e.g. GME meeting, schedule review" : ""}">${esc(s.comment || "")}</textarea></section>
      <section><label class="lbl">Time</label>
        <div class="row">
          <div class="stepper"><button class="btn sm" data-st="-15">−</button><b>${C.fmtTime(s.start)}</b><button class="btn sm" data-st="15">+</button></div>
          <div class="stepper"><button class="btn sm" data-du="-15">−</button><b>${C.fmtDuration(s.dur).replace(" minutes", " min")}</b><button class="btn sm" data-du="15">+</button></div>
          <input type="date" id="oDate" value="${date}" style="width:auto">
        </div></section>
      <section><div class="actions">
        <button class="btn ${s.status === "canceled" ? "on" : ""}" id="oCancel">${s.status === "canceled" ? "↩︎ Not canceled" : "🚫 Canceled this time"}</button>
        <button class="btn danger" id="oDel">🗑️ Delete</button>
        <button class="btn primary" id="oDone">Done</button>
      </div></section>`);
    const sh = $("#sheet");
    const commit = () => { putSlot(date, { ...s }); render(); };
    $("#oTitle", sh)?.addEventListener("input", (e) => { s.title = e.target.value; });
    $("#oTitle", sh)?.addEventListener("change", commit);
    $("#oComment", sh).addEventListener("input", (e) => { s.comment = e.target.value; });
    $("#oComment", sh).addEventListener("change", commit);
    $$("[data-role]", sh).forEach((b) => b.onclick = () => { s.role = b.dataset.role || null; commit(); draw(); });
    $$("[data-type2]", sh).forEach((b) => b.onclick = () => { s.type = b.dataset.type2; commit(); draw(); });
    $$("[data-st]", sh).forEach((b) => b.onclick = () => { s.start = Math.max(300, Math.min(22 * 60 - 15, s.start + Number(b.dataset.st))); commit(); draw(); });
    $$("[data-du]", sh).forEach((b) => b.onclick = () => { s.dur = Math.max(15, Math.min(600, s.dur + Number(b.dataset.du))); commit(); draw(); });
    $("#oDate", sh).onchange = (e) => { const nd = e.target.value; if (!nd || nd === date) return; removeSlot(date, s.id); putSlot(nd, { ...s, id: uid(nd) }); closeSheet(); render(); toast(`Moved to ${dateShort(nd)}`); };
    $("#oCancel", sh).onclick = () => { s.status = s.status === "canceled" ? "scheduled" : "canceled"; commit(); draw(); };
    $("#oDel", sh).onclick = () => { removeSlot(date, s.id); closeSheet(); render(); };
    $("#oDone", sh).onclick = () => { s.comment = $("#oComment").value.trim(); if ($("#oTitle")) s.title = $("#oTitle").value.trim(); commit(); closeSheet(); };
  };
  draw();
}

// ---- day menu (time off, reset)
function openDayMenu(date) {
  const off = C.isDayOff(state, date);
  openSheet(`<h3>${dateLong(date)}</h3>
    ${off ? `<div class="banner">🏖️ ${esc(state.days[date]?.offLabel || "Day off")}</div><button class="btn primary block" id="dmOn">Back at work this day</button>` : `
    <section><label class="lbl">Mark this day off</label>
      <div class="pills" id="dmLabels">${["Vacation", "Holiday", "Sick", "Conference", "Day off"].map((l, i) => `<button class="${i === 0 ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="row" style="margin-top:8px"><label class="muted" style="font-weight:800">Through</label><input type="date" id="dmTo" value="${date}" min="${date}" style="width:auto"></div>
      <button class="btn primary block" id="dmOff" style="margin-top:10px">🏖️ Mark off</button></section>`}
    <section><div class="actions">
      <button class="btn" id="dmMd">🏥 Log MD time</button>
      <button class="btn" id="dmApd">🎓 Log APD time</button>
      ${!isHistDate(date) ? `<button class="btn danger" id="dmReset">↺ Reset day to template</button>` : ""}
    </div></section>`);
  const sh = $("#sheet");
  let label = "Vacation";
  $$("#dmLabels button", sh).forEach((b) => b.onclick = () => { label = b.textContent; $$("#dmLabels button", sh).forEach((x) => x.classList.toggle("on", x === b)); });
  $("#dmOff", sh)?.addEventListener("click", () => markRangeOff(date, $("#dmTo").value || date, label));
  $("#dmOn", sh)?.addEventListener("click", () => { setDayOff(date, false); changed(); closeSheet(); render(); });
  $("#dmMd", sh).onclick = () => openLogSheet("MD", date);
  $("#dmApd", sh).onclick = () => openLogSheet("APD", date);
  $("#dmReset", sh)?.addEventListener("click", () => {
    if (!confirm("Reset this day to your template? Codes and changes for this day will be cleared.")) return;
    const rec = dayRec(date);
    for (const id of Object.keys(rec.slots)) rec.slots[id] = { deleted: true, updatedAt: Date.now() };
    for (const g of C.generateDay(date, state.settings)) { const { gen, ...rest } = g; void gen; rec.slots[g.id] = { ...rest, updatedAt: Date.now() + 1 }; }
    changed(); closeSheet(); render();
  });
}
function markRangeOff(from, to, label) {
  let n = 0;
  for (let d = from; d <= to; d = C.addDays(d, 1)) {
    const wd = C.weekday(d);
    if ((wd === 0 || wd === 6) && from !== to && !C.resolveDay(state, d).length) continue;
    setDayOff(d, true, label); n++;
  }
  changed(); closeSheet(); render(); toast(`🏖️ ${n} day${n === 1 ? "" : "s"} marked ${label.toLowerCase()}`);
}

// ---- quick log of MD / APD time
function openLogSheet(role, date = todayStr()) {
  const opts = []; for (let m = 6 * 60; m <= 20 * 60; m += 15) opts.push(m);
  const now = snap(nowMin()) - 60;
  openSheet(`<h3>${role === "MD" ? "🏥 Log Medical Director time" : "🎓 Log APD time"}</h3>
    <div class="field"><label>Date</label><input type="date" id="lgDate" value="${date}"></div>
    <div class="row"><div class="field grow"><label>Start</label><select id="lgStart">${opts.map((m) => `<option value="${m}" ${m === Math.max(360, Math.min(1200, now)) ? "selected" : ""}>${C.fmtTime(m)}</option>`).join("")}</select></div>
    <div class="field grow"><label>Length</label><select id="lgDur">${[15, 30, 45, 60, 75, 90, 120, 150, 180, 240, 300, 360, 480].map((m) => `<option value="${m}" ${m === 60 ? "selected" : ""}>${C.fmtDuration(m)}</option>`).join("")}</select></div></div>
    <div class="field"><label>What did you do?</label><input id="lgText" placeholder="e.g. GME meeting"></div>
    <button class="btn primary block" id="lgSave">Save</button>`);
  $("#lgSave").onclick = () => {
    const d = $("#lgDate").value || date;
    const s = { id: uid(d), type: role, start: Number($("#lgStart").value), dur: Number($("#lgDur").value), status: "scheduled", comment: $("#lgText").value.trim() };
    putSlot(d, s); closeSheet(); render(); toast(`Logged ${C.fmtDuration(s.dur)} of ${role} time`);
  };
}

/* ================================================================ CME */
// state.cme = { entries: { id: {…activity, updatedAt, deleted?} }, cfg: { blockStart, certs, oneTime:{mate,ps}, updatedAt } }
// Requirements (Nov 2026): ABPN continuing certification per 3-year block — 90 Category 1 CME (16 of them
// self-assessment, or satisfied by article exams), 1 PIP activity, 20 article exams per certification, and a
// one-time patient-safety activity. Utah DOPL DO license (renews May 31 of even years) — 40 hours per 2-year
// cycle, ≥34 Category 1, 3.5 h controlled-substance prescribing, one 0.5 h suicide-prevention course.
// DEA MATE Act — one-time 8 hours on substance use disorders.
const CME_TAGS = [
  ["sa", "Self-assessment (SA-CME)"],
  ["pip", "PIP / improvement in practice"],
  ["ps", "Patient safety"],
  ["cs", "Controlled-substance prescribing"],
  ["suicide", "Suicide prevention"],
  ["sud", "Substance use disorders (DEA MATE)"],
  ["article", "ABPN article exams"],
];
const CME_CAT = { 1: "Category 1", 2: "Category 2", 0: "No CME credit" };
const cmeStore = () => (state.cme ||= { entries: {}, cfg: { blockStart: new Date().getFullYear(), certs: 2, oneTime: {}, updatedAt: 0 } });
const cmeCfg = () => { const c = cmeStore().cfg ||= { blockStart: new Date().getFullYear(), certs: 2, oneTime: {}, updatedAt: 0 }; c.oneTime ||= {}; return c; };
const cmeList = () => Object.values(cmeStore().entries).filter((e) => e && !e.deleted).sort((a, b) => (b.date || "").localeCompare(a.date || "") || (b.updatedAt || 0) - (a.updatedAt || 0));
function cmePut(e) { cmeStore().entries[e.id] = { ...e, updatedAt: Date.now() }; changed(); }
function cmeCfgSet(patch) { Object.assign(cmeCfg(), patch, { updatedAt: Date.now() }); changed(); }
// Utah DO licenses renew May 31 of even years: the cycle runs Jun 1 (even year) → May 31 (next even year)
function doplCycle(today = todayStr()) {
  const y = Number(today.slice(0, 4)), endY = y % 2 === 0 && today <= `${y}-05-31` ? y : y % 2 === 0 ? y + 2 : y + 1;
  return { start: `${endY - 2}-06-01`, end: `${endY}-05-31` };
}
function cmeTotals(from, to) {
  const t = { all: 0, cat1: 0, articles: 0, pip: 0, ps: 0 }; CME_TAGS.forEach(([k]) => { if (!(k in t)) t[k] = 0; });
  for (const e of cmeList()) {
    if (from && e.date < from || to && e.date > to) continue;
    const cr = Number(e.credits) || 0, cat = Number(e.cat ?? 1);
    if (cat) t.all += cr; if (cat === 1) t.cat1 += cr;
    for (const k of e.tags || []) {
      if (k === "article") t.articles += Number(e.articles) || 0;
      else if (k === "pip" || k === "ps") t[k] += 1;
      else t[k] += cr;
    }
  }
  return t;
}
const fmtCr = (n) => (Math.round(n * 100) / 100).toLocaleString();
function cmeBar(label, have, need, { unit = "credits", note = "", done = have >= need } = {}) {
  const pct = Math.min(100, need ? (have / need) * 100 : 0);
  return `<div class="cme-req ${done ? "met" : ""}">
    <div class="cme-req-top"><span>${label}</span><b>${done ? "✓ " : ""}${fmtCr(have)} / ${fmtCr(need)} <small>${unit}</small></b></div>
    <div class="cme-track"><span style="width:${done ? 100 : pct}%"></span></div>${note ? `<div class="cme-note">${note}</div>` : ""}</div>`;
}
function renderCme() {
  const today = todayStr(), yr = today.slice(0, 4), cfg = cmeCfg(), list = cmeList();
  const year = cmeTotals(`${yr}-01-01`, `${yr}-12-31`);
  const bs = Number(cfg.blockStart) || Number(yr), be = bs + 2;
  const blk = cmeTotals(`${bs}-01-01`, `${be}-12-31`);
  const artNeed = 20 * (Number(cfg.certs) || 1), saByArticles = blk.articles >= artNeed;
  const cyc = doplCycle(today), dopl = cmeTotals(cyc.start, cyc.end);
  const daysLeft = Math.round((new Date(cyc.end + "T12:00") - new Date(today + "T12:00")) / 864e5);
  const allTime = cmeTotals();
  const ot = cfg.oneTime;
  const mateDone = !!ot.mate?.done || allTime.sud >= 8, psDone = !!ot.ps?.done || allTime.ps >= 1;
  const tagChips = (e) => (e.tags || []).map((k) => `<span class="cme-tag t-${k}">${esc((CME_TAGS.find((x) => x[0] === k) || [k, k])[1].replace(/ \(.*\)/, ""))}${k === "article" && e.articles ? ` ×${e.articles}` : ""}</span>`).join("");
  let lastYear = "";
  const rows = list.map((e) => {
    const y = (e.date || "").slice(0, 4), head = y !== lastYear ? `<div class="cme-year">${y || "No date"} <span class="muted">${fmtCr(cmeTotals(`${y}-01-01`, `${y}-12-31`).all)} credits</span></div>` : "";
    lastYear = y;
    return `${head}<button class="cme-row" data-cmeedit="${esc(e.id)}">
      <span class="cme-when">${e.date ? C.fmtUsDate(e.date) : "—"}</span>
      <span class="cme-what"><b>${esc(e.title || "Untitled")}</b><small>${esc([e.provider, e.location].filter(Boolean).join(" · "))}</small><span class="cme-tags">${tagChips(e)}</span></span>
      <span class="cme-cr"><b>${fmtCr(Number(e.credits) || 0)}</b><small>${CME_CAT[Number(e.cat ?? 1)]}</small></span></button>`;
  }).join("");
  const oneTime = (key, icon, title, rule, done, auto) => {
    const r = ot[key] || {};
    return done ? `<button class="cme-once done" data-onetime="${key}"><span>✓ ${icon} <b>${title}</b></span><small>${r.done ? `Done${r.date ? ` ${C.fmtUsDate(r.date)}` : ""}${r.where ? ` · ${esc(r.where)}` : ""}` : auto} — nothing more to do, ever.</small></button>`
      : `<button class="cme-once" data-onetime="${key}"><span>${icon} <b>${title}</b> <em>not recorded yet</em></span><small>${rule}</small><span class="btn sm">Record it</span></button>`;
  };
  return `<div class="page">
  <div class="card cme-head">
    <div class="cx-alert-slot">${cxAlertHtml()}</div>
    <div><h3 style="margin:0">🎓 ${yr} CME</h3><div class="muted">About 30 a year keeps you on pace for ABPN's 90 per block.</div></div>
    <button class="btn primary" data-cmeadd="1">+ Add CME</button>
    ${cmeBar(`This year`, year.all, 30, { note: year.cat1 < year.all ? `${fmtCr(year.cat1)} of these are Category 1` : "" })}
  </div>
  <div class="cme-grid">
    <div class="card"><h3 style="margin-top:0">ABPN certification <span class="muted">${bs}–${be} block</span></h3>
      ${cmeBar("Category 1 CME", blk.cat1, 90, { note: `≈30 a year · ${be - Number(yr) >= 0 ? `${be - Number(yr) + 1} year${be - Number(yr) ? "s" : ""} left in this block` : "block ended — update the start year below"}` })}
      ${cmeBar("Self-assessment CME", saByArticles ? 16 : blk.sa, 16, { done: saByArticles || blk.sa >= 16, note: saByArticles ? "Covered by your article exams this block" : "Or: finish your article exams this block" })}
      ${cmeBar("PIP activity", blk.pip, 1, { unit: "activity", note: "Chart-review (clinical) or feedback module" })}
      ${cmeBar("Article exams (ABCC)", blk.articles, artNeed, { unit: "articles", note: `20 per certification × ${cfg.certs || 1}` })}
    </div>
    <div class="card"><h3 style="margin-top:0">Utah DOPL license <span class="muted">due ${C.fmtUsDate(cyc.end)}</span></h3>
      ${cmeBar("Total CME", dopl.all, 40, { unit: "hours", note: `Cycle ${C.fmtUsDate(cyc.start)} – ${C.fmtUsDate(cyc.end)} · ${daysLeft} days left` })}
      ${cmeBar("Category 1", dopl.cat1, 34, { unit: "hours", note: "AOA or ACCME Category 1" })}
      ${cmeBar("Controlled-substance prescribing", dopl.cs, 3.5, { unit: "hours", note: "DOPL-approved course, for your controlled-substance license" })}
      ${cmeBar("Suicide prevention", dopl.suicide, 0.5, { unit: "hours", note: "One of DOPL's three 0.5-hour online courses" })}
    </div>
  </div>
  <div class="card"><h3 style="margin-top:0">CME log <span class="muted">${list.length} activit${list.length === 1 ? "y" : "ies"}</span></h3>
    ${rows || `<p class="muted">Nothing logged yet. Tap <b>+ Add CME</b> after each conference, course or article set.</p>`}
  </div>
  <div class="card cme-onetime"><h3 style="margin-top:0">Do once, then forget it</h3>
    ${oneTime("mate", "💊", "DEA substance-use training (MATE Act)", "8 hours on treating opioid/substance use disorders, once — needed by your first DEA renewal after June 27, 2023. Earlier training (including old X-waiver training) counts.", mateDone, `${fmtCr(allTime.sud)} hours logged`)}
    ${oneTime("ps", "🛡️", "ABPN patient safety activity", "One patient-safety activity, once (for diplomates whose first CC block began in 2017 or later).", psDone, "Logged in your CME")}
  </div>
  <div class="card"><h3 style="margin-top:0">My cycles</h3>
    <div class="row" style="flex-wrap:wrap;gap:12px">
      <label>ABPN block starts <select id="cmeBlock">${Array.from({ length: 9 }, (_, i) => Number(yr) - 4 + i).map((y) => `<option ${y === bs ? "selected" : ""}>${y}</option>`).join("")}</select></label>
      <label>ABPN certifications <select id="cmeCerts"><option value="1" ${cfg.certs == 1 ? "selected" : ""}>1 (child &amp; adolescent only)</option><option value="2" ${cfg.certs == 2 ? "selected" : ""}>2 (general + child &amp; adolescent)</option></select></label>
    </div>
    <p class="help">Your block years are on your ABPN Physician Folio. Requirements as of Nov 2026 — ABPN continuing certification, Utah DOPL (R156-68-304), and the DEA MATE Act.</p>
  </div>
  ${renderCxCard()}
  ${renderCxPlanCard()}</div>`;
}
function openCmeSheet(id) {
  const e = id ? { ...cmeStore().entries[id] } : { id: uid(todayStr()).replace("~", "~cme"), date: todayStr(), cat: 1, credits: "", tags: [] };
  const draw = () => {
    const tags = new Set(e.tags || []);
    openSheet(`
      <h3>${id ? "Edit CME" : "Add CME"}</h3>
      <div class="cme-form">
        <label class="wide">Title / topic<input id="cTitle" value="${esc(e.title || "")}" placeholder="e.g. AACAP Annual Meeting"></label>
        <label>Date<input id="cDate" type="date" value="${esc(e.date || "")}"></label>
        <label>Credits<input id="cCredits" type="number" inputmode="decimal" step="0.25" min="0" value="${esc(String(e.credits ?? ""))}" placeholder="e.g. 6.5"></label>
        <label>Provider / sponsor<input id="cProvider" value="${esc(e.provider || "")}" placeholder="e.g. AACAP, APA, UpToDate"></label>
        <label>Location<input id="cLocation" value="${esc(e.location || "")}" placeholder="City, or Online"></label>
        <label class="wide">Credit type<span class="seg cme-cat">${[1, 2, 0].map((c) => `<button type="button" class="${Number(e.cat ?? 1) === c ? "on" : ""}" data-ccat="${c}">${CME_CAT[c]}</button>`).join("")}</span></label>
        <div class="wide"><div class="lbl">Also counts toward</div><div class="cme-checks">${CME_TAGS.map(([k, n]) => `<label class="check"><input type="checkbox" data-ctag="${k}" ${tags.has(k) ? "checked" : ""}> ${n}</label>`).join("")}</div></div>
        <label ${tags.has("article") ? "" : "hidden"} id="cArtWrap">Article exams completed<input id="cArticles" type="number" min="0" step="1" value="${esc(String(e.articles ?? ""))}"></label>
        <label class="wide">Certificate / link<input id="cCert" value="${esc(e.cert || "")}" placeholder="Where the certificate is saved"></label>
        <label class="wide">Notes<textarea id="cNotes" rows="2">${esc(e.notes || "")}</textarea></label>
      </div>
      <div class="row" style="margin-top:12px;gap:8px">
        <button class="big-done" id="cSave">Save</button>
        ${id ? `<button class="btn" id="cDel">Delete</button>` : ""}
      </div>`);
    const sh = $("#sheet");
    const grab = () => { e.title = $("#cTitle", sh).value.trim(); e.date = $("#cDate", sh).value; e.credits = Number($("#cCredits", sh).value) || 0; e.provider = $("#cProvider", sh).value.trim(); e.location = $("#cLocation", sh).value.trim(); e.cert = $("#cCert", sh).value.trim(); e.notes = $("#cNotes", sh).value.trim(); e.articles = Number($("#cArticles", sh).value) || 0; e.tags = $$("[data-ctag]", sh).filter((x) => x.checked).map((x) => x.dataset.ctag); };
    $$("[data-ccat]", sh).forEach((b) => b.onclick = () => { grab(); e.cat = Number(b.dataset.ccat); draw(); });
    $('[data-ctag="article"]', sh).onchange = (ev) => { $("#cArtWrap", sh).hidden = !ev.target.checked; };
    $("#cSave", sh).onclick = () => { grab(); if (!e.title && !e.credits) { toast("Add a title or credits first"); return; } cmePut(e); closeSheet(); render(); toast(id ? "Saved" : `Added ${fmtCr(e.credits)} credit${e.credits === 1 ? "" : "s"} 🎓`); };
    if (id) $("#cDel", sh).onclick = () => { if (!confirm("Delete this CME activity?")) return; cmePut({ ...cmeStore().entries[id], deleted: true }); closeSheet(); render(); };
  };
  draw();
}
function openOneTimeSheet(key) {
  const r = { ...(cmeCfg().oneTime[key] || {}) };
  const title = key === "mate" ? "💊 DEA substance-use training (MATE Act)" : "🛡️ ABPN patient safety activity";
  openSheet(`
    <h3>${title}</h3>
    <div class="sub">${key === "mate" ? "One-time, 8 hours. If you can't find your certificate, retaking an 8-hour course is the simple fix — DEA only asks you to attest, but keep the certificate." : "One-time. ABPN lists approved activities in your Physician Folio."}</div>
    <div class="cme-form">
      <label class="wide check" style="font-weight:800"><input type="checkbox" id="oDone" ${r.done ? "checked" : ""}> I've completed this</label>
      <label>Date completed<input id="oDate" type="date" value="${esc(r.date || "")}"></label>
      <label>Where / course<input id="oWhere" value="${esc(r.where || "")}" placeholder="${key === "mate" ? "e.g. ASAM 8-hour course" : "e.g. APA patient safety module"}"></label>
      <label class="wide">Certificate / notes<textarea id="oNotes" rows="2">${esc(r.notes || "")}</textarea></label>
    </div>
    <button class="big-done" id="oSave" style="margin-top:12px">Save</button>`);
  const sh = $("#sheet");
  $("#oSave", sh).onclick = () => {
    const rec = { done: $("#oDone", sh).checked, date: $("#oDate", sh).value, where: $("#oWhere", sh).value.trim(), notes: $("#oNotes", sh).value.trim() };
    cmeCfgSet({ oneTime: { ...cmeCfg().oneTime, [key]: rec } }); closeSheet(); render();
    if (rec.done) FX.celebrateNote(innerWidth / 2, innerHeight / 2);
  };
}

/* ---------------------------------------------------------------- CME expenses */
// state.cme.exp[id] = { id, date, desc, location, cat, amount, submitted, submittedOn, updatedAt, deleted? }
// state.cme.budget[year] = { amount, updatedAt }. Expenses must be submitted within 7 days of purchase.
const CX_CATS = [
  ["conf", "🎤 Conference registration"],
  ["course", "💻 Course / online CME"],
  ["travel", "✈️ Travel (air, car, mileage)"],
  ["lodging", "🏨 Lodging"],
  ["meals", "🍽️ Meals"],
  ["books", "📚 Books"],
  ["journals", "📰 Journals / subscriptions"],
  ["apps", "📱 Apps / references (UpToDate…)"],
  ["board", "🎓 Board / MOC fees (ABPN)"],
  ["license", "🪪 License / DEA fees"],
  ["member", "🤝 Memberships (AACAP, APA…)"],
  ["equip", "🖥️ Equipment / supplies"],
  ["other", "📦 Other"],
];
const CX_SUBMIT_DAYS = 7;
let cxYear = new Date().getFullYear(); // resets to the current year each time the app opens
const cxExp = () => (cmeStore().exp ||= {});
const cxBudgets = () => (cmeStore().budget ||= {});
const cxReal = (x) => x && !x.deleted && (Number(x.amount) > 0 || (x.desc || "").trim() || (x.location || "").trim());
const cxList = (y) => Object.values(cxExp()).filter((x) => x && !x.deleted && (y == null || (x.date || "").slice(0, 4) === String(y)))
  .sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || (a.createdAt || 0) - (b.createdAt || 0));
const cxDue = (x) => C.addDays(x.date || todayStr(), CX_SUBMIT_DAYS);
const cxDaysLeft = (x, today = todayStr()) => Math.round((new Date(cxDue(x) + "T12:00") - new Date(today + "T12:00")) / 864e5);
function cxPending() {
  const list = Object.values(cxExp()).filter((x) => cxReal(x) && !x.submitted);
  const overdue = list.filter((x) => cxDaysLeft(x) < 0).length, soon = list.filter((x) => { const d = cxDaysLeft(x); return d >= 0 && d <= 2; }).length;
  const oldest = list.sort((a, b) => (a.date || "").localeCompare(b.date || ""))[0];
  return { n: list.length, overdue, soon, oldest };
}
function cxPut(x) { cxExp()[x.id] = { ...x, updatedAt: Date.now() }; changed(); }
const usd = (n) => (Number(n) || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
function cxStatus(x) {
  if (x.submitted) return { cls: "ok", txt: `✓ Submitted${x.submittedOn ? ` ${C.fmtUsDate(x.submittedOn).slice(0, 5)}` : ""}` };
  if (!cxReal(x)) return { cls: "", txt: "" };
  const d = cxDaysLeft(x);
  if (d < 0) return { cls: "late", txt: `⚠️ ${-d} day${d === -1 ? "" : "s"} overdue` };
  if (d === 0) return { cls: "soon", txt: "⏰ Submit today" };
  if (d <= 2) return { cls: "soon", txt: `⏰ ${d} day${d === 1 ? "" : "s"} left` };
  return { cls: "wait", txt: `Submit by ${C.fmtUsDate(cxDue(x)).slice(0, 5)}` };
}
function cxRow(x) {
  const st = cxStatus(x);
  return `<div class="cx-row ${x.submitted ? "done" : st.cls} ${x.nonCme ? "nc" : ""}" data-cxid="${esc(x.id)}">
    <label class="cx-sub" title="Submitted for reimbursement"><input type="checkbox" data-cxf="submitted" ${x.submitted ? "checked" : ""}><span>Submitted</span></label>
    <label class="cx-nc" title="Non-CME: paid by the hospital, not taken out of your CME money"><input type="checkbox" data-cxf="nonCme" ${x.nonCme ? "checked" : ""}><span>Non-CME</span></label>
    <input class="cx-date" type="date" data-cxf="date" value="${esc(x.date || "")}" aria-label="Date">
    <input class="cx-desc" data-cxf="desc" value="${esc(x.desc || "")}" placeholder="What was it?" aria-label="Description">
    <input class="cx-loc" data-cxf="location" value="${esc(x.location || "")}" placeholder="Where / vendor" aria-label="Location">
    <select class="cx-cat" data-cxf="cat" aria-label="Category">${CX_CATS.map(([k, n]) => `<option value="${k}" ${(x.cat || "conf") === k ? "selected" : ""}>${n}</option>`).join("")}</select>
    <label class="cx-amt"><span>$</span><input type="number" inputmode="decimal" step="0.01" min="0" data-cxf="amount" value="${x.amount === "" || x.amount == null ? "" : Number(x.amount).toFixed(2)}" placeholder="0.00" aria-label="Amount"></label>
    <span class="cx-stat ${st.cls}">${st.txt}</span>
    <button class="cx-del" data-cxdel="${esc(x.id)}" aria-label="Delete expense" title="Delete">✕</button>
  </div>`;
}
function cxSummaryHtml() {
  const y = String(cxYear), list = cxList(y).filter(cxReal);
  const amt = (x) => Number(x.amount) || 0, cme = list.filter((x) => !x.nonCme);
  const spent = cme.reduce((t, x) => t + amt(x), 0), nonCme = list.filter((x) => x.nonCme).reduce((t, x) => t + amt(x), 0);
  const unsent = list.filter((x) => !x.submitted).reduce((t, x) => t + (Number(x.amount) || 0), 0);
  const b = cxBudgets()[y], allot = b && b.amount !== "" && b.amount != null ? Number(b.amount) : null;
  const left = allot == null ? null : allot - spent, pct = allot ? Math.min(100, (spent / allot) * 100) : 0;
  const byCat = CX_CATS.map(([k, n]) => [n, cme.filter((x) => (x.cat || "conf") === k).reduce((t, x) => t + (Number(x.amount) || 0), 0)]).filter((c) => c[1] > 0).sort((a, b) => b[1] - a[1]);
  return `<div class="cx-money">
      <div class="cx-box"><small>CME spent</small><b>${usd(spent)}</b></div>
      <div class="cx-box ${left == null ? "" : left < 0 ? "neg" : "pos"}"><small>Left for ${y}</small><b>${left == null ? "—" : usd(left)}</b></div>
      <div class="cx-box ${unsent ? "warn" : ""}"><small>Not submitted</small><b>${usd(unsent)}</b></div>
    </div>
    ${allot ? `<div class="cme-req ${left < 0 ? "over" : ""}"><div class="cme-track"><span style="width:${pct}%"></span></div><div class="cme-note">${Math.round((spent / allot) * 100)}% of ${usd(allot)} used${left < 0 ? ` — ${usd(-left)} over` : ""}</div></div>`
      : `<p class="help" style="margin:8px 0 0">Enter your ${y} allotment to see what's left.</p>`}
    ${byCat.length || nonCme ? `<div class="cx-cats">${byCat.map(([n, v]) => `<span class="cme-tag">${n.replace(/ \(.*\)/, "")} <b>${usd(v)}</b></span>`).join("")}${nonCme ? `<span class="cme-tag cx-nc-tag">🏥 Non-CME (hospital pays) <b>${usd(nonCme)}</b></span>` : ""}</div>` : ""}`;
}
function cxAlertHtml() {
  const p = cxPending(); if (!p.n) return "";
  return `<button class="cx-alert ${p.overdue ? "late" : p.soon ? "soon" : ""}" data-cxjump="1"><i>🧾</i><em><b>${p.n} CME expense${p.n === 1 ? "" : "s"} to submit</b>${p.overdue ? ` · ${p.overdue} overdue` : p.soon ? ` · ${p.soon} due soon` : ""}</em><span>View ›</span></button>`;
}
function renderCxCard() {
  const y = cxYear, years = new Set([new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1, y]);
  Object.values(cxExp()).forEach((x) => { if (x && !x.deleted && x.date) years.add(Number(x.date.slice(0, 4))); });
  const b = cxBudgets()[String(y)], rows = cxList(y);
  const otherYrs = cxPending().n - rows.filter((x) => cxReal(x) && !x.submitted).length;
  return `<div class="card cx-card" id="cxCard">
    <h3 style="margin-top:0">🧾 CME expenses <span class="muted">submit within ${CX_SUBMIT_DAYS} days of purchase</span></h3>
    <p class="help" style="margin:-4px 0 10px">Check <b>Non-CME</b> for things the hospital pays outside your CME money (like memberships) — they still need submitting, but aren't subtracted from your allotment.</p>
    <div class="cx-top">
      <label>Year<select id="cxYear">${[...years].sort().map((v) => `<option ${v === y ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <label>CME money allotted<span class="cx-amt"><span>$</span><input id="cxBudget" type="number" inputmode="decimal" step="0.01" min="0" value="${b && b.amount != null ? esc(String(b.amount)) : ""}" placeholder="0.00"></span></label>
    </div>
    <div id="cxSummary">${cxSummaryHtml()}</div>
    ${otherYrs > 0 ? `<p class="cx-other">🧾 ${otherYrs} unsubmitted expense${otherYrs === 1 ? " is" : "s are"} in another year — pick it above.</p>` : ""}
    <div class="cx-sheet">
      <div class="cx-row cx-headrow"><span>Sent</span><span>Non-CME</span><span>Date</span><span>Description</span><span>Location / vendor</span><span>Category</span><span>Amount</span><span>Status</span><span></span></div>
      ${rows.map(cxRow).join("") || `<p class="muted cx-empty">No ${y} expenses yet.</p>`}
    </div>
    <button class="btn primary" data-cxadd="1" style="margin-top:10px">+ Add expense</button>
  </div>`;
}
/* ---------------------------------------------------------------- CME expected expenses (planner) */
// state.cme.plan[id] = { id, year, date?, desc, cat, amount, nonCme, createdAt, updatedAt, deleted? }
// Separate from real expenses: "Expected left" = (allotment − CME spent) − planned CME amounts.
const cxPlans = () => (cmeStore().plan ||= {});
const cxPlanList = (y) => Object.values(cxPlans()).filter((x) => x && !x.deleted && String(x.year) === String(y))
  .sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || (a.createdAt || 0) - (b.createdAt || 0));
function cxPlanPut(x) { cxPlans()[x.id] = { ...x, updatedAt: Date.now() }; changed(); }
function cxYearMoney(y) {
  const amt = (x) => Number(x.amount) || 0;
  const spent = cxList(y).filter((x) => cxReal(x) && !x.nonCme).reduce((t, x) => t + amt(x), 0);
  const b = cxBudgets()[String(y)], allot = b && b.amount !== "" && b.amount != null ? Number(b.amount) : null;
  const plans = cxPlanList(y), planned = plans.filter((x) => !x.nonCme).reduce((t, x) => t + amt(x), 0);
  const plannedNc = plans.filter((x) => x.nonCme).reduce((t, x) => t + amt(x), 0);
  const left = allot == null ? null : allot - spent;
  return { allot, spent, left, planned, plannedNc, expected: left == null ? null : left - planned };
}
function cxPlanRow(x) {
  return `<div class="cx-row cx-plan-row ${x.nonCme ? "nc" : ""}" data-pxid="${esc(x.id)}">
    <button class="cx-bought" data-pxbought="${esc(x.id)}" title="I bought it — move it to my expenses">✓<span>Bought</span></button>
    <label class="cx-nc" title="Non-CME: the hospital pays, not your CME money"><input type="checkbox" data-pxf="nonCme" ${x.nonCme ? "checked" : ""}><span>Non-CME</span></label>
    <input class="cx-date" type="date" data-pxf="date" value="${esc(x.date || "")}" aria-label="Expected date (optional)">
    <input class="cx-desc" data-pxf="desc" value="${esc(x.desc || "")}" placeholder="What's coming up?" aria-label="Description">
    <input class="cx-loc" data-pxf="location" value="${esc(x.location || "")}" placeholder="Where / vendor" aria-label="Location">
    <select class="cx-cat" data-pxf="cat" aria-label="Category">${CX_CATS.map(([k, n]) => `<option value="${k}" ${(x.cat || "conf") === k ? "selected" : ""}>${n}</option>`).join("")}</select>
    <label class="cx-amt"><span>$</span><input type="number" inputmode="decimal" step="0.01" min="0" data-pxf="amount" value="${x.amount === "" || x.amount == null ? "" : Number(x.amount).toFixed(2)}" placeholder="0.00" aria-label="Expected amount"></label>
    <span class="cx-stat">${x.date ? `Expected ${C.fmtUsDate(x.date).slice(0, 5)}` : "Date TBD"}</span>
    <button class="cx-del" data-pxdel="${esc(x.id)}" aria-label="Delete planned expense" title="Delete">✕</button>
  </div>`;
}
function cxPlanSummaryHtml() {
  const y = cxYear, m = cxYearMoney(y);
  return `<div class="cx-money">
      <div class="cx-box"><small>Left now</small><b>${m.left == null ? "—" : usd(m.left)}</b></div>
      <div class="cx-box warn"><small>Expected CME</small><b>${usd(m.planned)}</b></div>
      <div class="cx-box ${m.expected == null ? "" : m.expected < 0 ? "neg" : "pos"}"><small>Expected left</small><b>${m.expected == null ? "—" : usd(m.expected)}</b></div>
    </div>
    ${m.expected == null ? `<p class="help" style="margin:8px 0 0">Enter your ${y} allotment above to see what's expected to be left.</p>`
      : m.expected < 0 ? `<p class="cx-other" style="color:#d32f2f">⚠️ These plans run ${usd(-m.expected)} over your ${y} CME money.</p>` : ""}
    ${m.plannedNc ? `<div class="cx-cats"><span class="cme-tag cx-nc-tag">🏥 Expected Non-CME (hospital pays) <b>${usd(m.plannedNc)}</b></span></div>` : ""}`;
}
function renderCxPlanCard() {
  const y = cxYear, rows = cxPlanList(y), next = new Date().getFullYear() + 1;
  return `<div class="card cx-card" id="cxPlanCard">
    <h3 style="margin-top:0">📅 Expected expenses <span class="muted">${y} plan</span></h3>
    <p class="help" style="margin:-4px 0 10px">Plan what's coming${y < next ? ` — switch the year above to <b>${next}</b> to plan next year` : ""}. These don't count as spent. Tap <b>✓ Bought</b> when you buy one and it moves into your expenses.</p>
    <div id="cxPlanSummary">${cxPlanSummaryHtml()}</div>
    <div class="cx-sheet">
      <div class="cx-row cx-headrow"><span>Bought</span><span>Non-CME</span><span>Expected date</span><span>Description</span><span>Location / vendor</span><span>Category</span><span>Amount</span><span>When</span><span></span></div>
      ${rows.map(cxPlanRow).join("") || `<p class="muted cx-empty">Nothing planned for ${y} yet.</p>`}
    </div>
    <button class="btn primary" data-pxadd="1" style="margin-top:10px">+ Add expected expense</button>
  </div>`;
}
function cxPlanAdd() {
  const x = { id: uid(`${cxYear}-01-01`).replace("~", "~px"), year: cxYear, date: "", desc: "", location: "", cat: "conf", amount: "", nonCme: false, createdAt: Date.now() };
  cxPlanPut(x); cmeRerender();
  const row = $(`.cx-row[data-pxid="${CSS.escape(x.id)}"]`);
  if (row) { row.scrollIntoView({ block: "center", behavior: "smooth" }); row.querySelector(".cx-desc")?.focus({ preventScroll: true }); }
}
function cxPlanOnInput(e) {
  const f = e.target.dataset.pxf, row = e.target.closest(".cx-row"); if (!f || !row) return false;
  const x = { ...cxPlans()[row.dataset.pxid] }; if (!x.id) return true;
  if (f === "nonCme") x.nonCme = e.target.checked;
  else if (f === "amount") { x.amount = e.target.value === "" ? "" : Math.round(Number(e.target.value) * 100) / 100; if (x.amount !== "") e.target.value = x.amount.toFixed(2); }
  else x[f] = e.target.value;
  cxPlanPut(x);
  row.classList.toggle("nc", !!x.nonCme);
  row.querySelector(".cx-stat").textContent = x.date ? `Expected ${C.fmtUsDate(x.date).slice(0, 5)}` : "Date TBD";
  const s = $("#cxPlanSummary"); if (s) s.innerHTML = cxPlanSummaryHtml();
  return true;
}
function cxPlanBought(id) {
  const p = cxPlans()[id]; if (!p) return;
  const today = todayStr();
  const date = today; // bought now; the date can be changed in the row if it belongs to another year's fund
  const x = { id: uid(date).replace("~", "~cx"), date, desc: p.desc || "", location: p.location || "", cat: p.cat || "conf", amount: p.amount, nonCme: !!p.nonCme, submitted: false, createdAt: Date.now() };
  cxPut(x); cxPlanPut({ ...p, deleted: true });
  const was = cxYear; cxYear = Number(date.slice(0, 4)); cmeRerender();
  if (was !== cxYear) setTimeout(() => toast(`Bought today, so it's under ${cxYear} — change the date if it belongs to ${was}`, 4000), 3300);
  const row = $(`.cx-row[data-cxid="${CSS.escape(x.id)}"]`);
  if (row) { row.scrollIntoView({ block: "center" }); row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 1600); row.querySelector(".cx-date")?.focus({ preventScroll: true }); }
  toast("Moved to expenses — check the date and amount, then submit within 7 days 🧾", 3200);
}

function updateCmeBadge() {
  const b = $("#cmeBadge"); if (!b) return;
  const p = cxPending(); b.hidden = !p.n; b.textContent = p.n > 99 ? "99+" : String(p.n);
  b.classList.toggle("amber", !p.overdue);
}
// Refresh the totals and that row's status in place, so typing / tabbing between cells never loses focus
function cxRefresh(row) {
  const s = $("#cxSummary"); if (s) s.innerHTML = cxSummaryHtml();
  const ps = $("#cxPlanSummary"); if (ps) ps.innerHTML = cxPlanSummaryHtml();
  if (row) {
    const x = cxExp()[row.dataset.cxid]; if (!x) return;
    const st = cxStatus(x);
    row.className = `cx-row ${x.submitted ? "done" : st.cls} ${x.nonCme ? "nc" : ""}`;
    const el = row.querySelector(".cx-stat"); el.className = `cx-stat ${st.cls}`; el.textContent = st.txt;
  }
  const a = $(".cme-head .cx-alert-slot"); if (a) a.innerHTML = cxAlertHtml();
  updateCmeBadge();
  if (ui.page === "calendar") renderDaybar();
}
function cxAdd() {
  const today = todayStr(), d = String(cxYear) === today.slice(0, 4) ? today : `${cxYear}-01-01`;
  const last = cxList().filter(cxReal).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
  const x = { id: uid(d).replace("~", "~cx"), date: d, desc: "", location: "", cat: last?.cat || "conf", amount: "", submitted: false, createdAt: Date.now() };
  cxPut(x); cmeRerender();
  const row = $(`.cx-row[data-cxid="${CSS.escape(x.id)}"]`);
  if (row) { row.scrollIntoView({ block: "center", behavior: "smooth" }); row.querySelector(".cx-desc")?.focus({ preventScroll: true }); }
}
function cxOnInput(e) {
  const f = e.target.dataset.cxf, row = e.target.closest(".cx-row"); if (!f || !row) return false;
  const x = { ...cxExp()[row.dataset.cxid] }; if (!x.id) return true;
  if (f === "nonCme") { x.nonCme = e.target.checked; cxPut(x); cxRefresh(row); toast(x.nonCme ? "Non-CME — not taken out of your CME money" : "Counts toward your CME money"); return true; }
  if (f === "submitted") {
    x.submitted = e.target.checked; x.submittedOn = x.submitted ? todayStr() : "";
    cxPut(x); cxRefresh(row);
    if (x.submitted) { const r = e.target.getBoundingClientRect(); FX.celebrateNote(r.left + r.width / 2, r.top); toast(cxPending().n ? `Submitted ✓ · ${cxPending().n} left to submit` : "All CME expenses submitted 🎉"); }
    return true;
  }
  x[f] = f === "amount" ? (e.target.value === "" ? "" : Math.round(Number(e.target.value) * 100) / 100) : e.target.value;
  if (f === "date" && !x.date) x.date = todayStr();
  if (f === "amount" && x.amount !== "") e.target.value = Number(x.amount).toFixed(2);
  cxPut(x); cxRefresh(row);
  return true;
}
function cmeRerender() {
  const sc = $("#main .page")?.scrollTop; render();
  if (sc != null) { const p = $("#main .page"); if (p) p.scrollTop = sc; }
}
function cxJump() {
  const p = cxPending();
  if (p.oldest) cxYear = Number((p.oldest.date || todayStr()).slice(0, 4));
  ui.page = "cme"; persistUi(); render();
  const target = p.oldest ? $(`.cx-row[data-cxid="${CSS.escape(p.oldest.id)}"]`) : $("#cxCard");
  (target || $("#cxCard"))?.scrollIntoView({ block: "center" });
  if (target) { target.classList.add("flash"); setTimeout(() => target.classList.remove("flash"), 1600); }
}
// once a day, a gentle nudge when something is due today or already late
function cxDailyNudge() {
  const p = cxPending(), key = "rvu.cxNudge", today = todayStr();
  const dueToday = Object.values(cxExp()).filter((x) => cxReal(x) && !x.submitted && cxDaysLeft(x) === 0).length;
  if (!p.overdue && !dueToday) return;
  if (localStorage.getItem(key) === today) return;
  try { localStorage.setItem(key, today); } catch { /* private mode */ }
  setTimeout(() => toast(p.overdue ? `🧾 ${p.overdue} CME expense${p.overdue === 1 ? " is" : "s are"} past the 7-day submit window` : `🧾 Submit your CME expense today`, 4000), 1200);
}

/* ================================================================ ambient warnings */
// Both layers sit over the whole app and ignore taps/clicks. Their textures are drawn once (and only redrawn
// when the level changes); the pulsing is a plain opacity animation the browser handles cheaply.

// --- Wrap-up: last 5 minutes of the visit in progress -> a warm glow creeping in from the edges.
const WRAP_MS = 5 * 60000;
function currentWrapUp() {
  const today = todayStr();
  if (C.isDayOff(state, today)) return null;
  const now = Date.now(); let best = null;
  for (const s of C.resolveDay(state, today)) {
    if (!C.isPatient(s) || s.status === "canceled" || s.status === "noshow") continue;
    const left = slotEndMs(today, s) - now;
    if (left > 0 && left <= WRAP_MS && (!best || left < best.left)) best = { left, s };
  }
  return best;
}
function wrapUpTick() {
  const el = $("#wrapUp"); if (!el) return;
  const w = currentWrapUp();
  if (!w) { el.classList.remove("on", "last"); return; }
  const k = 1 - w.left / WRAP_MS; // 0 at five minutes left → 1 at the end
  el.style.setProperty("--w", k.toFixed(3));
  el.style.setProperty("--wp", `${(3.2 - 2 * k).toFixed(2)}s`);
  const sec = Math.ceil(w.left / 1000);
  $(".wrap-pill", el).innerHTML = `Wrap up <b>${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}</b>`;
  el.classList.toggle("last", w.left <= 60000);
  el.classList.add("on");
}
setInterval(wrapUpTick, 1000);

// --- Open notes: from 10 open notes a red, pulsing "injury" glow starts at the edges; by 20 it covers the
// screen. At 20+ it's thick enough that only a small clearing around the pointer/finger stays readable.
const DMG_START = 10, DMG_FULL = 20;
let dmgLevel = -1, dmgField = null;
function dmgNoiseField(w, h) {
  // smooth fractal noise, built once: lumpy, uneven edges instead of a perfect vignette
  const rnd = (x, y, o) => { const n = Math.sin(x * 127.1 + y * 311.7 + o * 74.7) * 43758.5453; return n - Math.floor(n); };
  const vnoise = (x, y, o) => { const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = rnd(xi, yi, o), b = rnd(xi + 1, yi, o), c = rnd(xi, yi + 1, o), d = rnd(xi + 1, yi + 1, o);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v; };
  const f = new Float32Array(w * h), mottle = new Float32Array(w * h), seed = Math.random() * 100;
  const fbm = (x, y, o, oct) => { let n = 0, amp = 0.5, fr = 1, tot = 0; for (let i = 0; i < oct; i++) { n += amp * vnoise(x * fr, y * fr, o + i); tot += amp; amp *= 0.5; fr *= 2.03; } return n / tot; };
  const sx = 4 / w, sy = 4 / h * (h / w) * 1.5;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    f[y * w + x] = fbm(x * sx, y * sy, seed, 5);                       // lumpy edge
    mottle[y * w + x] = fbm(x * sx * 2.6 + 50, y * sy * 2.6 + 50, seed + 20, 4); // darker blood clouds
  }
  return { w, h, f, mottle };
}
function drawDamage(cv, L) {
  const w = cv.width, h = cv.height;
  if (!dmgField || dmgField.w !== w) dmgField = dmgNoiseField(w, h);
  const ctx = cv.getContext("2d"), img = ctx.createImageData(w, h), px = img.data;
  const reach = 0.1 + L * 1.1;            // how far in from the edges the red has crept
  const maxA = 0.5 + L * 0.42;            // faint at 10 notes → near-opaque at 20
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (x / (w - 1)) * 2 - 1, dy = (y / (h - 1)) * 2 - 1;
    const edge = Math.max(Math.abs(dx), Math.abs(dy)) * 0.5 + Math.hypot(dx, dy) * 0.5 / 1.2; // ~1 at the rim, 0 centre
    const i = y * w + x, n = dmgField.f[i], m = dmgField.mottle[i];
    const depth = (1 - edge) + (n - 0.5) * 0.7;   // uneven, cloudy front
    let a = ss(0, 0.32, reach - depth) * maxA;
    if (L >= 1) a = 1;
    // deep crimson, darker toward the rim and in mottled clouds
    const dark = Math.min(1, ss(0.45, 0.8, m) * 0.7 + ss(0.3, 1, edge) * 0.35);
    const o = i * 4;
    px[o] = 205 - dark * 120; px[o + 1] = 8 - dark * 8; px[o + 2] = 12 - dark * 10;
    px[o + 3] = Math.round(a * 255);
  }
  ctx.putImageData(img, 0, 0);
}
function setDamage(n) {
  const el = $("#damage"); if (!el) return;
  const L = n < DMG_START ? -1 : Math.min(1, (n - DMG_START) / (DMG_FULL - DMG_START));
  const q = L < 0 ? -1 : Math.round(L * 20) / 20;
  if (q === dmgLevel) return;
  dmgLevel = q;
  el.classList.toggle("on", q >= 0);
  el.classList.toggle("full", q >= 1);
  if (q < 0) return;
  el.style.setProperty("--dp", `${(2.1 - q * 0.9).toFixed(2)}s`);
  drawDamage($("canvas", el), q);
}
// the clearing around the pointer / finger (only matters at full coverage)
{
  let raf = 0, mx = innerWidth / 2, my = innerHeight / 2;
  const put = () => { raf = 0; const el = $("#damage"); if (el) { el.style.setProperty("--mx", `${mx}px`); el.style.setProperty("--my", `${my}px`); } };
  const move = (x, y) => { mx = x; my = y; if (!raf && $("#damage")?.classList.contains("full")) raf = requestAnimationFrame(put); };
  addEventListener("pointermove", (e) => move(e.clientX, e.clientY), { passive: true });
  addEventListener("pointerdown", (e) => move(e.clientX, e.clientY), { passive: true });
  addEventListener("touchmove", (e) => { const t = e.touches[0]; if (t) move(t.clientX, t.clientY); }, { passive: true });
}

/* ================================================================ progress toast */
let progTimer;
function showProgress(date, before, after) {
  const el = $("#progressToast");
  const total = Math.max(after.expected, after.billed, 1);
  const segs = Array.from({ length: total }, (_, i) => `<span class="pseg ${i < before.billed ? "full" : i < after.billed ? "new" : ""}"></span>`).join("");
  const done = after.billed >= after.expected;
  el.innerHTML = `<div class="ptop"><span>${date === todayStr() ? "Today's notes" : dateShort(date)}</span><b>${after.billed} / ${after.expected}</b></div><div class="ptrack">${segs}</div>`;
  el.classList.toggle("complete", done);
  el.classList.remove("show"); void el.offsetWidth; el.classList.add("show");
  clearTimeout(progTimer);
  progTimer = setTimeout(() => el.classList.remove("show"), done ? 3400 : 2600);
}

/* ================================================================ live refresh (glow + now line) */
function tick() {
  if (ui.page !== "calendar" || drag.active) return;
  if (ui.view === "day" || ui.view === "week") {
    const wrap = $(".tl-wrap"); if (!wrap) return;
    const ppm = Number(wrap.dataset.ppm);
    const nl = $(".now-line"); if (nl) nl.style.top = `${(nowMin() - range.start) * ppm}px`;
    let changedAny = false;
    for (const el of $$(".slot[data-id]")) {
      const s = getSlot(el.dataset.date, el.dataset.id);
      if (!s) continue;
      const od = C.isPatient(s) && s.status === "scheduled" && slotEndMs(el.dataset.date, s) <= Date.now();
      if (od !== el.classList.contains("overdue")) { el.classList.toggle("overdue", od); changedAny = true; }
    }
    if (changedAny) renderDaybar();
  }
}
let lastDay = todayStr();
setInterval(() => {
  const t = todayStr();
  if (t !== lastDay) { lastDay = t; freezePast(); changed(); if (ui.page === "calendar") { ui.date = t; render(); } }
  tick();
}, 20000);

/* ================================================================ streaks & analytics */
function liveDates() {
  const out = [], t = todayStr();
  for (let d = state.settings.startDate; d <= t; d = C.addDays(d, 1)) out.push(d);
  return out;
}
function computeStreaks() {
  const t = todayStr();
  const res = { closer: { current: 0, best: 0 }, morning: { current: 0, best: 0 }, quick: { current: 0, best: 0 } };
  const days = [];
  for (const d of liveDates()) {
    if (C.isDayOff(state, d)) continue;
    const slots = C.resolveDay(state, d).filter((s) => C.isPatient(s) && s.status !== "canceled" && s.status !== "noshow");
    if (!slots.length) continue;
    const eod = C.parseYmd(d); eod.setHours(23, 59, 59, 999);
    const allDone = slots.every((s) => s.status === "billed" && (s.billedAt || 0) <= eod.getTime());
    const am = slots.filter((s) => s.start < 12 * 60), pm = slots.filter((s) => s.start >= 12 * 60);
    const pmStart = pm.length ? Math.min(...pm.map((s) => s.start)) : 13 * 60;
    const cut = C.parseYmd(d); cut.setHours(0, 0, 0, 0);
    const amDone = am.length ? am.every((s) => s.status === "billed" && s.billedAt <= cut.getTime() + pmStart * 60000) : null;
    const quick = slots.every((s) => s.status === "billed" && s.billedAt - slotEndMs(d, s) <= 60 * 60000);
    days.push({ d, allDone, amDone, quick, inProgress: d === t && !allDone });
  }
  const run = (key, skipNull) => {
    let cur = 0, best = 0, streak = 0;
    for (const x of days) {
      const v = x[key];
      if (v == null && skipNull) continue;
      if (v) { streak++; best = Math.max(best, streak); }
      else if (!x.inProgress) streak = 0;
    }
    cur = streak;
    return { current: cur, best };
  };
  res.closer = run("allDone");
  res.morning = run("amDone", true);
  res.quick = run("quick");
  return res;
}

function billedLive() {
  const out = [];
  for (const d of liveDates()) for (const s of C.resolveDay(state, d)) {
    if (C.isPatient(s) && s.status === "billed" && s.billedAt) out.push({ d, s, lagMin: (s.billedAt - slotEndMs(d, s)) / 60000, hour: new Date(s.billedAt).getHours() + new Date(s.billedAt).getMinutes() / 60 });
  }
  return out;
}

// stacked 99214 (bottom) / 99215 (top) bars per period, labelled with the 99215 share
function codeSplitChart(rows, labelOf, h = 170) {
  const bw = rows.length > 24 ? 30 : 44, w = Math.max(300, rows.length * bw), max = Math.max(...rows.map((r) => r.c214 + r.c215), 1);
  const every = bw >= 40 ? 1 : Math.ceil(rows.length / Math.max(1, Math.floor(w / 46)));
  let g = "";
  rows.forEach((r, i) => {
    const tot = r.c214 + r.c215, x = i * bw + bw * 0.14, bwid = bw * 0.72, cx = x + bw * 0.36, base = h - 20, scale = (h - 44) / max;
    const h214 = r.c214 * scale, h215 = r.c215 * scale, pct = tot ? Math.round((r.c215 / tot) * 100) : 0, lab = labelOf(r);
    g += `<g><title>${esc(lab)}: 99214 ${r.c214} · 99215 ${r.c215}${tot ? ` (${pct}% 99215)` : ""}</title>`;
    if (h214) g += `<rect x="${x}" y="${base - h214}" width="${bwid}" height="${h214}" rx="4" class="s214"></rect>`;
    if (h215) g += `<rect x="${x}" y="${base - h214 - h215}" width="${bwid}" height="${h215}" rx="4" class="s215"></rect>`;
    g += `</g>`;
    if (tot && bw >= 40) g += `<text x="${cx}" y="${base - h214 - h215 - 5}" text-anchor="middle">${pct}%</text>`;
    if (lab && i % every === 0) g += `<text x="${cx}" y="${h - 5}" text-anchor="middle">${esc(lab)}</text>`;
  });
  return `<div style="overflow-x:auto"><svg class="chart" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="width:${w}px;max-width:none">${g}</svg></div>`;
}
function barChart(values, labels, { h = 160, color = "var(--primary)", fmt = (v) => r1(v), highlight = -1 } = {}) {
  // fixed-width bars so text never stretches; the card scrolls sideways when there are many
  const bw = values.length > 24 ? 30 : 44, w = Math.max(300, values.length * bw), max = Math.max(...values, 0.0001);
  const every = bw >= 40 ? 1 : Math.ceil(values.length / Math.max(1, Math.floor(w / 46)));
  let bars = "";
  values.forEach((v, i) => {
    const bh = (v / max) * (h - 40);
    const x = i * bw + bw * 0.14, y = h - 20 - bh, cx = x + bw * 0.36;
    bars += `<rect x="${x}" y="${y}" width="${bw * 0.72}" height="${Math.max(bh, v ? 2 : 0)}" rx="6" fill="${i === highlight ? "var(--accent)" : color}"><title>${esc(labels[i])}: ${fmt(v)}</title></rect>`;
    if (v && bw >= 40) bars += `<text x="${cx}" y="${y - 5}" text-anchor="middle">${fmt(v)}</text>`;
    if (labels[i] && i % every === 0) bars += `<text x="${cx}" y="${h - 5}" text-anchor="middle">${esc(labels[i])}</text>`;
  });
  return `<div style="overflow-x:auto"><svg class="chart" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="width:${w}px;max-width:none">${bars}</svg></div>`;
}

function renderInsights() {
  const st = computeStreaks();
  const B = billedLive();
  const hrsFmt = (m) => (Math.abs(m) < 60 ? `${Math.round(m)} min` : `${r1(m / 60)} hr`);
  let body = `<h2>Habits & streaks</h2>
    <div class="streaks">
      <div class="streak"><span class="fire">🔥</span><small>Day closer</small><b>${st.closer.current}</b><p>days in a row with every note done by midnight · best ${st.closer.best}</p></div>
      <div class="streak"><span class="fire">🌅</span><small>Morning sweep</small><b>${st.morning.current}</b><p>days with AM notes done before the first PM patient · best ${st.morning.best}</p></div>
      <div class="streak"><span class="fire">⚡</span><small>Speed closer</small><b>${st.quick.current}</b><p>days with every note done within an hour of the visit · best ${st.quick.best}</p></div>
    </div>`;
  if (B.length < 3) {
    body += `<div class="card empty"><span class="e">🌱</span>Your note-timing analytics will grow here.<br>Every time you tap <b>Note done</b>, the app records when — after a few days you'll see when you finish notes fastest.</div>`;
  } else {
    const lags = B.map((x) => x.lagMin).sort((a, b) => a - b);
    const median = lags[Math.floor(lags.length / 2)];
    const sameDay = B.filter((x) => C.ymd(new Date(x.s.billedAt)) === x.d).length / B.length;
    const within1h = B.filter((x) => x.lagMin <= 60).length / B.length;
    const hours = Array.from({ length: 18 }, (_, i) => i + 6);
    const hc = hours.map((hh) => B.filter((x) => Math.floor(x.hour) === hh).length);
    const peak = hours[hc.indexOf(Math.max(...hc))];
    const wdLag = [1, 2, 3, 4, 5].map((wd) => { const xs = B.filter((x) => C.weekday(x.d) === wd); return xs.length ? xs.reduce((t, x) => t + Math.max(0, x.lagMin), 0) / xs.length / 60 : 0; });
    const typeLag = ["NP", "FU", "TH"].map((t) => { const xs = B.filter((x) => x.s.type === t); return xs.length ? xs.reduce((t2, x) => t2 + Math.max(0, x.lagMin), 0) / xs.length / 60 : 0; });
    const amLag = B.filter((x) => x.s.start < 720), pmLag = B.filter((x) => x.s.start >= 720);
    const avg = (xs) => (xs.length ? xs.reduce((t, x) => t + Math.max(0, x.lagMin), 0) / xs.length : 0);
    const bestWd = wdLag.indexOf(Math.min(...wdLag.filter((v) => v > 0)));
    const worstWd = wdLag.indexOf(Math.max(...wdLag));
    const insights = [
      ["⏰", `You close the most notes between <b>${C.fmtTime(peak * 60, { compact: true })}–${C.fmtTime((peak + 1) * 60, { compact: true })}</b>. That's your natural note window — protect it.`],
      ["⏱️", `Typical time from end of visit to note done: <b>${hrsFmt(median)}</b> (median).`],
      ["📅", `<b>${Math.round(sameDay * 100)}%</b> of notes are finished the same day; <b>${Math.round(within1h * 100)}%</b> within an hour.`],
      bestWd >= 0 && wdLag[worstWd] > 0 ? ["🏆", `Fastest day: <b>${C.DAY_NAMES[bestWd + 1]}</b> (${r1(wdLag[bestWd])} hr avg). Slowest: <b>${C.DAY_NAMES[worstWd + 1]}</b> (${r1(wdLag[worstWd])} hr).`] : null,
      amLag.length && pmLag.length ? ["🌗", `Morning visits wait <b>${hrsFmt(avg(amLag))}</b> on average; afternoon visits wait <b>${hrsFmt(avg(pmLag))}</b>.`] : null,
      typeLag[0] && typeLag[1] ? ["🆕", `New-patient notes take <b>${r1(typeLag[0])} hr</b> to close vs <b>${r1(typeLag[1])} hr</b> for follow-ups${typeLag[0] > typeLag[1] * 1.5 ? " — try blocking 20 minutes right after each NP" : ""}.`] : null,
    ].filter(Boolean);
    body += `<div class="kpis">
        <div class="kpi hero"><small>Notes tracked</small><b>${B.length}</b></div>
        <div class="kpi"><small>Median wait</small><b>${hrsFmt(median)}</b></div>
        <div class="kpi"><small>Same day</small><b>${Math.round(sameDay * 100)}%</b></div>
        <div class="kpi"><small>Within 1 hr</small><b>${Math.round(within1h * 100)}%</b></div>
      </div>
      <div class="card">${insights.map(([i, t]) => `<div class="insight"><i>${i}</i><div>${t}</div></div>`).join("")}</div>
      <div class="card"><h3 style="margin-top:0">When you finish notes</h3>${barChart(hc, hours.map((hh) => C.fmtTime(hh * 60, { compact: true }).replace("m", "")), { fmt: (v) => v, highlight: hours.indexOf(peak) })}</div>
      <div class="card"><h3 style="margin-top:0">Average hours until note done, by weekday</h3>${barChart(wdLag, ["Mon", "Tue", "Wed", "Thu", "Fri"], { color: "var(--accent-2)" })}</div>
      <div class="card"><h3 style="margin-top:0">By visit type (hours)</h3>${barChart(typeLag, ["New pt", "Follow-up", "Therapy"], { color: "var(--th)" })}</div>`;
  }
  // inbox tallies
  const last30 = Array.from({ length: 30 }, (_, i) => C.addDays(todayStr(), -29 + i));
  const tally = last30.map((d) => state.counters[d] || {});
  const sum = (k) => tally.reduce((t, c) => t + (c[k] || 0), 0);
  const inOf = (c, k) => c[k + "In"] ?? (["msg", "rx", "call"].includes(k) ? c[k] : 0) ?? 0; // older days only stored the count
  const sumIn = (k) => tally.reduce((t, c) => t + inOf(c, k), 0);
  const allIn = (c) => INBOX.reduce((t, x) => t + inOf(c, x.key), 0);
  const tallyDays = tally.filter((c) => allIn(c) > 0).length;
  if (inboxOn()) body += `<div class="card"><h3 style="margin-top:0">In-basket tally · last 30 days</h3>
    ${tallyDays ? `<div class="kpis">${INBOX.filter((x) => sumIn(x.key) || sum(x.key + "Done")).map((x) => `<div class="kpi"><small>${x.icon} ${x.name}</small><b>${sumIn(x.key)}</b><em>${r1(sumIn(x.key) / tallyDays)}/day · ${sum(x.key + "Done")} cleared</em></div>`).join("")}</div>
    ${barChart(tally.map(allIn), last30.map((d) => String(C.parseYmd(d).getDate())), { color: "var(--apd)", fmt: (v) => v })}`
    : `<p class="muted">Use the Inbox tab (or 💬 💊 📞 on today's calendar): + when one comes in, − when you've handled it. Totals show up here.</p>`}</div>`;
  const pomo = load(K.pomo, { log: [] });
  const wk = (pomo.log || []).filter((x) => x.d >= C.weekStart(todayStr()));
  body += `<div class="card"><h3 style="margin-top:0">🍅 Focus sessions</h3><p>${wk.length} this week · ${(pomo.log || []).length} total · ${wk.reduce((t, x) => t + (x.notes || 0), 0)} notes closed during sessions this week</p></div>`;
  return `<div class="page">${body}</div>`;
}

/* ================================================================ inbox tab */
const INBOX_ZERO = [
  ["🏝️", "Inbox zero!", "Nothing waiting. Go enjoy the quiet."],
  ["🦸", "Inbox cleared!", "Every message handled. That's superhero stuff."],
  ["🌈", "All clear!", "Not a single message waiting for you."],
  ["🧘", "Zen achieved.", "Your In Basket is empty. Breathe it in."],
  ["🏆", "Champion move!", "You emptied the whole inbox."],
  ["🚀", "Liftoff!", "Inbox at zero — nothing holding you down."],
  ["🍦", "Treat yourself.", "Inbox zero deserves a little reward."],
  ["🎯", "Bullseye!", "Zero messages, zero calls, zero requests."],
  ["☀️", "Clear skies.", "Nothing in the In Basket. Enjoy it."],
  ["🐢", "Slow and steady wins.", "You chipped away until it was empty."],
];
function renderInbox() {
  const cats = INBOX.map((c) => ({ ...c, ...ibGet(c.key) }));
  const active = cats.filter((c) => c.total > 0);
  const total = active.reduce((t, c) => t + c.total, 0);
  const day = state.counters[todayStr()] || {};
  const cameIn = INBOX.reduce((t, c) => t + (day[c.key + "In"] || 0), 0), cleared = INBOX.reduce((t, c) => t + (day[c.key + "Done"] || 0), 0);
  const last = inbox().lastImport ? `Last import ${timeOfMs(inbox().lastImport)}${C.ymd(new Date(inbox().lastImport)) === todayStr() ? "" : " " + dateShort(C.ymd(new Date(inbox().lastImport)))}` : "";
  let body;
  if (!active.length) {
    const [e, t, m] = INBOX_ZERO[Math.floor(Math.random() * INBOX_ZERO.length)];
    body = `<div class="card ib-empty"><span class="e">${e}</span><h3>${t}</h3><p>${m}</p>${cleared ? `<p class="ib-cleared">You cleared <b>${cleared}</b> today 💪</p>` : ""}</div>`;
  } else {
    body = `<div class="card ib-list">${active.map((c) => `
      <div class="ib-row">
        <button class="ib-name" data-ibedit="${c.key}"><span class="ib-ico">${c.icon}</span><span><b>${esc(c.name)}</b></span></button>
        <span class="ib-count" data-ibedit="${c.key}"><b>${c.total}</b></span>
        <button class="ib-btn minus" data-ibminus="${c.key}" aria-label="Handled one">−</button>
        <button class="ib-btn plus" data-ibplus="${c.key}" aria-label="Add one">+</button>
      </div>`).join("")}</div>`;
  }
  return `<div class="page">
    <div class="ib-head"><h2>Inbox ${total ? `<span class="ib-total">${total}</span>` : ""}</h2></div>
    <div class="ib-actions">
      <button class="btn primary" data-ibimport="1">📷 Import from Epic</button>
      <button class="btn" data-ibadd="1">＋ Add</button>
    </div>
    <p class="help" style="margin:-4px 0 10px">${last ? `${last} · ` : ""}Tip: snip the In Basket list and press Ctrl+V here</p>
    ${body}
    <p class="help" style="text-align:center">Today: ${cameIn} came in · ${cleared} cleared</p>
  </div>`;
}
function ibCelebratePos(el) { const r = el?.getBoundingClientRect(); return r ? [r.left + r.width / 2, r.top + r.height / 2] : [innerWidth / 2, innerHeight / 2]; }
function openIbAdd() {
  openSheet(`<h3>Add to Inbox</h3><div class="sub">Folders only show once something is in them.</div>
    <div class="actions">${INBOX.map((c) => `<button class="btn" data-ibaddkey="${c.key}">${c.icon} ${esc(c.name)}${ibGet(c.key).total ? ` · ${ibGet(c.key).total}` : ""}</button>`).join("")}</div>`);
  $$("[data-ibaddkey]", $("#sheet")).forEach((b) => b.onclick = () => { bumpCounter(b.dataset.ibaddkey, 1); closeSheet(); afterInboxChange(0); });
}
function openIbEdit(key) {
  const c = CAT[key];
  const draw = () => {
    const v = ibGet(key);
    openSheet(`<h3>${c.icon} ${esc(c.name)}</h3><div class="sub">Total in the folder (the number on the right in Epic)</div>
      <section><label class="lbl">Total in folder</label><div class="stepper"><button class="btn" data-st="-1">−</button><b>${v.total}</b><button class="btn" data-st="1">+</button></div></section>
      <section><div class="actions">${v.total ? `<button class="btn" id="ibClear">✅ All handled</button>` : ""}<button class="btn primary" id="ibDone">Done</button></div></section>`);
    const sh = $("#sheet");
    $$("[data-st]", sh).forEach((b) => b.onclick = () => { const d = +b.dataset.st, cur = ibGet(key); const cl = ibSet(key, cur.total + d); afterInboxChange(cl, ...ibCelebratePos(b), key); draw(); });
    $("#ibClear", sh)?.addEventListener("click", (e) => { const cl = ibSet(key, 0); closeSheet(); afterInboxChange(cl, ...ibCelebratePos(e.currentTarget), key); });
    $("#ibDone", sh).onclick = () => closeSheet();
  };
  draw();
}

/* ---------------------------------------------------------------- camera import */
let cam = null;
function closeImporter() {
  if (!cam) return;
  cam.active = false;
  cam.stream?.getTracks().forEach((t) => t.stop());
  cam.el.remove(); cam = null;
}
function importRows(res) {
  return INBOX.map((c) => {
    const r = res?.[c.key];
    const val = !r ? `<span class="muted">not on screen → 0</span>` : r.unreadable ? `<span class="cam-q">?</span>` : `<b>${r.total}</b>`;
    return `<div class="cam-row ${r && !r.unreadable ? "ok" : ""}"><span>${c.icon} ${esc(c.name)}</span><span>${val}</span></div>`;
  }).join("");
}
async function openImporter(opts = {}) {
  closeImporter();
  const el = document.createElement("div");
  el.className = "cam";
  el.innerHTML = `
    <video playsinline muted autoplay></video>
    <div class="cam-guide"><span>Fit the In Basket list in the box</span></div>
    <div class="cam-top"><button class="cam-x" aria-label="Close">✕</button><span class="cam-status">Starting camera…</span></div>
    <div class="cam-panel">
      <div class="cam-list">${importRows(null)}</div>
      <div class="cam-btns">
        <button class="btn sm" data-cam="paste" title="Paste a screenshot (Ctrl+V)">📋 Paste screenshot</button>
        <button class="btn sm" data-cam="rescan" hidden>↺ Rescan</button>
        <button class="btn sm" data-cam="share" title="Share what the camera saw, to help fix misreads">🐞</button>
        <button class="btn primary" data-cam="apply" disabled>Apply</button>
      </div>
    </div>`;
  document.body.appendChild(el);
  cam = { el, active: true, locked: null, history: [], stream: null };
  const me = cam;
  const status = (t, force) => { if (me === cam && (force || !me.locked)) $(".cam-status", el).textContent = t; };
  const show = (res) => { $(".cam-list", el).innerHTML = importRows(res); };
  const lock = (res, msg) => {
    me.locked = res; buzz([20, 40, 20]);
    status(msg || "Got it ✓ — check the numbers, then Apply", true);
    show(res); el.classList.add("locked");
    $("[data-cam=apply]", el).disabled = false; $("[data-cam=rescan]", el).hidden = false;
  };
  $(".cam-x", el).onclick = closeImporter;
  $("[data-cam=rescan]", el).onclick = () => {
    me.locked = null; me.history = []; el.classList.remove("locked");
    if (me.photo) { status("Paste another screenshot (Ctrl+V), or close and try the camera", true); return; }
    $("[data-cam=apply]", el).disabled = true; $("[data-cam=rescan]", el).hidden = true;
    show(null); status("Reading…"); if (me.stream) scanLoop();
  };
  $("[data-cam=apply]", el).onclick = () => { if (me.locked) applyImport(me.locked); };
  // troubleshooting: save the current camera frame + what was read (only the folder counts are on it)
  $("[data-cam=share]", el).onclick = async () => {
    const v = $("video", el), files = [];
    if (v.videoWidth && me.stream) {
      const c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight;
      c.getContext("2d").drawImage(v, 0, 0);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.92));
      files.push(new File([blob], "inbox-scan.jpg", { type: "image/jpeg" }));
    }
    const info = JSON.stringify({ ...me.debug, tally: me.tally?.votes && Object.fromEntries(Object.entries(me.tally.votes).map(([k, m]) => [k, Object.fromEntries(m)])), ua: navigator.userAgent }, null, 1);
    files.push(new File([info], "inbox-scan.txt", { type: "text/plain" }));
    try {
      if (navigator.canShare?.({ files })) await navigator.share({ files, title: "Inbox scan" });
      else for (const f of files) { const a = document.createElement("a"); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); }
    } catch {}
  };
  // a pasted screenshot (e.g. from Snipping Tool): stop the camera and read the still image
  me.readStill = async (blob) => {
    if (me !== cam) return;
    me.photo = true; me.active = false; me.stream?.getTracks().forEach((t) => t.stop()); me.stream = null;
    me.locked = null; el.classList.remove("locked"); el.classList.add("nocam");
    $("[data-cam=apply]", el).disabled = true;
    show(null); status("Reading screenshot…", true);
    try {
      const img = await createImageBitmap(blob);
      const engine = await OCR.getEngine((t) => status(t, true));
      const res = await OCR.readImageVoted(img, img.width, img.height, engine);
      if (me !== cam) return;
      if (!Object.keys(res).length) { status("Couldn't find the In Basket list in that screenshot. Snip just the folder list and paste again.", true); return; }
      lock(res, "Read the screenshot ✓ — check the numbers, then Apply");
    } catch (err) { status(`Couldn't read that screenshot: ${err.message}`, true); }
  };
  $("[data-cam=paste]", el).onclick = async () => {
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find((t) => t.startsWith("image/"));
        if (type) return me.readStill(await it.getType(type));
      }
      status("No picture on the clipboard — snip the In Basket list first, then paste.", true);
    } catch {
      status("Press Ctrl+V to paste your screenshot.", true);
    }
  };
  // live camera (skipped when opened by pasting a screenshot)
  const video = $("video", el);
  if (opts.still) { el.classList.add("nocam"); return; }
  try {
    me.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    if (me !== cam || me.photo) { me.stream.getTracks().forEach((t) => t.stop()); me.stream = null; return; }
    video.srcObject = me.stream; await video.play().catch(() => {});
  } catch {
    status("No camera here — snip the In Basket list and press Ctrl+V (or tap 📋 Paste screenshot).");
    el.classList.add("nocam");
  }
  try { await OCR.getEngine(status); } catch (err) { status(err.message); return; }
  if (me.stream) scanLoop();

  async function scanLoop() {
    const engine = await OCR.getEngine(status);
    status("Reading… hold steady");
    const tally = new OCR.Tally();
    let frame = 0, lastNewAt = 0;
    me.tally = tally;
    while (me === cam && me.active && !me.locked && me.stream) {
      if (video.readyState < 2 || !video.videoWidth) { await new Promise((r) => setTimeout(r, 200)); continue; }
      const vw = video.videoWidth, vh = video.videoHeight;
      // read only what's inside the dashed box (mapped from the screen into the camera frame)
      const vr = video.getBoundingClientRect(), gr = $(".cam-guide", el).getBoundingClientRect();
      const roi = OCR.guideRect(vw, vh, vr.width, vr.height, { l: (gr.left - vr.left) / vr.width, r: (vr.right - gr.right) / vr.width, t: (gr.top - vr.top) / vr.height, b: (vr.bottom - gr.bottom) / vr.height });
      // alternate two clean-up styles: one handles faint gray text, the other close-ups with screen grid
      const adaptive = frame % 2 === 0;
      let res;
      try {
        res = await OCR.readImage(video, vw, vh, engine, { roi, adaptive });
        me.debug = { at: new Date().toISOString(), size: `${vw}x${vh}`, roi, adaptive, res };
      } catch { await new Promise((r) => setTimeout(r, 400)); continue; }
      if (me !== cam || me.locked) return;
      frame++;
      const before = Object.keys(tally.votes).length;
      tally.add(res);
      if (Object.keys(tally.votes).length > before) lastNewAt = frame;
      const best = tally.result(2), keys = Object.keys(best);
      if (!keys.length) { status(frame > 3 ? "Can't find the list yet — fill the box with it, a little closer" : "Looking for the In Basket list…"); show(null); continue; }
      show(best);
      const unsure = keys.filter((k) => !best[k].sure);
      // done when every folder found has two matching reads and nothing new has turned up for 2 frames
      if (frame >= 3 && !unsure.length && frame - lastNewAt >= 2) { lock(best); return; }
      if (frame >= 14) { lock(best, unsure.length ? "Some numbers were hard to read (?) — fix after applying if needed" : undefined); return; }
      status(unsure.length ? `Reading ${keys.length} folder${keys.length > 1 ? "s" : ""}… hold steady` : "Double-checking…");
    }
  }
}
function applyImport(res) {
  let cleared = 0, added = 0;
  const now = Date.now();
  for (const c of INBOX) {
    const r = res[c.key];
    if (r?.unreadable) continue;            // couldn't read it: leave that folder as it was
    const v = r ? r : { total: 0 };   // Epic hides empty folders, so "not on screen" = 0
    const before = ibGet(c.key).total;
    const cl = ibSet(c.key, v.total, now);
    if (cl > 0) cleared += cl; else added += v.total - before;
  }
  inbox().lastImport = now;
  closeImporter();
  if (ui.page !== "inbox") { ui.page = "inbox"; persistUi(); }
  afterInboxChange(cleared);
  toast(cleared && added ? `Imported · ${cleared} cleared, ${added} new since last time` : cleared ? `Imported · ${cleared} cleared since last time 🎉` : added ? `Imported · ${added} new since last time` : "Imported · no change", 3000);
}

/* ================================================================ reports */
const REPORT_GROUPS = [["day", "Day"], ["week", "Week"], ["month", "Month"], ["half", "6 months"], ["season", "School vs summer"], ["year", "Year"]];
let rep = { group: "month", year: String(new Date().getFullYear()) };
function allDatesForReports() {
  const hd = Object.keys(hist.days).sort();
  const start = hd[0] || state.settings.startDate, end = todayStr();
  const out = [];
  for (let d = start; d <= end; d = C.addDays(d, 1)) out.push(d);
  return out;
}
function groupKey(g, d) {
  const y = C.yearOf(d), m = C.monthOf(d);
  switch (g) {
    case "day": return [d, `${C.DAY_SHORT[C.weekday(d)]} ${C.fmtUsDate(d)}`];
    case "week": { const ws = C.addDays(C.weekStart(d), 1); return [ws, `Week of ${C.fmtUsDate(ws)}`]; }
    case "month": return [`${y}-${C.pad(m)}`, `${C.MONTH_SHORT[m - 1]} ${y}`];
    case "half": return m <= 6 ? [`${y}-1`, `${y} Jan–Jun`] : [`${y}-2`, `${y} Jul–Dec`];
    // Same split as the spreadsheet: school months (Jan–May + Sep–Dec) vs summer (Jun–Aug) of each year
    case "season": return m >= 6 && m <= 8 ? [`${y}-2`, `${y} Summer (Jun–Aug)`] : [`${y}-1`, `${y} School months (Sep–May)`];
    default: return [String(y), String(y)];
  }
}
function reportRows() {
  const rows = new Map();
  for (const d of allDatesForReports()) {
    if (rep.year !== "all" && d.slice(0, 4) !== rep.year) continue;
    const s = stats(d);
    if (!s.seen && !s.noshow && !s.canceled && !s.off) continue;
    const [key, label] = groupKey(rep.group, d);
    const r = rows.get(key) || { key, label, days: 0, seen: 0, np: 0, fu: 0, th: 0, cx: 0, cxKnown: false, ns: 0, nsKnown: false, rvu: 0, income: 0, incomeKnown: false, incomeMissing: false, months: new Set(), off: 0, c214: 0, c215: 0 };
    if (s.off) r.off++;
    r.days += s.working ? 1 : 0; r.seen += s.seen; r.rvu += s.rvu;
    if (s.working) r.months.add(d.slice(0, 7));
    r.np += (s.codes["90792"] || 0) + (s.codes["99205"] || 0);
    r.fu += ["99212", "99213", "99214", "99215"].reduce((t, c) => t + (s.codes[c] || 0), 0);
    r.th += ["90832", "90834", "90837", "90846", "90847"].reduce((t, c) => t + (s.codes[c] || 0), 0);
    r.c214 += s.codes["99214"] || 0; r.c215 += s.codes["99215"] || 0;
    if (s.canceled != null) { r.cx += s.canceled; r.cxKnown = true; }
    if (s.noshow != null) { r.ns += s.noshow; r.nsKnown = r.nsKnown || s.source === "live" || d >= "2022-12-01"; }
    const rate = C.dollarRate(state.settings, C.yearOf(d));
    if (rate != null) { r.income += s.rvu * rate; r.incomeKnown = true; } else if (s.rvu) r.incomeMissing = true;
    rows.set(key, r);
  }
  return [...rows.values()].sort((a, b) => a.key.localeCompare(b.key));
}
function renderReports() {
  const years = [...new Set(allDatesForReports().map((d) => d.slice(0, 4)))].sort();
  if (rep.year !== "all" && !years.includes(rep.year)) rep.year = years[years.length - 1];
  const rows = reportRows();
  const T = rows.reduce((t, r) => ({ c214: t.c214 + r.c214, c215: t.c215 + r.c215, days: t.days + r.days, seen: t.seen + r.seen, np: t.np + r.np, fu: t.fu + r.fu, th: t.th + r.th, cx: t.cx + r.cx, ns: t.ns + r.ns, rvu: t.rvu + r.rvu, income: t.income + r.income, months: new Set([...t.months, ...r.months]), incomeKnown: t.incomeKnown || r.incomeKnown }), { c214: 0, c215: 0, days: 0, seen: 0, np: 0, fu: 0, th: 0, cx: 0, ns: 0, rvu: 0, income: 0, months: new Set(), incomeKnown: false });
  const pct215 = (a, b) => (a + b ? `${Math.round((b / (a + b)) * 100)}%` : "—");
  const curYear = new Date().getFullYear();
  const yr = rep.year === "all" ? curYear : Number(rep.year);
  const rate = C.dollarRate(state.settings, yr);
  const avgMonth = T.months.size ? T.rvu / T.months.size : 0;
  const showMonthAvg = ["half", "season", "year"].includes(rep.group);
  const nsRate = (ns, seen) => (seen + ns ? `${Math.round((ns / (seen + ns)) * 100)}%` : "—");
  const table = `<div class="tbl-wrap"><table class="tbl"><thead><tr>
      <th>${REPORT_GROUPS.find((g) => g[0] === rep.group)[1]}</th><th>Working days</th><th>Patients</th><th>NP</th><th>F/U</th><th>99214</th><th>99215</th><th>% 99215</th><th>Therapy</th><th>Cancels</th><th>No-shows</th><th>No-show %</th><th>RVU</th><th>RVU / day</th>${showMonthAvg ? "<th>Avg RVU / month</th>" : ""}<th class="money">$ / RVU</th><th class="money">Income</th></tr></thead><tbody>
      ${rows.map((r) => {
        const yrs = new Set([...r.months].map((m) => m.slice(0, 4)));
        const rateTxt = yrs.size === 1 ? (C.dollarRate(state.settings, Number([...yrs][0])) != null ? "$" + C.dollarRate(state.settings, Number([...yrs][0])) : "—") : yrs.size ? "mixed" : "—";
        return `<tr><td>${esc(r.label)}${r.off && !r.days ? " 🏖️" : ""}</td><td>${r.days}</td><td>${r.seen}</td><td>${r.np}</td><td>${r.fu}</td><td>${r.c214}</td><td>${r.c215}</td><td>${pct215(r.c214, r.c215)}</td><td>${r.th}</td><td>${r.cxKnown ? r.cx : "—"}</td><td>${r.nsKnown ? r.ns : "—"}</td><td>${r.nsKnown ? nsRate(r.ns, r.seen) : "—"}</td><td>${r2(r.rvu)}</td><td>${r.days ? r2(r.rvu / r.days) : "—"}</td>${showMonthAvg ? `<td>${r.months.size ? r2(r.rvu / r.months.size) : "—"}</td>` : ""}<td class="money">${rateTxt}</td><td class="money">${r.incomeKnown ? money(r.income) + (r.incomeMissing ? "*" : "") : "—"}</td></tr>`;
      }).join("")}
      <tr class="total"><td>Total</td><td>${T.days}</td><td>${T.seen}</td><td>${T.np}</td><td>${T.fu}</td><td>${T.c214}</td><td>${T.c215}</td><td>${pct215(T.c214, T.c215)}</td><td>${T.th}</td><td>${T.cx}</td><td>${T.ns}</td><td>${nsRate(T.ns, T.seen)}</td><td>${r2(T.rvu)}</td><td>${T.days ? r2(T.rvu / T.days) : "—"}</td>${showMonthAvg ? `<td>${r2(avgMonth)}</td>` : ""}<td class="money"></td><td class="money">${T.incomeKnown ? money(T.income) : "—"}</td></tr>
    </tbody></table></div>`;
  const chartRows = rows.slice(-36);
  const periodLabel = (r) => rep.group === "month" ? C.MONTH_SHORT[Number(r.key.slice(5, 7)) - 1] + (rep.year === "all" ? " '" + r.key.slice(2, 4) : "") : rep.group === "day" ? String(Number(r.key.slice(8))) : rep.group === "week" ? r.key.slice(5).replace("-", "/") : rep.group === "season" ? (r.key.endsWith("2") ? "Sum " : "Sch ") + r.key.slice(2, 4) : rep.group === "half" ? (r.key.endsWith("1") ? "H1 " : "H2 ") + r.key.slice(2, 4) : r.label;
  const fuTot = T.c214 + T.c215, p214 = fuTot ? (T.c214 / fuTot) * 100 : 0, p215 = fuTot ? 100 - p214 : 0;
  const splitCard = fuTot ? `<div class="card code-split"><h3 style="margin-top:0">99214 vs 99215</h3>
      <div class="split-bar" role="img" aria-label="99214 ${Math.round(p214)} percent, 99215 ${Math.round(p215)} percent">
        <span class="s214" style="width:${p214}%"></span><span class="s215" style="width:${p215}%"></span></div>
      <div class="split-legend">
        <div><i class="s214"></i><b>99214</b> ${T.c214.toLocaleString()} <em>${Math.round(p214)}%</em></div>
        <div><i class="s215"></i><b>99215</b> ${T.c215.toLocaleString()} <em>${Math.round(p215)}%</em></div>
        <div class="muted">${fuTot.toLocaleString()} total · ${Math.round((fuTot / Math.max(1, T.seen)) * 100)}% of all visits</div>
      </div>
      ${chartRows.filter((r) => r.c214 + r.c215).length > 1 ? `<h3>Share billed as 99215</h3>${codeSplitChart(chartRows, periodLabel)}` : ""}
    </div>` : "";
  return `<div class="page">
    <h2>Reports</h2>
    <div class="controls">
      <div class="pills">${REPORT_GROUPS.map(([k, l]) => `<button data-rgroup="${k}" class="${rep.group === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <select id="rYear">${rep.group === "day" || rep.group === "week" ? "" : `<option value="all" ${rep.year === "all" ? "selected" : ""}>All years</option>`}${years.map((y) => `<option ${rep.year === y ? "selected" : ""}>${y}</option>`).join("")}</select>
    </div>
    <div class="kpis">
      <div class="kpi hero"><small>Total RVU</small><b>${r2(T.rvu)}</b><em class="money">${T.incomeKnown ? money(T.income) : "no $/RVU rate on file"}</em></div>
      <div class="kpi"><small>Working days</small><b>${T.days}</b><em>${T.seen} patients</em></div>
      <div class="kpi"><small>Avg RVU / day</small><b>${T.days ? r2(T.rvu / T.days) : "—"}</b></div>
      <div class="kpi"><small>Avg RVU / month</small><b>${r2(avgMonth)}</b></div>
      <div class="kpi"><small>No-shows</small><b>${T.ns}</b><em>${nsRate(T.ns, T.seen)} · ${T.cx} cancels</em></div>
      ${rate != null && rep.year !== "all" ? `<div class="kpi"><small>Annual pace ${yr}</small><b class="money">${money(avgMonth * 12 * rate)}</b><em class="money">avg month × 12 × $${rate}</em></div>` : ""}
    </div>
    ${chartRows.length > 1 ? `<div class="card"><h3 style="margin-top:0">RVU by ${REPORT_GROUPS.find((g) => g[0] === rep.group)[1].toLowerCase()}</h3>${barChart(chartRows.map((r) => r.rvu), chartRows.map((r) => rep.group === "month" ? C.MONTH_SHORT[Number(r.key.slice(5, 7)) - 1] + (rep.year === "all" ? " '" + r.key.slice(2, 4) : "") : rep.group === "day" ? String(Number(r.key.slice(8))) : rep.group === "week" ? r.key.slice(5).replace("-", "/") : rep.group === "season" ? (r.key.endsWith("2") ? "Sum " : "Sch ") + r.key.slice(2, 4) : rep.group === "half" ? (r.key.endsWith("1") ? "H1 " : "H2 ") + r.key.slice(2, 4) : r.label), { fmt: (v) => Math.round(v) })}</div>` : ""}
    ${splitCard}
    ${table}
    <p class="help">Imported years count "X" days as days off and don't include cancellations (the spreadsheet didn't track them). No-shows were tracked from Dec 2022 on. <span class="money">Income uses each year's $/RVU rate (Settings → Billing).${rows.some((r) => r.incomeMissing) ? " * Some days in this row have no rate on file." : ""}</span></p>
  </div>`;
}

/* ================================================================ MD / APD hours */
function renderHours() {
  const ws = C.weekStart(ui.date);
  const e = C.weekRoleEntries(state, ui.date);
  const block = (role, icon) => {
    const items = e[role];
    const total = items.reduce((t, x) => t + x.dur, 0);
    return `<div class="card role-block"><h3 style="margin-top:0">${icon} ${C.ROLE_NAMES[role]}<span class="muted">${C.fmtDuration(total)}</span></h3>
      ${items.length ? items.map((x) => { const sl = C.resolveDay(state, x.date).find((s) => s.start === x.start && C.roleOf(s) === role && s.status !== "canceled"); return `<button class="entry" data-slot="${esc(sl?.id || "")}" data-date="${x.date}">
        <span class="when">${C.DAY_SHORT[C.weekday(x.date)]} ${C.fmtUsDate(x.date).slice(0, 5)}<br><span class="muted">${C.fmtTime(x.start)}</span></span>
        <span class="what">${x.text ? esc(x.text) : `<span class="muted">No description yet — tap to add one</span>`}</span>
        <span class="dur">${C.fmtDuration(x.dur).replace(" minutes", " min")}</span></button>`; }).join("") : `<p class="muted">Nothing logged this week.</p>`}
      <button class="btn sm" data-log="${role}" style="margin-top:8px">+ Log ${role} time</button></div>`;
  };
  const text = C.weekSummaryText(state, ui.date);
  const isCurrent = ws === C.weekStart(todayStr());
  return `<div class="page">
    <h2>MD / APD hours</h2>
    ${block("MD", "🏥")}${block("APD", "🎓")}
    <div class="card"><h3 style="margin-top:0">📧 Friday email</h3>
      <p class="help">${isCurrent ? "This goes" : "This week's version went"} to <b>${esc(state.settings.email)}</b> automatically every Friday at 4:00 PM. Recurring meetings count toward Medical Director unless you mark them canceled.</p>
      <pre class="email">${esc(text)}</pre>
      <div class="row" style="margin-top:10px">
        <button class="btn sm" id="copyEmail">📋 Copy</button>
        <button class="btn sm" id="sendNow">📨 Send this week's email now</button>
      </div>
    </div></div>`;
}

/* ================================================================ settings */
function renderSettings() {
  const st = state.settings;
  const upcomingOff = Object.entries(state.days).filter(([d, x]) => x.off && d >= C.addDays(todayStr(), -7)).sort(([a], [b]) => a.localeCompare(b));
  const rvuYears = Object.keys(st.rvu).sort();
  const timeOpts = (sel) => { let o = ""; for (let m = 5 * 60; m <= 21 * 60; m += 15) o += `<option value="${m}" ${m === sel ? "selected" : ""}>${C.fmtTime(m)}</option>`; return o; };
  return `<div class="page">
    <h2>Settings</h2>

    <div class="card"><h3 style="margin-top:0">🎨 Theme</h3>
      <div class="swatches">${Object.entries(THEMES).map(([k, t]) => `<button class="swatch ${st.theme === k ? "on" : ""}" data-theme-pick="${k}"><span class="dots">${t.colors.map((c) => `<i style="background:${c}"></i>`).join("")}</span>${t.name}</button>`).join("")}</div>
    </div>

    <div class="card" id="syncCard"><h3 style="margin-top:0">🔄 Sync (GitHub)</h3>
      <p class="help">Status: <b>${esc(sync.status === "ok" ? "Synced " + (sync.lastSync ? timeOfMs(sync.lastSync) : "") : sync.message || sync.status)}</b></p>
      <div class="row"><div class="field grow"><label>Owner</label><input id="syOwner" value="${esc(sync.owner)}"></div><div class="field grow"><label>Private data repo</label><input id="syRepo" value="${esc(sync.repo)}"></div></div>
      <div class="field"><label>Access token (stays on this device)</label><input id="syToken" type="password" value="${esc(sync.token)}" placeholder="github_pat_…" autocomplete="off"></div>
      <div class="row"><button class="btn primary sm" id="sySave">Save & sync now</button>${sync.token ? `<button class="btn sm danger" id="syForget">Forget token on this device</button>` : ""}</div>
      <details class="help" style="margin-top:10px"><summary><b>How to make a token (one time per device)</b></summary><ol>
        <li>On github.com go to <b>Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token</b>.</li>
        <li>Name it "RVU Tracker". Pick the longest expiration offered.</li>
        <li>Repository access: <b>Only select repositories → RVU-tracker-data</b>.</li>
        <li>Permissions → Repository: <b>Contents: Read and write</b> and <b>Actions: Read and write</b> (the second one powers "Send email now").</li>
        <li>Generate, copy, paste it above. You can reuse the same token on your iPhone, iPad and computer.</li></ol></details>
    </div>

    <div class="card"><h3 style="margin-top:0">🏖️ Time off</h3>
      ${upcomingOff.length ? upcomingOff.map(([d, x]) => `<div class="row" style="justify-content:space-between;padding:4px 0"><span><b>${dateShort(d)}</b> · ${esc(x.offLabel || "Day off")}</span><button class="btn sm" data-unoff="${d}">Remove</button></div>`).join("") : `<p class="muted">No upcoming days off.</p>`}
      <div class="off-grid">
        <div class="field"><label>From</label><input type="date" id="offFrom" value="${todayStr()}"></div>
        <div class="field"><label>Through</label><input type="date" id="offTo" value="${todayStr()}"></div>
        <div class="field full"><label>Reason</label><select id="offLabel">${["Vacation", "Holiday", "Sick", "Conference", "Day off"].map((l) => `<option>${l}</option>`).join("")}</select></div>
      </div>
      <button class="btn primary sm" id="offAdd" style="margin-top:10px">Mark off</button>
      <p class="help">Weekends are skipped when you mark a range. Days off don't count as working days in reports.</p>
    </div>

    <div class="card"><h3 style="margin-top:0">🗓️ Weekly template</h3>
      <p class="help">Applies to today and future days that you haven't changed. Past days stay as they were.</p>
      ${[1, 2, 3, 4, 5, 6, 0].map((wd) => `<div class="tpl-day"><b>${C.DAY_NAMES[wd]}</b>
        ${(st.template[wd] || []).map(([m, t], i) => `<div class="tpl-row"><select data-tpl-time="${wd}:${i}">${timeOpts(m)}</select>
          <select data-tpl-type="${wd}:${i}">${["NP", "FU", "TH"].map((x) => `<option value="${x}" ${x === t ? "selected" : ""}>${C.TYPES[x].label}</option>`).join("")}</select>
          <button class="btn sm danger" data-tpl-del="${wd}:${i}">✕</button></div>`).join("")}
        <button class="btn sm" data-tpl-add="${wd}">+ slot</button></div>`).join("")}
    </div>

    <div class="card"><h3 style="margin-top:0">🔁 Recurring meetings</h3>
      ${st.meetings.map((m, i) => `<div class="mtg-row">
        <input data-mtg="${i}:title" value="${esc(m.title)}">
        <div class="row">
          <select data-mtg="${i}:weekday">${[1, 2, 3, 4, 5].map((w) => `<option value="${w}" ${w === m.weekday ? "selected" : ""}>${C.DAY_NAMES[w]}</option>`).join("")}</select>
          <select data-mtg="${i}:start">${timeOpts(m.start)}</select>
          <select data-mtg="${i}:end">${timeOpts(m.end)}</select>
          <select data-mtg="${i}:role"><option value="MD" ${m.role === "MD" ? "selected" : ""}>Counts as MD</option><option value="APD" ${m.role === "APD" ? "selected" : ""}>Counts as APD</option><option value="" ${!m.role ? "selected" : ""}>Not counted</option></select>
        </div>
        <div class="row">${[1, 2, 3, 4, 5].map((n) => `<label class="check"><input type="checkbox" data-mtg-nth="${i}:${n}" ${m.nths.includes(n) ? "checked" : ""}>${["1st", "2nd", "3rd", "4th", "5th"][n - 1]}</label>`).join("")}</div>
        <div class="row"><label class="check"><input type="checkbox" data-mtg="${i}:clearsTemplate" ${m.clearsTemplate ? "checked" : ""}> Removes patient slots it overlaps</label>
        <label class="check"><input type="checkbox" data-mtg="${i}:disabled" ${m.disabled ? "checked" : ""}> Paused</label>
        <button class="btn sm danger" data-mtg-del="${i}">Delete</button></div></div>`).join("")}
      <button class="btn sm" id="mtgAdd">+ Recurring meeting</button>
      <p class="help">To skip one meeting, tap it on the calendar and choose "Canceled this time".</p>
    </div>

    <div class="card"><h3 style="margin-top:0">💵 Billing</h3>
      <div class="field"><label>Codes shown on every visit (besides the defaults)</label><input id="extraCodes" value="${esc(st.extraCodes.join(", "))}" placeholder="e.g. G2211, 90833"></div>
      <h3>$ per RVU</h3>
      <div class="rvu-grid">${Array.from(new Set([...Object.keys(st.dollars), ...Object.keys(hist.days).map((d) => d.slice(0, 4)), String(new Date().getFullYear()), String(new Date().getFullYear() + 1)])).sort().map((y) => `<label>${y}<input data-dollar="${y}" inputmode="decimal" value="${st.dollars[y] ?? ""}" placeholder="—"></label>`).join("")}</div>
      ${rvuYears.map((y, i) => `<h3>RVU values ${y}${rvuYears[i + 1] ? "–" + (Number(rvuYears[i + 1]) - 1) : "+"}</h3>
        <div class="rvu-grid">${Object.entries(st.rvu[y]).sort().map(([c, v]) => `<label>${esc(c)}<input data-rvu="${y}:${esc(c)}" inputmode="decimal" value="${v ?? ""}" placeholder="—"></label>`).join("")}</div>`).join("")}
      <div class="row" style="margin-top:10px"><button class="btn sm" id="rvuNewYear">+ New RVU table starting a new year</button></div>
    </div>

    <div class="card"><h3 style="margin-top:0">🕗 Calendar</h3>
      <div class="row"><div class="field grow"><label>Day view starts</label><select id="dayStart">${timeOpts(st.dayStart)}</select></div>
      <div class="field grow"><label>Day view ends</label><select id="dayEnd">${timeOpts(st.dayEnd)}</select></div></div>
      <div class="field"><label>Friday email goes to</label><input id="emailTo" value="${esc(st.email)}"></div>
      <p class="help">The template starts on ${dateShort(st.startDate)}; days before that come from your spreadsheet.</p>
    </div>

    <div class="card"><h3 style="margin-top:0">📥 Inbox</h3>
      <label class="check"><input type="checkbox" id="showInbox" ${st.showInbox ? "checked" : ""}> Show the Inbox tab and the 💬 💊 📞 counters</label>
      <p class="help">Turning it off just hides it — your counts and history are kept for when you turn it back on.</p>
    </div>

    <div class="card"><h3 style="margin-top:0">🎉 Celebrations</h3>
      <p class="help">One of these plays at random after each note:</p>
      <div class="pills">${FX.fxNames().small.map((n) => `<button data-fx="${n}">${n.replace(/([A-Z])/g, " $1").toLowerCase()}</button>`).join("")}</div>
      <p class="help">…and one of these when the whole day is done:</p>
      <div class="pills">${FX.fxNames().big.map((n) => `<button data-fx="${n}">${n.replace(/([A-Z])/g, " $1").toLowerCase()}</button>`).join("")}</div>
    </div>

    <div class="card"><h3 style="margin-top:0">💾 Data</h3>
      <div class="row"><a class="btn sm" href="diag.html" style="text-decoration:none">🩺 Screen check</a><button class="btn sm" id="exportBtn">Download a backup</button>
      <label class="btn sm">Restore a backup<input type="file" id="importFile" accept="application/json" hidden></label></div>
      <p class="help">History: ${Object.keys(hist.days).length} imported days${Object.keys(hist.days).length ? "" : " — add your token above to load them"}.</p>
    </div>
    <p class="help" style="text-align:center">RVU Tracker · Spencer edition</p>
  </div>`;
}

function bindSettings(e) {
  const t = e.target, st = state.settings;
  const bump = () => { st.updatedAt = Date.now(); changed(); };
  if (t.dataset.themePick) { st.theme = t.closest("[data-theme-pick]").dataset.themePick; bump(); render(); return true; }
  const tp = t.closest("[data-theme-pick]"); if (tp) { st.theme = tp.dataset.themePick; bump(); render(); return true; }
  if (t.dataset.tplAdd) { const wd = t.dataset.tplAdd; const list = (st.template[wd] ||= []); const last = list[list.length - 1]; list.push([last ? last[0] + C.TYPES[last[1]].dur : 480, "FU"]); bump(); render(); return true; }
  if (t.dataset.tplDel) { const [wd, i] = t.dataset.tplDel.split(":"); st.template[wd].splice(Number(i), 1); bump(); render(); return true; }
  if (t.dataset.mtgDel) { if (confirm("Delete this recurring meeting?")) { st.meetings.splice(Number(t.dataset.mtgDel), 1); bump(); render(); } return true; }
  if (t.id === "mtgAdd") { st.meetings.push({ id: "m" + Date.now().toString(36), title: "New meeting", weekday: 2, nths: [1], start: 720, end: 780, role: "MD", clearsTemplate: false }); bump(); render(); return true; }
  if (t.dataset.fx) { FX.celebrate(t.dataset.fx); return true; }
  if (t.dataset.unoff) { setDayOff(t.dataset.unoff, false); changed(); render(); return true; }
  if (t.id === "offAdd") { const f = $("#offFrom").value, to = $("#offTo").value || f; if (f && to >= f) markRangeOff(f, to, $("#offLabel").value); return true; }
  if (t.id === "rvuNewYear") {
    const y = prompt("New RVU values take effect starting which year?", String(new Date().getFullYear() + 1));
    if (y && /^\d{4}$/.test(y)) { const prev = C.rvuTable(st, Number(y)); st.rvu[y] = { ...prev }; bump(); render(); }
    return true;
  }
  if (t.id === "sySave") {
    sync.owner = $("#syOwner").value.trim(); sync.repo = $("#syRepo").value.trim(); sync.token = $("#syToken").value.trim();
    save(K.sync, sync); syncNow(true); return true;
  }
  if (t.id === "syForget") { sync.token = ""; save(K.sync, sync); render(); return true; }
  if (t.id === "exportBtn") {
    const blob = new Blob([JSON.stringify({ state, history: hist }, null, 1)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `rvu-tracker-backup-${todayStr()}.json`; a.click();
    return true;
  }
  return false;
}
function onSettingsChange(e) {
  const t = e.target, st = state.settings;
  const bump = () => { st.updatedAt = Date.now(); changed(); };
  if (t.dataset.tplTime || t.dataset.tplType) {
    const [wd, i] = (t.dataset.tplTime || t.dataset.tplType).split(":");
    const row = st.template[wd][Number(i)];
    if (t.dataset.tplTime) row[0] = Number(t.value); else row[1] = t.value;
    st.template[wd].sort((a, b) => a[0] - b[0]); bump(); render(); return;
  }
  if (t.dataset.mtg) {
    const [i, k] = t.dataset.mtg.split(":"); const m = st.meetings[Number(i)];
    if (t.type === "checkbox") m[k] = t.checked;
    else if (["weekday", "start", "end"].includes(k)) m[k] = Number(t.value);
    else if (k === "role") m.role = t.value || null;
    else m[k] = t.value;
    bump(); return;
  }
  if (t.dataset.mtgNth) {
    const [i, n] = t.dataset.mtgNth.split(":").map(Number); const m = st.meetings[i];
    m.nths = t.checked ? [...new Set([...m.nths, n])].sort() : m.nths.filter((x) => x !== n); bump(); return;
  }
  if (t.dataset.dollar) { const v = parseFloat(t.value); if (isNaN(v)) delete st.dollars[t.dataset.dollar]; else st.dollars[t.dataset.dollar] = v; bump(); return; }
  if (t.dataset.rvu) { const [y, c] = t.dataset.rvu.split(":"); const v = parseFloat(t.value); st.rvu[y][c] = isNaN(v) ? null : v; bump(); return; }
  if (t.id === "showInbox") { st.showInbox = t.checked; bump(); render(); return; }
  if (t.id === "extraCodes") { st.extraCodes = [...new Set(t.value.split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean))]; bump(); return; }
  if (t.id === "dayStart") { st.dayStart = Number(t.value); range.start = st.dayStart; bump(); return; }
  if (t.id === "dayEnd") { st.dayEnd = Number(t.value); range.end = st.dayEnd; bump(); return; }
  if (t.id === "emailTo") { st.email = t.value.trim(); bump(); return; }
  if (t.id === "importFile" && t.files?.[0]) {
    t.files[0].text().then((txt) => {
      const data = JSON.parse(txt);
      if (data.state) state = C.mergeStates(data.state, state);
      if (data.history?.days) { hist = data.history; save(K.hist, hist); }
      changed(); render(); toast("Backup restored");
    }).catch((err) => toast("Couldn't read that file: " + err.message));
  }
}

/* ================================================================ GitHub sync */
const b64encode = (str) => { const bytes = new TextEncoder().encode(str); let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
const b64decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
async function gh(path, opts = {}) {
  const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(sync.owner)}/${encodeURIComponent(sync.repo)}/${path}`, {
    ...opts, cache: "no-store",
    headers: { Authorization: `Bearer ${sync.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(opts.headers || {}) },
  });
  return res;
}
async function pullFile(path) {
  const res = await gh(`contents/${path}`);
  if (res.status === 404) return { data: null, sha: null };
  if (!res.ok) throw new Error(`${res.status} ${(await res.json().catch(() => ({}))).message || res.statusText}`);
  const j = await res.json();
  let text;
  if (j.content && j.encoding === "base64") text = b64decode(j.content);
  else { const raw = await gh(`contents/${path}`, { headers: { Accept: "application/vnd.github.raw+json" } }); text = await raw.text(); }
  return { data: JSON.parse(text), sha: j.sha };
}
async function pushFile(path, obj, sha, message) {
  const res = await gh(`contents/${path}`, { method: "PUT", body: JSON.stringify({ message, content: b64encode(JSON.stringify(obj)), ...(sha ? { sha } : {}) }) });
  if (!res.ok) { const err = new Error(`${res.status} ${(await res.json().catch(() => ({}))).message || ""}`); err.status = res.status; throw err; }
  return (await res.json()).content.sha;
}
let syncTimer, syncing = false, syncAgain = false;
function scheduleSync() { clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(), 2500); }
function updateSyncDot() {
  const d = $("#syncDot");
  d.className = "sync-dot " + (!sync.token ? "" : sync.status === "busy" ? "busy" : sync.status === "ok" ? "ok" : sync.status === "error" ? "err" : "");
  d.title = !sync.token ? "Not syncing — add your GitHub token in Settings" : sync.status === "ok" ? `Synced ${timeOfMs(sync.lastSync)}` : sync.message || sync.status;
}
async function syncNow(manual = false) {
  if (!sync.token) { if (manual) toast("Add a token first"); updateSyncDot(); return; }
  if (syncing) { syncAgain = true; return; }
  syncing = true; sync.status = "busy"; updateSyncDot();
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { data: remote, sha } = await pullFile("data.json");
      const merged = C.mergeStates(remote, state);
      const changedLocal = JSON.stringify(merged) !== JSON.stringify(state);
      const changedRemote = !remote || JSON.stringify(merged) !== JSON.stringify(remote);
      state = merged; persist();
      if (changedRemote) {
        try { await pushFile("data.json", state, sha, `Update from ${navigator.platform || "device"} ${new Date().toISOString()}`); }
        catch (e) { if (e.status === 409 || e.status === 422) continue; throw e; }
      }
      if (changedLocal && $("#sheet").hidden && !drag.active) render();
      break;
    }
    if (!Object.keys(hist.days).length || manual) {
      const h = await pullFile("history.json");
      if (h.data?.days) { hist = h.data; save(K.hist, hist); }
    }
    sync.status = "ok"; sync.lastSync = Date.now(); sync.message = "";
    if (manual) { toast("Synced ✓"); render(); }
  } catch (e) {
    sync.status = "error";
    sync.message = /401|Bad credentials/.test(e.message) ? "Token rejected — make a new one" : /404/.test(e.message) ? "Repo not found — check owner/repo and token access" : navigator.onLine ? `Sync error: ${e.message}` : "Offline — will sync when you're back online";
    if (manual) toast(sync.message, 4000);
  } finally {
    save(K.sync, sync); syncing = false; updateSyncDot();
    if (ui.page === "settings" && manual) render();
    if (syncAgain) { syncAgain = false; scheduleSync(); }
  }
}
async function sendEmailNow() {
  if (!sync.token) { toast("Add your GitHub token in Settings first"); return; }
  await syncNow();
  const res = await gh("actions/workflows/weekly-email.yml/dispatches", { method: "POST", body: JSON.stringify({ ref: "main", inputs: { force: "true", week_of: ui.date } }) });
  if (res.status === 204) toast("📨 Sending — it'll arrive in a minute or two", 3500);
  else toast(`Couldn't start the email job (${res.status}). Does your token have Actions: Read and write?`, 5000);
}

/* ================================================================ pomodoro */
const POMO_MODES = [["focus", "Focus", 25], ["sprint", "Note sprint", 15], ["short", "Break", 5], ["long", "Long break", 15]];
let pomo = { mode: "focus", minutes: 25, endsAt: 0, remaining: 25 * 60, running: false, notes: 0, ...load(K.pomo + ".live", {}) };
let pomoTimer;
function pomoSave() { save(K.pomo + ".live", pomo); }
function pomoLeft() { return pomo.running ? Math.max(0, Math.round((pomo.endsAt - Date.now()) / 1000)) : pomo.remaining; }
function pomoNoteDone() { if (pomo.running && (pomo.mode === "focus" || pomo.mode === "sprint")) { pomo.notes++; pomoSave(); } }
function openPomo() {
  const draw = () => {
    const left = pomoLeft(), total = pomo.minutes * 60;
    const C2 = 2 * Math.PI * 104, off = C2 * (1 - left / total);
    const pend = stats(todayStr()).pending;
    const log = load(K.pomo, { log: [] }).log.filter((x) => x.d === todayStr());
    openSheet(`<div class="pomo">
      <h3>${pomo.mode === "short" || pomo.mode === "long" ? "☕ Break time" : "🍅 Focus timer"}</h3>
      <div class="pills modes">${POMO_MODES.map(([k, l, m]) => `<button data-pm="${k}" data-min="${m}" class="${pomo.mode === k ? "on" : ""}">${l} · ${m}</button>`).join("")}</div>
      <svg viewBox="0 0 240 240"><defs><linearGradient id="pg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#ff5d55"/><stop offset=".5" stop-color="#ffd166"/><stop offset="1" stop-color="#06d6a0"/></linearGradient></defs>
        <circle class="ring-bg" cx="120" cy="120" r="104" fill="none" stroke-width="16"/>
        <circle class="ring" id="pRing" cx="120" cy="120" r="104" fill="none" stroke="url(#pg)" stroke-width="16" stroke-linecap="round" transform="rotate(-90 120 120)" stroke-dasharray="${C2}" stroke-dashoffset="${off}"/>
        <text class="time" id="pTime" x="120" y="128" text-anchor="middle">${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}</text>
        <text class="lbl2" x="120" y="160" text-anchor="middle">${pomo.running ? (pomo.notes ? `${pomo.notes} note${pomo.notes > 1 ? "s" : ""} closed` : "go go go!") : pend ? `${pend} note${pend > 1 ? "s" : ""} waiting today` : "no notes waiting 🎉"}</text></svg>
      <div class="row" style="justify-content:center;margin:8px 0">
        <button class="btn sm" data-adj="-5">−5</button>
        <button class="btn primary" id="pGo" style="min-width:120px">${pomo.running ? "Pause" : left < total ? "Resume" : "Start"}</button>
        <button class="btn sm" data-adj="5">+5</button>
        <button class="btn sm" id="pReset">Reset</button></div>
      <div class="tomatoes">${"🍅".repeat(log.filter((x) => x.mode !== "short" && x.mode !== "long").length) || "<span class='muted' style='font-size:13px'>Finished sessions today show up here</span>"}</div>
      </div>`);
    const sh = $("#sheet");
    $$("[data-pm]", sh).forEach((b) => b.onclick = () => { pomo = { ...pomo, mode: b.dataset.pm, minutes: Number(b.dataset.min), remaining: Number(b.dataset.min) * 60, running: false, notes: 0 }; pomoSave(); draw(); pomoUi(); });
    $$("[data-adj]", sh).forEach((b) => b.onclick = () => { const d = Number(b.dataset.adj); pomo.minutes = Math.max(1, pomo.minutes + d); if (pomo.running) pomo.endsAt += d * 60000; else pomo.remaining = Math.max(60, pomo.remaining + d * 60); pomoSave(); draw(); });
    $("#pGo", sh).onclick = () => {
      if (pomo.running) { pomo.remaining = pomoLeft(); pomo.running = false; }
      else { pomo.endsAt = Date.now() + pomoLeft() * 1000; pomo.running = true; buzz(20); ensureAudio(); }
      pomoSave(); draw(); pomoUi();
    };
    $("#pReset", sh).onclick = () => { pomo.running = false; pomo.remaining = pomo.minutes * 60; pomo.notes = 0; pomoSave(); draw(); pomoUi(); };
  };
  draw();
  clearInterval(pomoTimer);
  pomoTimer = setInterval(() => {
    if ($("#sheet").hidden || !$("#pTime")) { clearInterval(pomoTimer); return; }
    const left = pomoLeft(), total = pomo.minutes * 60, C2 = 2 * Math.PI * 104;
    $("#pTime").textContent = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
    $("#pRing").setAttribute("stroke-dashoffset", C2 * (1 - left / total));
  }, 500);
}
let audioCtx;
function ensureAudio() { try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch { /* no audio */ } }
function chime() {
  try {
    ensureAudio();
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "triangle"; o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
      const t = audioCtx.currentTime + i * 0.14;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      o.start(t); o.stop(t + 0.55);
    });
  } catch { /* no audio */ }
}
function pomoUi() {
  const pill = $("#pomoPill"), fab = $("#pomoFab");
  if (pomo.running) {
    const left = pomoLeft();
    pill.hidden = false; pill.textContent = `🍅 ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    fab.classList.add("running"); fab.dataset.left = pill.textContent.replace("🍅 ", "");
    if (left <= 0) pomoFinish();
  } else { pill.hidden = true; fab.classList.remove("running"); }
}
function pomoFinish() {
  const log = load(K.pomo, { log: [] });
  log.log.push({ d: todayStr(), mode: pomo.mode, min: pomo.minutes, notes: pomo.notes, at: Date.now() });
  save(K.pomo, log);
  const focus = pomo.mode === "focus" || pomo.mode === "sprint";
  const notes = pomo.notes;
  pomo = { ...pomo, running: false, remaining: pomo.minutes * 60, notes: 0 };
  pomoSave(); pomoUi(); chime(); buzz([200, 100, 200, 100, 400]);
  FX.celebrate(focus ? "confettiCannons" : "bubbles");
  toast(focus ? `🍅 Session done${notes ? ` — ${notes} note${notes > 1 ? "s" : ""} closed!` : "!"} Take a break.` : "Break's over — back to it 💪", 5000);
  try { if (document.hidden && Notification.permission === "granted") new Notification("RVU Tracker", { body: focus ? "Focus session done!" : "Break's over" }); } catch { /* no notifications */ }
  if (!$("#sheet").hidden && $("#pTime")) openPomo();
}
setInterval(pomoUi, 1000);

/* ================================================================ events */
document.addEventListener("click", (e) => {
  const t = e.target;
  const goEl = t.closest("[data-go]");
  if (goEl && goEl.classList.contains("brand")) {
    // secret: double-tap the RVU logo while on the Calendar toggles the money blur.
    // Both taps must start on the Calendar: a double-tap that begins on another tab only switches to the Calendar.
    const now = Date.now();
    if (now - lastBrandEvent < 80) return; // iPhone can deliver one tap as two clicks; count it once
    lastBrandEvent = now;
    if (ui.page !== "calendar") { brandBlockUntil = now + 700; lastBrandTap = 0; go("calendar"); return; }
    if (now < brandBlockUntil) { brandBlockUntil = now + 700; return; } // still part of the tap that switched tabs
    if (lastBrandTap && now - lastBrandTap < 450) {
      lastBrandTap = 0;
      if (clinicHours()) peekUntil = privacy ? Date.now() + PEEK_MS : 0; // peek, or re-hide early
      else offHoursBlur = !offHoursBlur;
      checkPrivacy(); buzz(12);
      return;
    }
    lastBrandTap = now;
    return; // already on the Calendar: a single tap does nothing
  }
  if (goEl) { go(goEl.dataset.go); return; }
  const navEl = t.closest("[data-nav]"); if (navEl) { nav(navEl.dataset.nav); return; }
  const vEl = t.closest("[data-view]"); if (vEl && vEl.closest("#viewSeg")) { ui.view = vEl.dataset.view; persistUi(); render(); return; }
  if (t.closest("#scrim")) { closeSheet(); return; }
  if (t.closest("#pomoFab") || t.closest("#pomoPill")) { openPomo(); return; }
  const ext = t.closest("[data-extend]"); if (ext) { extendRange(Number(ext.dataset.extend)); return; }
  if (t.closest("[data-daymenu]")) { openDayMenu(ui.date); return; }
  if (t.closest(".count-pop")) return;
  const oj = t.closest("[data-openjump]"); if (oj) { ui.page = "calendar"; ui.view = "day"; ui.date = oj.dataset.openjump; persistUi(); render(); return; }
  const cnt = t.closest("[data-count]"); if (cnt) { openCountPop(cnt.dataset.count); return; }
  if ($(".count-pop")) closeCountPop();
  const gd = t.closest("#main [data-goday]"); if (gd && ui.page === "calendar" && !t.closest(".tl-inner")) { ui.date = gd.dataset.goday; ui.view = "day"; persistUi(); render(); return; }
  const gm = t.closest("[data-gomonth]"); if (gm) { ui.date = gm.dataset.gomonth; ui.view = "month"; persistUi(); render(); return; }
  const hf = t.closest("[data-histfill]"); if (hf) { const d = hf.dataset.histfill; openPatientSheet(d, { id: uid(d), type: "FU", start: 720, dur: 0, status: "scheduled", histFill: true }, hf); return; }
  const ha = t.closest("[data-histadd]"); if (ha) { const d = ha.dataset.histadd; openPatientSheet(d, { id: uid(d), type: "FU", start: 720, dur: 45, status: "scheduled" }, ha); return; }
  const sl = t.closest("#main [data-slot]"); if (sl && sl.dataset.slot) { openSlotSheet(sl.dataset.date, sl.dataset.slot); return; }
  const lg = t.closest("[data-log]"); if (lg) { openLogSheet(lg.dataset.log, ui.page === "hours" && C.weekStart(ui.date) !== C.weekStart(todayStr()) ? C.addDays(C.weekStart(ui.date), 1) : todayStr()); return; }
  if (t.closest("#copyEmail")) { navigator.clipboard?.writeText(C.weekSummaryText(state, ui.date)).then(() => toast("Copied")); return; }
  if (t.closest("#sendNow")) { sendEmailNow(); return; }
  const ibp = t.closest("[data-ibplus]"); if (ibp) { bumpCounter(ibp.dataset.ibplus, 1); afterInboxChange(0); return; }
  const ibm = t.closest("[data-ibminus]"); if (ibm) { const k = ibm.dataset.ibminus, pos = ibCelebratePos(ibm); if (bumpCounter(k, -1)) afterInboxChange(1, ...pos, k); return; }
  const ibe = t.closest("[data-ibedit]"); if (ibe) { openIbEdit(ibe.dataset.ibedit); return; }
  if (t.closest("[data-ibadd]")) { openIbAdd(); return; }
  if (t.closest("[data-ibimport]")) { openImporter(); return; }
  if (t.closest("[data-cmeadd]")) { openCmeSheet(); return; }
  if (t.closest("[data-cxadd]")) { cxAdd(); return; }
  const cxd = t.closest("[data-cxdel]"); if (cxd) { const x = cxExp()[cxd.dataset.cxdel]; if (x && (!cxReal(x) || confirm(`Delete this expense${x.desc ? ` (${x.desc})` : ""}?`))) { cxPut({ ...x, deleted: true }); cmeRerender(); } return; }
  if (t.closest("[data-cxjump]")) { cxJump(); return; }
  if (t.closest("[data-pxadd]")) { cxPlanAdd(); return; }
  const pxb = t.closest("[data-pxbought]"); if (pxb) { cxPlanBought(pxb.dataset.pxbought); return; }
  const pxd = t.closest("[data-pxdel]"); if (pxd) { const x = cxPlans()[pxd.dataset.pxdel]; if (x && (!(Number(x.amount) > 0 || x.desc) || confirm(`Delete this planned expense${x.desc ? ` (${x.desc})` : ""}?`))) { cxPlanPut({ ...x, deleted: true }); cmeRerender(); } return; }
  const ce = t.closest("[data-cmeedit]"); if (ce) { openCmeSheet(ce.dataset.cmeedit); return; }
  const otm = t.closest("[data-onetime]"); if (otm) { openOneTimeSheet(otm.dataset.onetime); return; }
  const rg = t.closest("[data-rgroup]"); if (rg) { rep.group = rg.dataset.rgroup; if ((rep.group === "day" || rep.group === "week") && rep.year === "all") rep.year = String(new Date().getFullYear()); render(); return; }
  if (ui.page === "settings" && bindSettings(e)) return;
});
// Safari can still zoom on a fast double tap; block it everywhere except text fields
document.addEventListener("dblclick", (e) => { if (!/input|textarea|select/i.test(e.target.tagName)) e.preventDefault(); }, { passive: false });
document.addEventListener("gesturestart", (e) => { if (e.target.closest?.(".tl-scroll")) e.preventDefault(); }, { passive: false });
let lastTouchEnd = 0, tapStart = null;
document.addEventListener("touchstart", (e) => { const t = e.touches[0]; tapStart = e.touches.length === 1 ? [t.clientX, t.clientY] : null; }, { passive: true });
document.addEventListener("touchend", (e) => {
  const now = Date.now();
  const ct = e.changedTouches[0];
  const moved = !tapStart || !ct || Math.hypot(ct.clientX - tapStart[0], ct.clientY - tapStart[1]) > 10;
  if (e.touches.length || pinchState || now - pinchEndedAt < 400 || moved) { lastTouchEnd = 0; return; }
  if (now - lastTouchEnd < 350 && e.target.closest("button, .mcell, .ycard, [data-goday], [data-nav]")) { e.preventDefault(); e.target.closest("button, .mcell, .ycard, [data-goday], [data-nav]").click(); }
  lastTouchEnd = now;
}, { passive: false });
document.addEventListener("change", (e) => {
  if (e.target.id === "rYear") { rep.year = e.target.value; render(); return; }
  if (e.target.id === "cmeBlock") { cmeCfgSet({ blockStart: Number(e.target.value) }); render(); return; }
  if (e.target.id === "cmeCerts") { cmeCfgSet({ certs: Number(e.target.value) }); render(); return; }
  if (e.target.id === "cxYear") { cxYear = Number(e.target.value); cmeRerender(); return; }
  if (e.target.id === "cxBudget") { const v = e.target.value; cxBudgets()[String(cxYear)] = { amount: v === "" ? null : Math.round(Number(v) * 100) / 100, updatedAt: Date.now() }; changed(); cxRefresh(); return; }
  if (e.target.closest?.(".cx-row") && (e.target.dataset.pxf ? cxPlanOnInput(e) : cxOnInput(e))) return;
  if (ui.page === "settings") onSettingsChange(e);
});
// hold a counter to subtract one
/* After the on-screen keyboard closes, iOS can leave a home-screen app nudged out of place.
   Snap the page back whenever a text field loses focus or the visible area changes size. */
const resetViewport = () => { if (!/input|textarea|select/i.test(document.activeElement?.tagName || "")) window.scrollTo(0, 0); };
// the page is never meant to scroll as a whole; if iOS nudges it, put it back
addEventListener("scroll", () => { if (scrollY !== 0 && !/input|textarea|select/i.test(document.activeElement?.tagName || "")) window.scrollTo(0, 0); }, { passive: true });
document.addEventListener("focusout", () => setTimeout(resetViewport, 60));
window.visualViewport?.addEventListener("resize", () => setTimeout(resetViewport, 60));
addEventListener("orientationchange", () => setTimeout(resetViewport, 300));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeSheet();
  if ($("#sheet").hidden && ui.page === "calendar" && (ui.view === "day" || ui.view === "week") && !/input|select|textarea/i.test(e.target.tagName) && ["+", "=", "-", "_", "0"].includes(e.key)) {
    const sc = $(".tl-scroll"); if (!sc) return;
    const r = sc.getBoundingClientRect(), cy = r.top + r.height / 2;
    const z = e.key === "0" ? 1 : zoomFor(ui.view) * (e.key === "-" || e.key === "_" ? 0.8 : 1.25);
    zoomTimelineTo(z, cy); commitZoom(); return;
  }
  if ($("#sheet").hidden && !/input|select|textarea/i.test(e.target.tagName) && ui.page === "calendar") {
    if (e.key === "ArrowLeft") nav(-1); else if (e.key === "ArrowRight") nav(1); else if (e.key === "t") nav("today");
    else if ("dwmy".includes(e.key)) { ui.view = { d: "day", w: "week", m: "month", y: "year" }[e.key]; persistUi(); render(); }
  }
});
// Ctrl+V a screenshot (e.g. from Snipping Tool) into the importer — or straight onto the Inbox page, which opens it
document.addEventListener("paste", async (e) => {
  if (/input|textarea/i.test(e.target.tagName || "") || e.target.isContentEditable) return;
  const file = [...(e.clipboardData?.items || [])].find((i) => i.kind === "file" && i.type.startsWith("image/"))?.getAsFile();
  if (!file) return;
  if (!cam) { if (!inboxOn() || ui.page !== "inbox" || !$("#sheet").hidden) return; await openImporter({ still: true }); }
  e.preventDefault();
  cam?.readStill?.(file);
});
// swipe left/right on month & year to change period
/* Swipe left/right on the calendar: next/previous day (week, month or year in those views).
   The page follows your finger, then slides out while the new one slides in. */
document.addEventListener("touchstart", (e) => {
  swipe.active = false; swipe.axis = null;
  if (e.touches.length !== 1 || ui.page !== "calendar" || !$("#sheet").hidden || drag.active || pinchState) return;
  if (!e.target.closest("#main") || e.target.closest("input, select, textarea")) return;
  const t = e.touches[0];
  Object.assign(swipe, { active: true, axis: null, x0: t.clientX, y0: t.clientY, t0: performance.now(), dx: 0, samples: [], el: $("#main").firstElementChild });
}, { passive: true });
document.addEventListener("touchmove", (e) => {
  if (!swipe.active) return;
  if (e.touches.length > 1 || pinchState || drag.active) { snapSwipeBack(); return; }
  const t = e.touches[0], dx = t.clientX - swipe.x0, dy = t.clientY - swipe.y0;
  if (!swipe.axis) {
    if (Math.hypot(dx, dy) < 10) return;
    swipe.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? "x" : "y";
    if (swipe.axis === "y") { swipe.active = false; return; }
  }
  if (e.cancelable) e.preventDefault();
  swipe.dx = dx;
  const now = performance.now();
  swipe.samples.push([now, dx]); while (swipe.samples.length > 2 && now - swipe.samples[0][0] > 100) swipe.samples.shift();
  if (swipe.el) { swipe.el.style.transition = "none"; swipe.el.style.transform = `translateX(${dx}px)`; swipe.el.style.opacity = String(1 - Math.min(0.45, Math.abs(dx) / innerWidth)); }
}, { passive: false });
function snapSwipeBack() {
  const el = swipe.el;
  swipe.active = false; swipe.axis = null;
  if (!el) return;
  el.style.transition = "transform .25s cubic-bezier(.2,1.2,.4,1), opacity .2s";
  el.style.transform = ""; el.style.opacity = "";
}
const swipeEnd = () => {
  if (!swipe.active || swipe.axis !== "x") { swipe.active = false; swipe.axis = null; return; }
  const dx = swipe.dx, s0 = swipe.samples[0], s1 = swipe.samples[swipe.samples.length - 1];
  const v = s0 && s1 ? (s1[1] - s0[1]) / Math.max(1, s1[0] - s0[0]) : 0;
  if (!(Math.abs(dx) > 80 || (Math.abs(v) > 0.4 && Math.abs(dx) > 30))) { snapSwipeBack(); return; }
  const dir = dx < 0 ? 1 : -1, el = swipe.el, W = innerWidth;
  swipe.active = false; swipe.axis = null;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const go = () => {
    nav(dir); buzz(8);
    const nel = $("#main").firstElementChild;
    if (!nel || reduce) return;
    nel.style.transition = "none"; nel.style.transform = `translateX(${dir * W * 0.35}px)`; nel.style.opacity = "0";
    void nel.offsetWidth;
    nel.style.transition = "transform .22s cubic-bezier(.2,.9,.3,1), opacity .18s";
    nel.style.transform = ""; nel.style.opacity = "";
  };
  if (!el || reduce) { go(); return; }
  el.style.transition = "transform .14s ease-in, opacity .14s";
  el.style.transform = `translateX(${-dir * W}px)`; el.style.opacity = "0";
  setTimeout(go, 130);
};
document.addEventListener("touchend", swipeEnd);
document.addEventListener("touchcancel", () => snapSwipeBack());

document.addEventListener("visibilitychange", () => { if (!document.hidden) { syncNow(); tick(); if (todayStr() !== lastDay) { lastDay = todayStr(); freezePast(); ui.date = lastDay; render(); } } });
addEventListener("online", () => syncNow());
setInterval(() => { if (!document.hidden) syncNow(); }, 90000);
let resizeT; addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (ui.page === "calendar") render(); }, 200); });

/* ================================================================ boot */
applyPrivacy();
if (!state.inbox) { // carry today's old tallies into the new Inbox
  state.inbox = { cats: {}, lastImport: 0 };
  const c = state.counters[todayStr()] || {};
  for (const k of ["msg", "rx", "call"]) if (c[k] > 0) state.inbox.cats[k] = { total: c[k], updatedAt: 1 };
}
freezePast(); persist();
render();
pomoUi();
cxDailyNudge();
syncNow();
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
window.__rvu = { state: () => state, hist: () => hist, C, FX, damage: setDamage, wrapUp: wrapUpTick }; // handy for debugging
