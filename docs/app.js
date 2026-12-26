const config = window.TRACKER_CONFIG;
const view = document.getElementById("view");
const nav = document.getElementById("nav");
const flash = document.getElementById("flash");
const ZONES = { "Asia/Dubai": "UAE", "Asia/Kolkata": "India" };
let db, settings, signedIn = false, shownToday, renderId = 0, flashTimer;

// Build elements with text nodes only, so task text can never run as code.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
function say(message, error = false) {
  clearTimeout(flashTimer);
  flash.textContent = message;
  flash.classList.toggle("error", error);
  flash.hidden = false;
  if (!error) flashTimer = setTimeout(() => (flash.hidden = true), 4000);
}
async function ok(request) {
  const { data, error } = await request;
  if (error) throw error;
  return data;
}
// Run a save with its button disabled, and always show failures.
async function busy(button, work) {
  button.disabled = true;
  try { await work(); }
  catch (error) { say(`Not saved: ${error.message || "check your connection"}`, true); }
  finally { button.disabled = false; }
}
const todayIn = (zone) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
function shift(day, amount) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
}
const validDay = (day) => /^\d{4}-\d{2}-\d{2}$/.test(day || "") && !isNaN(Date.parse(day)) && shift(day, 0) === day;
const pretty = (day) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
const percent = (done, total) => (total ? Math.round((done * 100) / total) : 0);
const stat = (label, value, small) => h("div", { className: "stat" }, h("span", {}, label), h("strong", {}, String(value), small && h("small", {}, ` / ${small}`)));
const head = (eyebrow, title, text, extra) => h("section", { className: "pagehead" }, h("div", {}, h("p", { className: "eyebrow" }, eyebrow), h("h1", {}, title), h("p", { className: "muted" }, text)), extra);
function bar(className, value) {
  const fill = h("div", { className });
  fill.style.width = `${value}%`;
  return fill;
}

function icon(...paths) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.append(...paths.map((d) => { const path = document.createElementNS(ns, "path"); path.setAttribute("d", d); return path; }));
  return svg;
}
const EYE = ["M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z", "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"];
const tick = () => icon("M5 12.5l4.5 4.5L19 7.5");

function loginView() {
  const email = h("input", { id: "email", type: "email", autocomplete: "username", placeholder: "you@example.com", required: true });
  const password = h("input", { id: "password", type: "password", autocomplete: "current-password", required: true });
  const error = h("p", { className: "flash error", role: "alert", hidden: true });
  const button = h("button", { className: "primary", type: "submit" }, "Sign in");
  const eye = h("button", { className: "eye", type: "button", onclick: () => reveal(password.type === "password") });
  function reveal(shown) {
    password.type = shown ? "text" : "password";
    eye.setAttribute("aria-label", shown ? "Hide password" : "Show password");
    eye.replaceChildren(icon(...EYE, ...(shown ? ["M4 4l16 16"] : [])));
  }
  reveal(false);
  const sample = (title, done) => h("li", { className: done ? "done" : "" }, h("span", {}, done && tick()), title);
  view.replaceChildren(h("div", { className: "login" },
    h("section", { className: "login-hero" },
      h("div", { className: "login-brand" }, h("span", {}, tick()), "Day by Day"),
      h("h1", {}, "Small steps, every day."),
      h("p", {}, "Plan your day, tick things off and see how far you've come."),
      h("ul", { className: "login-sample", "aria-hidden": "true" }, sample("Morning walk", true), sample("Read 10 pages", true), sample("Plan tomorrow", false))),
    h("section", { className: "login-main" }, h("form", { className: "login-card", onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      reveal(false);
      button.disabled = true;
      button.textContent = "Signing in…";
      try { await ok(db.auth.signInWithPassword({ email: email.value.trim(), password: password.value })); }
      catch (problem) {
        error.textContent = problem.code === "invalid_credentials" ? "That email or password isn't right. Please try again." : `Could not sign in: ${problem.message || "check your connection"}`;
        error.hidden = false;
      } finally { button.disabled = false; button.textContent = "Sign in"; }
    } }, h("h2", {}, "Welcome back"), h("p", { className: "muted" }, "Sign in to see today's list."), error,
      h("label", { htmlFor: "email" }, "Email"), email,
      h("label", { htmlFor: "password" }, "Password"), h("div", { className: "password" }, password, eye), button))));
}

