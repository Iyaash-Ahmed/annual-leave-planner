# Annual Leave Planner (rebuild of annualleave.gaafudhaalu.gov.mv)

**Live (staff PIN required):** https://iyaash-ahmed.github.io/gsc-gdh-dashboard/annual-leave/  (Office Tools on the staff dashboard)

ASP.NET Core (.NET 9) rebuild of the old Hostinger annual-leave site for
Government Services Centre - Gaafu Dhaalu Atoll, with all of its data.

## Run it
1. Open `AnnualLeave.sln` in Visual Studio.
2. Press **F5** (or Ctrl+F5). NuGet restores `Microsoft.Data.Sqlite` on the first build.
3. The browser opens at **http://localhost:5080**.

From a terminal instead: `cd AnnualLeave` then `dotnet run`.

## Where the data came from
- `Data/seed.sql` is loaded into `App_Data/annualleave.db` (SQLite) on first run.
- **Leave records (340)**: `u224251139_annualleave.leave_event` from the Hostinger backup of 17 Nov 2026
  (Google Drive › Hostinger-Backup-2026-11-17 › hosting).
- **Staff names (71)**: the old `person` table was empty, so names were matched by ID card number
  from the office asset database. All 38 staff with leave matched. ID card numbers are **not** in this repo:
  staff are identified by codes (S001, S002, ...).
- Two old records have bad dates (one missing a first day, one ending before it starts). They show under
  "records to fix" in the toolbar instead of on the planner.

To start again from the original data, stop the app and delete `App_Data/annualleave.db`.

## How it works
- Rows are staff, columns are days of the selected year. Fri/Sat are shaded.
- Drag across a row to add leave, drag a bar to move it, drag its edge to resize, click it to edit/delete.
- Click a name to edit staff, untick Active to hide someone who has left.
- The number beside each name is working days (Sun–Thu) used in that year, out of the
  entitlement in `appsettings.json` (`App:AnnualEntitlementDays`, default 30).
- Leave end dates are stored exclusive (day after the last day), same as the original database.

## API
`GET /api/persons`, `POST /api/persons`, `PUT /api/persons/{id}`, `DELETE /api/persons/{id}`
`GET /api/events?start=yyyy-MM-dd&end=yyyy-MM-dd`, `GET /api/events/invalid`,
`POST /api/events`, `PUT /api/events/{id}`, `DELETE /api/events/{id}`

Scheduler UI: DayPilot Lite (Apache 2.0), bundled in `wwwroot/lib/daypilot`.

## Online version
The version on the staff dashboard is the same front end (`wwwroot/js/app.js`) with a Supabase backend
instead of the ASP.NET API. Its files are in the [gsc-gdh-dashboard](https://github.com/Iyaash-Ahmed/gsc-gdh-dashboard/tree/main/annual-leave) repo.
`online/schema.sql` creates the Supabase tables and the PIN-checked `al_*` functions it uses.
The tables are not exposed to the public API key; every read and write checks the dashboard PIN on the server.
