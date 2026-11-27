# TriageGrid — HTML, CSS, JavaScript + Python Version

## Folder Structure

- `frontend/` — Pure HTML5, CSS3, and Vanilla JavaScript (no frameworks or build step)
  - `index.html` — Application shell, sidebar, modals, and chart drawer
  - `styles.css` — Full Light/Dark theme stylesheet and responsive layout
  - `app.js` — Client UI renderer and REST API integration
- `backend/` — Pure Python 3 standard library server (zero external pip installs needed)
  - `server.py` — HTTP REST API and static frontend server (port `8000`)
  - `allocation_engine.py` — Triage prioritization, 4-stage clinical care pathways, bay/staff matching, and regional EMS routing engine
  - `seed_data.py` — Initial patients, beds, staff, equipment, 5 regional hospitals, live en-route ambulances, and ER analytics (synced to 47 daily arrivals)

## How to Run

1. Open a terminal in the project root folder.
2. Start the Python server:

```bash
python3 backend/server.py
```

3. Open your browser to `http://localhost:8000`.