async function todayView(param) {
  const today = todayIn(settings.timezone);
  const day = validDay(param) ? param : today;
  await ok(db.rpc("ensure_day", { day }));
  let [tasks, notes] = await Promise.all([
    ok(db.from("daily_tasks").select("id,title,completed,recurring_id").eq("task_date", day).order("id")),
    ok(db.from("daily_notes").select("note").eq("task_date", day)),
  ]);
  const summary = h("div"), list = h("div"), count = h("span", { className: "pill" });
  const go = (d) => { location.hash = d === today ? "today" : `today/${d}`; };

  function draw() {
    const done = tasks.filter((t) => t.completed).length;
    const pct = percent(done, tasks.length);
    count.textContent = `${tasks.length} task${tasks.length === 1 ? "" : "s"}`;
    summary.replaceChildren(h("section", { className: "stats" }, stat("Completed", done, String(tasks.length)), stat("Completion", `${pct}%`), stat("Still to do", tasks.length - done)),
      h("div", { className: "progress" }, bar("", pct)));
    list.replaceChildren(tasks.length ? h("ul", { className: "tasklist" }, tasks.map((task) => h("li", { className: `taskrow${task.completed ? " is-done" : ""}` },
      h("button", { className: "check", type: "button", role: "checkbox", "aria-checked": String(task.completed), "aria-label": task.title, onclick: (e) => busy(e.currentTarget, async () => {
        const completed = !task.completed;
        const rows = await ok(db.from("daily_tasks").update({ completed }).eq("id", task.id).select("id"));
        if (!rows.length) throw new Error("this task no longer exists");
        task.completed = completed;
        draw();
      }) }),
      h("span", { className: "tasktitle" }, task.title), task.recurring_id && h("span", { className: "tag" }, "Recurring"),
      h("button", { className: "remove", type: "button", "aria-label": `Remove ${task.title}`, onclick: (e) => {
        if (!confirm("Remove this task from this date only?")) return;
        busy(e.currentTarget, async () => {
          await ok(db.from("daily_tasks").delete().eq("id", task.id));
          tasks = tasks.filter((t) => t !== task);
          draw();
        });
      } }, "×")))) : h("div", { className: "empty" }, "No tasks yet. Add one below, or set up recurring tasks."));
  }
  draw();

  const title = h("input", { placeholder: "Add a task for this day…", maxLength: 180, required: true, "aria-label": "New task" });
  const add = h("button", { className: "primary" }, "Add task");
  const note = h("textarea", { rows: 4, value: notes[0]?.note || "", placeholder: "Write a quick note about your day…", "aria-label": "Reflection" });
  const save = h("button", { className: "primary" }, "Save reflection");
  return [
    head("YOUR DAILY CHECK-IN", "One day at a time.", "Check off what you did. Progress is information, not a judgement.",
      h("div", { className: "datepick" }, h("button", { className: "iconbtn", "aria-label": "Previous day", onclick: () => go(shift(day, -1)) }, "‹"),
        h("input", { type: "date", value: day, "aria-label": "Choose date", onchange: (e) => validDay(e.target.value) && go(e.target.value) }),
        h("button", { className: "iconbtn", "aria-label": "Next day", onclick: () => go(shift(day, 1)) }, "›"))),
    summary,
    h("section", { className: "panel" }, h("div", { className: "panelhead" }, h("h2", {}, day === today ? "Today" : pretty(day)), count), list,
      h("form", { className: "addform", onsubmit: (e) => {
        e.preventDefault();
        const text = title.value.trim();
        if (text) busy(add, async () => {
          tasks.push(await ok(db.from("daily_tasks").insert({ task_date: day, title: text }).select("id,title,completed,recurring_id").single()));
          title.value = "";
          draw();
        });
      } }, title, add)),
    h("section", { className: "panel" }, h("h2", {}, "End-of-day reflection"), h("p", { className: "muted" }, "What helped? What got in the way? What will you adjust tomorrow?"),
      h("form", { onsubmit: (e) => {
        e.preventDefault();
        busy(save, async () => {
          await ok(db.from("daily_notes").upsert({ task_date: day, note: note.value.trim() }, { onConflict: "user_id,task_date" }));
          say("Reflection saved.");
        });
      } }, note, h("div", { className: "formfoot" }, save))),
  ];
}

