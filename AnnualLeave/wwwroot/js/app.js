/* Annual Leave Planner — front end (DayPilot Lite Scheduler).
   Leave end dates are exclusive (the day after the last day), matching the original database. */
(function () {
    "use strict";

    const DAY_MS = 86400000;

    const state = {
        year: initialYear(),
        config: { entitlementDays: 30, weekendDays: [5, 6] },
        persons: [],
        personById: new Map(),
        events: [],          // valid leave overlapping the loaded year
        invalid: [],         // records with bad dates
        totals: new Map(),   // personId -> working days in the loaded year
        search: "",
        onlyWithLeave: false,
        showInactive: false
    };

    const $ = (sel) => document.querySelector(sel);
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

    // ---------- date helpers (whole days, UTC based, no time-zone drift) ----------

    function dayNum(value) {
        if (value === null || value === undefined) return null;
        const s = String(value);
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
        if (!m) return null;
        return Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS);
    }
    const ymdUtc = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
    function iso(day) {
        const d = new Date(day * DAY_MS);
        const p = (n) => String(n).padStart(2, "0");
        return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
    }
    const isoT = (day) => iso(day) + "T00:00:00";
    const dow = (day) => (((day + 4) % 7) + 7) % 7; // 0 = Sunday
    function nice(day) {
        const d = new Date(day * DAY_MS);
        return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    }
    function todayNum() {
        const n = new Date();
        return ymdUtc(n.getFullYear(), n.getMonth() + 1, n.getDate());
    }
    function isWeekend(day) { return state.config.weekendDays.includes(dow(day)); }
    function workingDays(start, end) {
        let n = 0;
        for (let d = start; d < end; d++) if (!isWeekend(d)) n++;
        return n;
    }
    function initialYear() {
        const h = parseInt(location.hash.replace("#", ""), 10);
        return h >= 2000 && h <= 2100 ? h : new Date().getFullYear();
    }
    const yearStart = () => ymdUtc(state.year, 1, 1);
    const yearEnd = () => ymdUtc(state.year + 1, 1, 1);

    // ---------- API ----------

    // The online (GitHub Pages) build sets window.AL_API to talk to Supabase instead of the ASP.NET API.
    const ONLINE = typeof window.AL_API === "function";

    async function api(method, url, body) {
        if (ONLINE) return window.AL_API(method, url, body);
        const res = await fetch(url, {
            method,
            headers: body ? { "Content-Type": "application/json" } : {},
            body: body ? JSON.stringify(body) : undefined
        });
        if (res.status === 204) return null;
        let data = null;
        try { data = await res.json(); } catch { /* no body */ }
        if (!res.ok) throw new Error((data && (data.message || data.title)) || `Request failed (${res.status})`);
        return data;
    }

    // ---------- toast ----------

    let toastTimer = 0;
    function toast(msg, kind) {
        const t = $("#toast");
        t.textContent = msg;
        t.className = "toast show " + (kind || "");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { t.className = "toast"; }, 3800);
    }

    // ---------- derived data ----------

    function computeTotals() {
        const ys = yearStart(), ye = yearEnd();
        state.totals = new Map();
        for (const e of state.events) {
            const s = Math.max(dayNum(e.start), ys), en = Math.min(dayNum(e.end), ye);
            if (en <= s) continue;
            state.totals.set(e.personId, (state.totals.get(e.personId) || 0) + workingDays(s, en));
        }
    }

    function visiblePersons() {
        const q = state.search.trim().toLowerCase();
        const referenced = new Set(state.events.map((e) => e.personId));
        return state.persons.filter((p) => {
            if (!p.active && !state.showInactive && !referenced.has(p.id)) return false;
            if (state.onlyWithLeave && !referenced.has(p.id)) return false;
            if (q && !(p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q))) return false;
            return true;
        });
    }

    function overlaps(personId, s, e, exceptId) {
        return state.events.find((x) => x.personId === personId && x.id !== exceptId && dayNum(x.start) < e && dayNum(x.end) > s);
    }

    // ---------- scheduler ----------

    const dp = new DayPilot.Scheduler("dp", {
        startDate: isoT(yearStart()),
        days: yearEnd() - yearStart(),
        scale: "Day",
        cellWidth: 30,
        eventHeight: 40,
        rowMarginTop: 2,
        rowMarginBottom: 2,
        headerHeight: 22,
        rowHeaderWidth: 280,
        timeHeaders: [
            { groupBy: "Month", format: "MMMM yyyy" },
            { groupBy: "Day", format: "d" },
            { groupBy: "Day", format: "ddd" }
        ],
        heightSpec: "Fixed",
        height: computeHeight(),
        durationBarVisible: false,
        eventBorderRadius: 6,
        eventPadding: "0 6px",
        xssProtection: "Disabled",
        eventDeleteHandling: "Update",
        eventMoveHandling: "Update",
        eventResizeHandling: "Update",
        timeRangeSelectedHandling: "Enabled",
        cornerHtml: '<div class="corner">Staff <span>days used / entitlement</span></div>',

        onBeforeCellRender: (args) => {
            const d = dayNum(args.cell.start.toString());
            if (d === todayNum()) args.cell.properties.backColor = "#fff7e0";
            else if (isWeekend(d)) args.cell.properties.backColor = "#eef1f4";
        },

        onBeforeTimeHeaderRender: (args) => {
            const h = args.header;
            if (h.level === 0) return;
            const d = dayNum(h.start.toString());
            if (h.level === 2) h.html = h.start.toString("ddd").substring(0, 2);
            if (d === todayNum()) { h.backColor = "#fcd34d"; h.cssClass = "th-today"; }
            else if (isWeekend(d)) h.backColor = "#e3e8ee";
        },

        onBeforeRowHeaderRender: (args) => {
            const p = args.row.data.person;
            if (!p) return;
            const used = state.totals.get(p.id) || 0;
            const ent = state.config.entitlementDays;
            const pct = Math.min(100, Math.round((used / ent) * 100));
            const level = used > ent ? "over" : used >= ent * 0.8 ? "high" : "";
            args.row.html =
                `<div class="rh${p.active ? "" : " inactive"}">` +
                `<div class="rh-top"><span class="rh-name">${esc(p.name || p.id)}</span>` +
                `<span class="rh-days ${level}">${used}<small>/${ent}</small></span></div>` +
                `<div class="rh-bottom"><span class="rh-id">${esc(p.id)}${p.jobTitle ? " · " + esc(p.jobTitle) : ""}${p.active ? "" : " · inactive"}</span>` +
                `<span class="rh-bar"><i class="${level}" style="width:${pct}%"></i></span></div></div>`;
            args.row.toolTip = `${p.name} (${p.id}) — ${used} working day(s) of leave in ${state.year}. Click to edit.`;
        },

        onBeforeEventRender: (args) => {
            const d = args.data;
            const s = dayNum(d.start.toString()), e = dayNum(d.end.toString());
            const wd = workingDays(s, e);
            const span = e - s;
            const t = todayNum();
            const p = state.personById.get(d.resource);
            let style;
            if (e <= t) style = { back: "#e2e8f0", border: "#94a3b8", font: "#334155" };          // taken
            else if (s <= t) style = { back: "#fde68a", border: "#d97706", font: "#78350f" };     // on leave now
            else style = { back: "#bbf7d0", border: "#16a34a", font: "#14532d" };                 // upcoming
            d.backColor = style.back;
            d.borderColor = style.border;
            d.fontColor = style.font;
            d.html = span >= 3 ? `<b>${wd}</b>&nbsp;day${wd === 1 ? "" : "s"}` : `<b>${wd}</b>`;
            d.toolTip = `${p ? p.name : d.resource}\n${nice(s)} – ${nice(e - 1)}\n${wd} working day(s), ${span} calendar day(s)`;
        },

        onTimeRangeSelected: async (args) => {
            const s = dayNum(args.start.toString()), e = dayNum(args.end.toString());
            dp.clearSelection();
            await leaveForm({ personId: String(args.resource), start: s, end: e });
        },

        onEventMove: (args) => {
            const s = dayNum(args.newStart.toString()), e = dayNum(args.newEnd.toString());
            const clash = overlaps(String(args.newResource), s, e, args.e.data.id);
            if (clash) {
                args.preventDefault();
                toast(`Overlaps leave ${nice(dayNum(clash.start))} – ${nice(dayNum(clash.end) - 1)}.`, "error");
            }
        },

        onEventMoved: async (args) => {
            await saveExisting(args.e.data.id, String(args.newResource), dayNum(args.newStart.toString()), dayNum(args.newEnd.toString()));
        },

        onEventResize: (args) => {
            const s = dayNum(args.newStart.toString()), e = dayNum(args.newEnd.toString());
            if (e <= s) { args.preventDefault(); return; }
            const clash = overlaps(String(args.e.data.resource), s, e, args.e.data.id);
            if (clash) {
                args.preventDefault();
                toast(`Overlaps leave ${nice(dayNum(clash.start))} – ${nice(dayNum(clash.end) - 1)}.`, "error");
            }
        },

        onEventResized: async (args) => {
            await saveExisting(args.e.data.id, String(args.e.data.resource), dayNum(args.newStart.toString()), dayNum(args.newEnd.toString()));
        },

        onEventClick: async (args) => {
            const d = args.e.data;
            await leaveForm({ id: d.id, personId: String(d.resource), start: dayNum(d.start.toString()), end: dayNum(d.end.toString()) });
        },

        onEventDelete: async (args) => {
            args.preventDefault();
            const d = args.e.data;
            await confirmDelete({ id: d.id, personId: String(d.resource), start: dayNum(d.start.toString()), end: dayNum(d.end.toString()) });
        },

        onRowClick: async (args) => {
            const p = args.row.data.person;
            if (p) await staffForm(p);
        }
    });
    dp.init();

    function computeHeight() {
        const main = document.querySelector("main");
        const top = main ? main.getBoundingClientRect().top + 34 : 160;
        return Math.max(320, window.innerHeight - top - 14);
    }

    function render() {
        computeTotals();
        dp.resources = visiblePersons().map((p) => ({ id: p.id, name: p.name || p.id, person: p }));
        dp.events.list = state.events.map((e) => ({ id: e.id, start: e.start, end: e.end, resource: e.personId, text: "" }));
        dp.update();
        renderTodayBox();
        renderIssues();
    }

    function renderTodayBox() {
        const t = todayNum();
        const box = $("#todayBox");
        if (state.year !== new Date().getFullYear()) { box.innerHTML = ""; box.classList.add("hidden"); return; }
        const away = state.events.filter((e) => dayNum(e.start) <= t && dayNum(e.end) > t)
            .map((e) => state.personById.get(e.personId)).filter(Boolean);
        box.classList.remove("hidden");
        box.innerHTML = away.length
            ? `<span class="dot"></span><b>${away.length}</b> on leave today: ${away.slice(0, 3).map((p) => esc(p.name)).join(", ")}${away.length > 3 ? ` +${away.length - 3}` : ""}`
            : `<span class="dot ok"></span>Nobody on leave today`;
    }

    // ---------- loading ----------

    async function loadYear(scroll) {
        $("#yearLabel").textContent = state.year;
        if (location.hash !== "#" + state.year) history.replaceState(null, "", "#" + state.year);
        state.events = await api("GET", `/api/events?start=${iso(yearStart())}&end=${iso(yearEnd())}`);
        dp.startDate = isoT(yearStart());
        dp.days = yearEnd() - yearStart();
        render();
        if (scroll) scrollToSensibleDate();
    }

    function scrollToSensibleDate() {
        const t = todayNum();
        if (t >= yearStart() && t < yearEnd()) dp.scrollTo(isoT(Math.max(yearStart(), t - 10)));
        else dp.scrollTo(isoT(yearStart()));
    }

    async function loadPersons() {
        state.persons = await api("GET", "/api/persons");
        state.personById = new Map(state.persons.map((p) => [p.id, p]));
    }

    async function loadInvalid() {
        state.invalid = await api("GET", "/api/events/invalid");
    }

    // ---------- leave create / edit / delete ----------

    function staffOptions(includeId) {
        return state.persons
            .filter((p) => p.active || p.id === includeId)
            .map((p) => ({ id: p.id, name: `${p.name || p.id} (${p.id})` }));
    }

    async function leaveForm({ id, personId, start, end }) {
        const form = [
            { name: id ? "Edit leave" : "Add leave", type: "title" },
            { name: "Staff member", id: "personId", type: "searchable", options: staffOptions(personId) },
            { name: "First day", id: "start", type: "date", dateFormat: "d MMM yyyy" },
            { name: "Last day", id: "last", type: "date", dateFormat: "d MMM yyyy" }
        ];
        if (id) form.push({ name: "Delete this leave record", id: "remove", type: "checkbox" });
        const data = { personId: personId || "", start: isoT(start), last: isoT(end - 1), remove: false };

        const modal = await DayPilot.Modal.form(form, data, { okText: id ? "Save" : "Add leave", width: 420 });
        if (modal.canceled) return;
        const r = modal.result;

        if (id && r.remove) {
            await confirmDelete({ id, personId: r.personId, start, end });
            return;
        }
        const s = dayNum(String(r.start));
        const e = dayNum(String(r.last)) + 1;
        if (!r.personId) { toast("Choose a staff member.", "error"); return; }
        if (s === null || e === null || e <= s) { toast("The last day must be on or after the first day.", "error"); return; }
        const clash = overlaps(r.personId, s, e, id);
        if (clash) { toast(`Overlaps leave ${nice(dayNum(clash.start))} – ${nice(dayNum(clash.end) - 1)}.`, "error"); return; }

        try {
            const body = { personId: r.personId, start: iso(s), end: iso(e) };
            const saved = id ? await api("PUT", `/api/events/${id}`, body) : await api("POST", "/api/events", body);
            upsertLocal(saved);
            const wd = workingDays(s, e);
            toast(`${id ? "Updated" : "Added"}: ${state.personById.get(r.personId)?.name || r.personId}, ${wd} working day(s).`, "ok");
            if (state.invalid.some((x) => x.id === saved.id)) await loadInvalid();
            render();
        } catch (err) {
            toast(err.message, "error");
        }
    }

    async function saveExisting(id, personId, s, e) {
        try {
            const saved = await api("PUT", `/api/events/${id}`, { personId, start: iso(s), end: iso(e) });
            upsertLocal(saved);
            toast(`Saved: ${nice(s)} – ${nice(e - 1)} (${workingDays(s, e)} working day(s)).`, "ok");
            render();
        } catch (err) {
            toast(err.message, "error");
            await loadYear(false);
        }
    }

    function upsertLocal(saved) {
        state.events = state.events.filter((x) => x.id !== saved.id);
        const s = dayNum(saved.start), e = dayNum(saved.end);
        if (s < yearEnd() && e > yearStart()) state.events.push(saved);
    }

    async function confirmDelete({ id, personId, start, end }) {
        const p = state.personById.get(personId);
        const when = start !== null && end !== null && end > start ? `${nice(start)} – ${nice(end - 1)}` : "this record";
        const c = await DayPilot.Modal.confirm(`Delete leave for ${esc(p ? p.name : personId)}: ${when}?`, { okText: "Delete", cancelText: "Keep" });
        if (c.canceled) return;
        try {
            await api("DELETE", `/api/events/${id}`);
            state.events = state.events.filter((x) => x.id !== id);
            if (state.invalid.some((x) => x.id === id)) await loadInvalid();
            toast("Leave record deleted.", "ok");
            render();
        } catch (err) {
            toast(err.message, "error");
        }
    }

    // ---------- staff ----------

    async function staffForm(person) {
        const form = [
            { name: person ? "Edit staff member" : "Add staff member", type: "title" },
            ...(ONLINE && !person ? [] : [{ name: ONLINE ? "Staff code" : "ID card no. (staff ID)", id: "id", type: "text", disabled: !!person }]),
            { name: "First name", id: "first", type: "text" },
            { name: "Last name", id: "last", type: "text" },
            { name: "Job title", id: "jobTitle", type: "text" },
            { name: "Section / department", id: "department", type: "text" },
            { name: "Active (shown in the planner)", id: "active", type: "checkbox" }
        ];
        if (person) form.push({ name: "Delete this staff member", id: "remove", type: "checkbox" });
        const data = person
            ? { id: person.id, first: person.first, last: person.last, jobTitle: person.jobTitle, department: person.department, active: person.active, remove: false }
            : { id: "", first: "", last: "", jobTitle: "", department: "", active: true, remove: false };

        const modal = await DayPilot.Modal.form(form, data, { okText: "Save", width: 420 });
        if (modal.canceled) return;
        const r = modal.result;

        try {
            if (person && r.remove) {
                const c = await DayPilot.Modal.confirm(`Delete ${esc(person.name)} (${esc(person.id)}) from the staff list?`, { okText: "Delete", cancelText: "Keep" });
                if (c.canceled) return;
                await api("DELETE", `/api/persons/${encodeURIComponent(person.id)}`);
                toast("Staff member deleted.", "ok");
            } else if (person) {
                await api("PUT", `/api/persons/${encodeURIComponent(person.id)}`, { id: person.id, first: r.first, last: r.last, jobTitle: r.jobTitle, department: r.department, active: !!r.active });
                toast("Staff details saved.", "ok");
            } else {
                const created = await api("POST", "/api/persons", { id: r.id, first: r.first, last: r.last, jobTitle: r.jobTitle, department: r.department, active: !!r.active });
                toast(`Added ${created.name}.`, "ok");
            }
            await loadPersons();
            render();
        } catch (err) {
            toast(err.message, "error");
        }
    }

    // ---------- data issues ----------

    function renderIssues() {
        const btn = $("#issuesBtn");
        if (!state.invalid.length) { btn.classList.add("hidden"); return; }
        btn.classList.remove("hidden");
        btn.textContent = `⚠ ${state.invalid.length} record${state.invalid.length === 1 ? "" : "s"} to fix`;
    }

    function openIssues() {
        const body = $("#issuesBody");
        body.innerHTML = state.invalid.map((x) => {
            const p = state.personById.get(x.personId);
            const s = dayNum(x.start), e = dayNum(x.end);
            return `<tr><td><b>${esc(p ? p.name : x.personId)}</b><br><small>${esc(x.personId)} · record #${x.id}</small></td>` +
                `<td>${s === null ? "<em>missing</em>" : nice(s)}</td><td>${e === null ? "<em>missing</em>" : nice(e)}</td>` +
                `<td class="act"><button class="btn small primary" data-fix="${x.id}">Fix</button> <button class="btn small ghost" data-del="${x.id}">Delete</button></td></tr>`;
        }).join("") || `<tr><td colspan="4">Nothing to fix.</td></tr>`;
        $("#issuesDialog").showModal();
    }

    $("#issuesBody").addEventListener("click", async (ev) => {
        const fix = ev.target.closest("[data-fix]"), del = ev.target.closest("[data-del]");
        if (!fix && !del) return;
        ev.preventDefault();
        const id = parseInt((fix || del).dataset.fix || (fix || del).dataset.del, 10);
        const x = state.invalid.find((i) => i.id === id);
        if (!x) return;
        $("#issuesDialog").close();
        let s = dayNum(x.start), e = dayNum(x.end);
        if (fix) {
            if (s === null && e !== null) s = e - 1;
            if (e === null || e <= s) e = s + 1;
            await leaveForm({ id: x.id, personId: x.personId, start: s, end: e });
            await loadYear(false);
        } else {
            await confirmDelete({ id: x.id, personId: x.personId, start: s, end: e });
        }
    });

    // ---------- export ----------

    function exportCsv() {
        const ys = yearStart(), ye = yearEnd();
        const rows = [["Staff ID", "Name", "Job title", `Working days used ${state.year}`, "Entitlement", "Remaining", "Leave periods (first day – last day)"]];
        for (const p of visiblePersons()) {
            const mine = state.events.filter((e) => e.personId === p.id).sort((a, b) => dayNum(a.start) - dayNum(b.start));
            const used = state.totals.get(p.id) || 0;
            const periods = mine.map((e) => {
                const s = Math.max(dayNum(e.start), ys), en = Math.min(dayNum(e.end), ye);
                return `${iso(s)} – ${iso(en - 1)} (${workingDays(s, en)})`;
            }).join("; ");
            rows.push([p.id, p.name, p.jobTitle || "", used, state.config.entitlementDays, state.config.entitlementDays - used, periods]);
        }
        const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\r\n");
        const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `annual-leave-${state.year}.csv`;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    }

    // ---------- toolbar wiring ----------

    $("#prevYear").addEventListener("click", () => { state.year--; loadYear(true); });
    $("#nextYear").addEventListener("click", () => { state.year++; loadYear(true); });
    $("#thisYear").addEventListener("click", () => { state.year = new Date().getFullYear(); loadYear(true); });
    let searchTimer = 0;
    $("#search").addEventListener("input", (ev) => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => { state.search = ev.target.value; render(); }, 150);
    });
    $("#onlyWithLeave").addEventListener("change", (ev) => { state.onlyWithLeave = ev.target.checked; render(); });
    $("#showInactive").addEventListener("change", (ev) => { state.showInactive = ev.target.checked; render(); });
    $("#addLeaveBtn").addEventListener("click", () => {
        const t = todayNum();
        const start = t >= yearStart() && t < yearEnd() ? t : yearStart();
        leaveForm({ personId: "", start, end: start + 1 });
    });
    $("#addStaffBtn").addEventListener("click", () => staffForm(null));
    $("#exportBtn").addEventListener("click", exportCsv);
    $("#issuesBtn").addEventListener("click", openIssues);

    let resizeTimer = 0;
    window.addEventListener("resize", () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => dp.update({ height: computeHeight() }), 120);
    });

    // ---------- start ----------

    async function refreshAll() {
        if (typeof window.AL_REFRESH === "function") await window.AL_REFRESH();
        await Promise.all([loadPersons(), loadInvalid()]);
        await loadYear(false);
    }
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && ONLINE && !document.querySelector(".modal_default_main")) refreshAll().catch(() => {});
    });

    (async function start() {
        try {
            if (window.AL_READY) await window.AL_READY;
            const [cfg] = await Promise.all([api("GET", "/api/config"), loadPersons(), loadInvalid()]);
            state.config = cfg;
            $("#orgName").textContent = cfg.organisation;
            $("#orgDv").textContent = cfg.organisationDv || "";
            dp.update({ height: computeHeight() });
            await loadYear(true);
        } catch (err) {
            toast("Could not load data: " + err.message, "error");
        }
    })();
})();
