# Day by Day — Personal Progress Tracker

A local-first daily checklist app built with Python, Flask, SQLite, HTML, and CSS.

## Requirements
- macOS
- Python 3.10 or newer (Python 3.11+ recommended)
- Visual Studio Code (optional but recommended)

## Run on your Mac

1. Extract this folder and open it in VS Code.
2. In VS Code, choose **Terminal → New Terminal**.
3. Create a virtual environment:

   ```bash
   python3 -m venv .venv
   source .venv/bin/activate
   ```

4. Install the dependency:

   ```bash
   python -m pip install -r requirements.txt
   ```

5. Start the app:

   ```bash
   python app.py
   ```

6. Open <http://127.0.0.1:5000> in your Mac browser.

The first run creates `tracker.db` in this folder. **Back up this file**; it contains your tasks and history.

## Use from your iPhone on the same Wi-Fi

Only do this on a trusted private Wi-Fi network.

1. Find your Mac's local IP address in **System Settings → Wi-Fi → Details → TCP/IP**.
2. Stop the app with `Control+C` in the terminal.
3. Start it on the local network interface:

   ```bash
   flask --app app run --host 0.0.0.0 --port 5000
   ```

4. On the iPhone, open `http://YOUR-MAC-IP:5000` (replace with the Mac's actual local IP).

This starter has no login, so **do not expose it to the public internet or use it on untrusted networks**. Keep the Mac and phone on your trusted Wi-Fi. The app must be running on the Mac to access it from the phone.

## How daily records work
- Active recurring tasks are copied to a date the first time you open that date.
- Daily tasks are snapshots; changes to recurring tasks do not rewrite past dates.
- One-off tasks can be added to a single day.
- Daily reflections are stored by date.
- Reports show a rolling 120-day window, with daily, weekly, monthly and task-level summaries.
- Export a CSV from the Reports page for backup or further analysis.

## Current limitations
- This version does not send a scheduled 10 PM notification. It shows a reminder on the daily page. Browser notifications/push can be added in a later step.
- No authentication is included; use locally only on a trusted network.
- The 120-day report is a rolling window ending today, not a fixed start date. We can add a configurable four-month experiment start/end date in the next iteration.
