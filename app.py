from flask import Flask, render_template, request, redirect, url_for, Response, flash
import sqlite3, csv, io, os
from datetime import date, datetime, timedelta
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "tracker.db"
app = Flask(__name__)
app.secret_key = os.environ.get("TRACKER_SECRET_KEY", "local-dev-change-me")


def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    with db() as con:
        con.executescript("""
        CREATE TABLE IF NOT EXISTS recurring_tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS daily_tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_date TEXT NOT NULL,
            title_snapshot TEXT NOT NULL,
            completed INTEGER NOT NULL DEFAULT 0,
            source TEXT NOT NULL DEFAULT 'one-off',
            source_id INTEGER,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(task_date, source, source_id, title_snapshot)
        );
        CREATE TABLE IF NOT EXISTS daily_notes (
            task_date TEXT PRIMARY KEY,
            note TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_daily_tasks_date ON daily_tasks(task_date);
        """)


def ensure_day(day: str):
    """Snapshot active recurring tasks into this date once; historical snapshots never change."""
    date.fromisoformat(day)
    with db() as con:
        existing = con.execute("SELECT 1 FROM daily_tasks WHERE task_date=? LIMIT 1", (day,)).fetchone()
        if not existing:
            recurring = con.execute("SELECT id, title FROM recurring_tasks WHERE active=1 ORDER BY id").fetchall()
            for task in recurring:
                con.execute("""INSERT OR IGNORE INTO daily_tasks
                    (task_date, title_snapshot, source, source_id) VALUES (?, ?, 'recurring', ?)""",
                    (day, task["title"], task["id"]))
        con.execute("INSERT OR IGNORE INTO daily_notes(task_date, note) VALUES (?, '')", (day,))


def valid_day(raw):
    try:
        return date.fromisoformat(raw).isoformat()
    except (ValueError, TypeError):
        return date.today().isoformat()


def day_summary(day):
    with db() as con:
        row = con.execute("""SELECT COUNT(*) total, COALESCE(SUM(completed),0) done
                              FROM daily_tasks WHERE task_date=?""", (day,)).fetchone()
    total, done = row["total"], row["done"]
    return {"date": day, "total": total, "done": done,
            "missed": total-done, "percent": round(done*100/total) if total else 0}


@app.route("/")
def index():
    selected = valid_day(request.args.get("date", date.today().isoformat()))
    ensure_day(selected)
    with db() as con:
        tasks = con.execute("SELECT * FROM daily_tasks WHERE task_date=? ORDER BY id", (selected,)).fetchall()
        note_row = con.execute("SELECT note FROM daily_notes WHERE task_date=?", (selected,)).fetchone()
    summary = day_summary(selected)
    previous = (date.fromisoformat(selected) - timedelta(days=1)).isoformat()
    next_day = (date.fromisoformat(selected) + timedelta(days=1)).isoformat()
    return render_template("index.html", selected=selected, tasks=tasks, note=note_row["note"] if note_row else "",
                           summary=summary, previous=previous, next_day=next_day, today=date.today().isoformat())


@app.post("/tasks/add")
def add_task():
    selected = valid_day(request.form.get("date"))
    title = request.form.get("title", "").strip()
    if title:
        with db() as con:
            con.execute("INSERT INTO daily_tasks(task_date,title_snapshot,source) VALUES (?,?,'one-off')", (selected, title))
        flash("Task added to this day's checklist.")
    return redirect(url_for("index", date=selected))


@app.post("/tasks/<int:task_id>/toggle")
def toggle_task(task_id):
    selected = valid_day(request.form.get("date"))
    with db() as con:
        con.execute("UPDATE daily_tasks SET completed=CASE completed WHEN 1 THEN 0 ELSE 1 END WHERE id=? AND task_date=?", (task_id, selected))
    return redirect(url_for("index", date=selected))


@app.post("/tasks/<int:task_id>/delete")
def delete_task(task_id):
    selected = valid_day(request.form.get("date"))
    with db() as con:
        con.execute("DELETE FROM daily_tasks WHERE id=? AND task_date=?", (task_id, selected))
    return redirect(url_for("index", date=selected))


@app.post("/notes")
def save_notes():
    selected = valid_day(request.form.get("date"))
    note = request.form.get("note", "").strip()
    with db() as con:
        con.execute("INSERT INTO daily_notes(task_date,note) VALUES (?,?) ON CONFLICT(task_date) DO UPDATE SET note=excluded.note", (selected, note))
    flash("Daily reflection saved.")
    return redirect(url_for("index", date=selected))