async function recurringView() {
  const tasks = await ok(db.from("recurring_tasks").select("id,title,active").order("active", { ascending: false }).order("id"));
  const title = h("input", { placeholder: "e.g. Exercise for 30 minutes", maxLength: 180, required: true, "aria-label": "New recurring task" });
  const add = h("button", { className: "primary" }, "Add recurring task");
  return [
    head("SET UP YOUR BASELINE", "Recurring tasks", "These are copied into each day that has no tasks yet. Pausing one won't change past days."),
    h("section", { className: "panel" }, h("form", { className: "addform", onsubmit: (e) => {
      e.preventDefault();
      const text = title.value.trim();
      if (text) busy(add, async () => { await ok(db.from("recurring_tasks").insert({ title: text })); await render(); });
    } }, title, add),
    tasks.length ? h("ul", { className: "tasklist" }, tasks.map((task) => h("li", { className: `taskrow${task.active ? "" : " is-inactive"}` },
      h("span", { className: "tasktitle" }, task.title), h("span", { className: "tag" }, task.active ? "Active" : "Paused"),
      h("button", { className: "secondary", "aria-label": `${task.active ? "Pause" : "Activate"} ${task.title}`, onclick: (e) => busy(e.currentTarget, async () => {
        await ok(db.from("recurring_tasks").update({ active: !task.active }).eq("id", task.id)); await render();
      }) }, task.active ? "Pause" : "Activate")))) : h("div", { className: "empty" }, "No recurring tasks yet.")),
  ];
}

