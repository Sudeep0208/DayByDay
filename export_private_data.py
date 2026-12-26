"""Turn local tracker.db into private/import.sql. Reads the database; never changes it."""
import os
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent
con = sqlite3.connect(f"{(ROOT / 'tracker.db').as_uri()}?mode=ro", uri=True)


def q(value):
    return "'" + str(value).replace("'", "''") + "'"


if con.execute("SELECT COUNT(*) FROM recurring_tasks").fetchone()[0]:
    raise SystemExit("Recurring tasks found: this script only handles daily tasks and notes.")
tasks = con.execute("SELECT task_date, title_snapshot, completed, created_at FROM daily_tasks ORDER BY id").fetchall()
notes = con.execute("SELECT task_date, note FROM daily_notes WHERE note <> '' ORDER BY task_date").fetchall()

lines = ["-- PRIVATE. Run once, after creating your login user.", "set standard_conforming_strings = on;",
         "do $import$", "declare u uuid;", "begin",
         "  if (select count(*) from auth.users) <> 1 then raise exception 'Expected exactly one user'; end if;",
         "  if exists (select 1 from public.daily_tasks) then raise exception 'Tasks already exist; import stopped'; end if;",
         "  select id into u from auth.users;",
         "  insert into public.settings(user_id) values (u) on conflict do nothing;"]
for day, title, done, created in tasks:
    lines.append("  insert into public.daily_tasks(user_id,task_date,title,completed,created_at) values "
                 f"(u,{q(day)},{q(title)},{'true' if done else 'false'},{q(created + '+00')});")
for day, note in notes:
    lines.append(f"  insert into public.daily_notes(user_id,task_date,note) values (u,{q(day)},{q(note)});")
lines.append("end $import$;")

out = ROOT / "private" / "import.sql"
out.parent.mkdir(mode=0o700, exist_ok=True)
fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f:
    f.write("\n".join(lines) + "\n")
print(f"Exported {len(tasks)} tasks and {len(notes)} notes to {out}")