@app.route("/recurring", methods=["GET", "POST"])
def recurring():
    if request.method == "POST":
        title = request.form.get("title", "").strip()
        if title:
            with db() as con:
                con.execute("INSERT INTO recurring_tasks(title) VALUES (?)", (title,))
            flash("Recurring task added. It will appear in new daily checklists, not overwrite past days.")
        return redirect(url_for("recurring"))
    with db() as con:
        tasks = con.execute("SELECT * FROM recurring_tasks ORDER BY active DESC, id").fetchall()
    return render_template("recurring.html", tasks=tasks)


@app.post("/recurring/<int:task_id>/toggle")
def toggle_recurring(task_id):
    with db() as con:
        con.execute("UPDATE recurring_tasks SET active=CASE active WHEN 1 THEN 0 ELSE 1 END WHERE id=?", (task_id,))
    flash("Recurring task setting updated.")
    return redirect(url_for("recurring"))


@app.route("/reports")
def reports():
    end = date.today()
    start = end - timedelta(days=119)
    with db() as con:
        rows = con.execute("""SELECT task_date, COUNT(*) total, COALESCE(SUM(completed),0) done
                              FROM daily_tasks WHERE task_date BETWEEN ? AND ?
                              GROUP BY task_date ORDER BY task_date""", (start.isoformat(), end.isoformat())).fetchall()
        all_rows = con.execute("""SELECT task_date, title_snapshot, completed, source
                                   FROM daily_tasks WHERE task_date BETWEEN ? AND ?
                                   ORDER BY task_date, id""", (start.isoformat(), end.isoformat())).fetchall()
    by_date = {r["task_date"]: {"total": r["total"], "done": r["done"]} for r in rows}
    daily = []
    for offset in range(120):
        d = (start + timedelta(days=offset)).isoformat()
        item = by_date.get(d, {"total": 0, "done": 0})
        daily.append({"date": d, "total": item["total"], "done": item["done"],
                      "missed": item["total"]-item["done"],
                      "percent": round(item["done"]*100/item["total"]) if item["total"] else None})
    weekly = []
    for i in range(0, 120, 7):
        group = daily[i:i+7]
        populated = [x for x in group if x["total"]]
        total = sum(x["total"] for x in populated); done = sum(x["done"] for x in populated)
        weekly.append({"label": f"{group[0]['date'][5:]} – {group[-1]['date'][5:]}", "total": total,
                       "done": done, "percent": round(done*100/total) if total else None})
    monthly_map = {}
    for item in daily:
        key = item["date"][:7]
        m = monthly_map.setdefault(key, {"label": key, "total": 0, "done": 0})
        m["total"] += item["total"]; m["done"] += item["done"]
    monthly = [{**m, "percent": round(m["done"]*100/m["total"]) if m["total"] else None} for m in monthly_map.values()]
    total = sum(x["total"] for x in daily); done = sum(x["done"] for x in daily)
    summary = {"total": total, "done": done, "missed": total-done,
               "percent": round(done*100/total) if total else 0,
               "days_tracked": sum(1 for x in daily if x["total"])}
    # Most frequently missed task names; names are snapshots from each day.
    misses = {}
    for row in all_rows:
        if not row["completed"]:
            misses[row["title_snapshot"]] = misses.get(row["title_snapshot"], 0) + 1
    most_missed = sorted(misses.items(), key=lambda x: (-x[1], x[0]))[:8]
    return render_template("reports.html", daily=daily, weekly=weekly, monthly=monthly,
                           summary=summary, most_missed=most_missed, start=start.isoformat(), end=end.isoformat())


@app.route("/export.csv")
def export_csv():
    with db() as con:
        rows = con.execute("""SELECT t.task_date, t.title_snapshot, t.completed, t.source, COALESCE(n.note,'') note
                              FROM daily_tasks t LEFT JOIN daily_notes n ON n.task_date=t.task_date
                              ORDER BY t.task_date, t.id""").fetchall()
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["Date", "Task", "Completed", "Task type", "Daily reflection"])
    for row in rows:
        writer.writerow([row["task_date"], row["title_snapshot"], "Yes" if row["completed"] else "No", row["source"], row["note"]])
    return Response(output.getvalue(), mimetype="text/csv", headers={"Content-Disposition": "attachment; filename=progress-tracker.csv"})


@app.route("/health")
def health():
    return {"status": "ok"}


init_db()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5001, debug=False)