// Supabase returns limited pages, so keep reading until everything is loaded.
async function all(table, columns, order) {
  const rows = [];
  for (;;) {
    let query = db.from(table).select(columns);
    for (const column of order) query = query.order(column);
    const page = await ok(query.range(rows.length, rows.length + 499));
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}
function csvCell(value) {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // stop spreadsheets treating text as a formula
  return `"${text.replaceAll('"', '""')}"`;
}
async function exportCsv() {
  const [tasks, notes] = await Promise.all([all("daily_tasks", "id,task_date,title,completed,recurring_id", ["task_date", "id"]), all("daily_notes", "task_date,note", ["task_date"])]);
  const byDay = new Map(notes.map((n) => [n.task_date, n.note]));
  const rows = [["Date", "Task", "Completed", "Task type", "Daily reflection"], ...tasks.map((t) => [t.task_date, t.title, t.completed ? "Yes" : "No", t.recurring_id ? "recurring" : "one-off", byDay.get(t.task_date) || ""])];
  for (const n of notes) if (n.note && !tasks.some((t) => t.task_date === n.task_date)) rows.push([n.task_date, "", "", "", n.note]);
  const url = URL.createObjectURL(new Blob(["\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv" }));
  h("a", { href: url, download: "progress-tracker.csv" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function group(tasks, keyOf) {
  const groups = new Map();
  for (const task of tasks) {
    const key = keyOf(task.task_date);
    const g = groups.get(key) || { key, total: 0, done: 0 };
    g.total++; g.done += task.completed ? 1 : 0;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => (a.key < b.key ? 1 : -1));
}
async function reportsView() {
  const today = todayIn(settings.timezone);
  const everything = (await all("daily_tasks", "id,task_date,title,completed", ["task_date", "id"])).filter((t) => t.task_date <= today);
  const body = h("div");
  const period = h("select", { "aria-label": "Period", onchange: draw }, h("option", { value: "30" }, "Last 30 days"), h("option", { value: "90" }, "Last 90 days"), h("option", { value: "365" }, "Last year"), h("option", { value: "all" }, "All time"));
  const table = (title, label, rows, cell) => h("section", { className: "panel" }, h("h2", {}, title), h("div", { className: "tablewrap" }, h("table", {},
    h("thead", {}, h("tr", {}, [label, "Done", "Missed", "Rate"].map((x) => h("th", {}, x)))),
    h("tbody", {}, rows.map((r) => h("tr", {}, h("td", {}, cell(r.key)), h("td", {}, String(r.done)), h("td", {}, String(r.total - r.done)), h("td", {}, h("span", { className: "percentchip" }, `${percent(r.done, r.total)}%`))))))));
  function draw() {
    const start = period.value === "all" ? "" : shift(today, 1 - Number(period.value));
    const tasks = everything.filter((t) => t.task_date >= start);
    if (!tasks.length) return body.replaceChildren(h("section", { className: "panel empty" }, "No tasks recorded in this period."));
    const done = tasks.filter((t) => t.completed).length;
    const days = group(tasks, (d) => d);
    const weeks = group(tasks, (d) => shift(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7)));
    const missed = new Map();
    for (const t of tasks) if (!t.completed) missed.set(t.title, (missed.get(t.title) || 0) + 1);
    body.replaceChildren(
      h("section", { className: "stats" }, stat("Tasks completed", done, String(tasks.length)), stat("Completion", `${percent(done, tasks.length)}%`), stat("Days tracked", days.length)),
      h("section", { className: "panel" }, h("h2", {}, "Weekly completion"), h("div", { className: "bars" }, weeks.map((w) => h("div", { className: "barrow" }, h("span", { className: "barlabel" }, `From ${w.key.slice(8)}/${w.key.slice(5, 7)}/${w.key.slice(2, 4)}`), h("div", { className: "bartrack" }, bar("barfill", percent(w.done, w.total))), h("span", { className: "barvalue" }, `${percent(w.done, w.total)}%`))))),
      table("Monthly completion", "Month", group(tasks, (d) => d.slice(0, 7)), (k) => k),
      table("Daily history", "Date", days, (k) => h("a", { href: `#today/${k}` }, pretty(k))),
      h("section", { className: "panel" }, h("h2", {}, "Tasks most often left incomplete"), missed.size ? h("ul", { className: "missedlist" }, [...missed].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t, n]) => h("li", {}, h("span", {}, t), h("strong", {}, `${n} time${n === 1 ? "" : "s"}`)))) : h("p", { className: "muted" }, "Nothing missed.")));
  }
  draw();
  return [head("LOOK BACK, LEARN, ADJUST", "Your progress", "Days with no tasks are not counted.", h("div", { className: "datepick" }, period,
    h("button", { className: "primary", onclick: async (e) => {
      const button = e.currentTarget; button.disabled = true;
      try { await exportCsv(); } catch (error) { say(`Export failed: ${error.message}`, true); } finally { button.disabled = false; }
    } }, "Export CSV"))), body];
}

const canPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
async function pushManager() {
  await navigator.serviceWorker.register("sw.js");
  return (await navigator.serviceWorker.ready).pushManager;
}
async function saveSubscription(subscription) {
  const { endpoint, keys } = subscription.toJSON();
  await ok(db.from("push_subscriptions").upsert({ endpoint, p256dh: keys.p256dh, auth: keys.auth }, { onConflict: "endpoint" }));
}
async function turnOnPush() {
  // Ask first: iPhone only allows this directly after a tap.
  if (await Notification.requestPermission() !== "granted") throw new Error("notifications are blocked. Allow them for Day by Day in your phone's settings");
  const manager = await pushManager();
  const raw = atob(config.vapidPublicKey.replaceAll("-", "+").replaceAll("_", "/"));
  const subscription = await manager.getSubscription() || await manager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
  await saveSubscription(subscription);
}
async function turnOffPush() {
  const subscription = canPush && await (await pushManager()).getSubscription();
  if (!subscription) return;
  await ok(db.from("push_subscriptions").delete().eq("endpoint", subscription.endpoint));
  await subscription.unsubscribe();
}
async function pushPanel() {
  const panel = (...content) => h("section", { className: "panel stack" }, h("h2", {}, "Notifications"), ...content);
  if (!canPush) return panel(h("p", { className: "muted" }, "On iPhone, add this app to your home screen and open it from that icon to turn on notifications (iOS 16.4 or newer)."));
  let on = false;
  try {
    const subscription = Notification.permission === "granted" && await (await pushManager()).getSubscription();
    if (subscription) { await saveSubscription(subscription); on = true; }
  } catch (error) { return panel(h("p", { className: "muted" }, `Could not check notifications: ${error.message}`)); }
  const act = (label, className, work) => h("button", { className, onclick: (e) => busy(e.currentTarget, work) }, label);
  if (!on) return panel(h("p", { className: "muted" }, "Get your morning and night reminders on this device."), act("Turn on notifications", "primary", async () => { await turnOnPush(); await render(); say("Notifications are on."); }));
  return panel(h("p", { className: "muted" }, "Reminders are on for this device."),
    act("Send a test", "primary", async () => { await ok(db.rpc("send_test_push")); say("Test sent. It should appear within a few seconds."); }),
    act("Turn off", "secondary", async () => { await turnOffPush(); await render(); say("Notifications are off for this device."); }));
}

async function settingsView() {
  const zone = h("select", {}, Object.entries(ZONES).map(([value, label]) => h("option", { value }, `${label} time`)));
  zone.value = settings.timezone;
  const morning = h("input", { type: "time", required: true, value: settings.morning_time.slice(0, 5) });
  const night = h("input", { type: "time", required: true, value: settings.night_time.slice(0, 5) });
  const save = h("button", { className: "primary" }, "Save settings");
  return [head("MAKE IT YOURS", "Settings", "Choose where you are now. Your days and reminder times follow this."),
    h("section", { className: "panel" }, h("form", { className: "stack", onsubmit: (e) => {
      e.preventDefault();
      busy(save, async () => {
        const next = { timezone: zone.value, morning_time: morning.value, night_time: night.value };
        const rows = await ok(db.from("settings").update(next).eq("user_id", settings.user_id).select());
        if (!rows.length) throw new Error("settings were not found");
        settings = rows[0];
        say("Settings saved.");
      });
    } }, h("label", {}, "Time zone", zone), h("label", {}, "Morning reminder", morning), h("label", {}, "Night reminder", night), save)),
    await pushPanel(),
    h("section", { className: "panel" }, h("button", { className: "secondary", onclick: async () => {
      try { await turnOffPush(); } catch { /* still sign out */ }
      const { error } = await db.auth.signOut({ scope: "local" });
      if (error) say(`Could not sign out: ${error.message}`, true);
    } }, "Sign out on this device"))];
}

async function render() {
  const id = ++renderId;
  nav.hidden = !signedIn;
  document.body.classList.toggle("signed-out", !signedIn);
  if (!signedIn) return loginView();
  const [route, param] = (location.hash.slice(1) || "today").split("/");
  const page = { today: todayView, recurring: recurringView, reports: reportsView, settings: settingsView }[route] || todayView;
  for (const link of nav.children) link.hash === `#${route}` ? link.setAttribute("aria-current", "page") : link.removeAttribute("aria-current");
  try {
    if (!settings) {
      let rows = await ok(db.from("settings").select("*"));
      if (!rows.length) rows = await ok(db.from("settings").insert({}).select());
      if (id !== renderId) return;
      settings = rows[0];
    }
    shownToday = todayIn(settings.timezone);
    const content = await page(param);
    if (id === renderId) view.replaceChildren(...content);
  } catch (error) {
    if (id !== renderId) return;
    view.replaceChildren(h("section", { className: "panel" }, h("h2", {}, "Couldn't load your tracker"), h("p", { className: "muted" }, error.message || "Check your connection."), h("button", { className: "primary", onclick: render }, "Try again")));
  }
}

if (!config.url || !config.publishableKey) {
  view.replaceChildren(h("section", { className: "panel narrow" }, h("h2", {}, "Not connected yet"), h("p", { className: "muted" }, "Add the Supabase project URL and publishable key to config.js.")));
} else {
  db = window.supabase.createClient(config.url, config.publishableKey);
  addEventListener("hashchange", () => { flash.hidden = true; scrollTo(0, 0); render(); });
  // Move to the new day when the app is reopened after midnight.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && signedIn && settings && shownToday !== todayIn(settings.timezone) && ["", "#today"].includes(location.hash)) render();
  });
  db.auth.onAuthStateChange((event, session) => {
    const next = Boolean(session);
    if (event !== "INITIAL_SESSION" && next === signedIn) return;
    signedIn = next;
    settings = undefined;
    setTimeout(render, 0); // Supabase calls must not run inside this callback.
  });
}
