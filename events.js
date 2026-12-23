/* ==========================================================================
   Living Way — Events (events.html) and one event's details (event.html?id=…)
   - Everyone sees public events: a calendar, a list of upcoming events, and a
     page for each event.
   - Approved members who are signed in also see events marked "members only"
     (is_public = false). The database never sends those to anyone else.
   - Approved Leaders and Pastors / Admins (signed in through members.html) can
     add, edit and delete events, and import many at once (events-import.js).
   Reads and writes `public.church_events`, which the iPhone app's Events tab
   also uses. Access is enforced by Row-Level Security in Supabase; hiding the
   buttons here is only a convenience. Contact details and all-day events need
   supabase/006_event_details.sql.
   All dates and times are church time (Pacific), wherever the visitor is.
   ========================================================================== */

(() => {
  "use strict";

  const config = window.LIVING_WAY_AUTH_CONFIG || {};
  const supabaseUrl = (config.supabaseUrl || "").trim().replace(/\/+$/, "");
  const supabaseAnonKey = (config.supabaseAnonKey || "").trim();
  const byId = (id) => document.getElementById(id);

  const calendarEl = byId("event-calendar");
  const detailEl = byId("event-detail");
  if (!calendarEl && !detailEl) return;

  const SUPABASE_JS = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
  const ZONE = "America/Los_Angeles";
  const VIEW_KEY = "lw-events-view-v1";
  const DEFAULT_LOCATION = "TVPC EM Chapel";
  const DEFAULT_ADDRESS = "5925 W. Las Positas Blvd., Suite 200, Pleasanton, CA 94588";

  // Keys must match the CHECK constraint on church_events.category and the
  // app's list in EventsView.swift. Colours are set in styles.css (.ev-<key>).
  const TYPES = {
    worship: "Worship",
    fellowship: "Fellowship",
    potluck: "Potluck",
    retreat: "Retreat",
    outreach: "Outreach",
    youth: "Youth",
    cya: "CYA",
    other: "Other",
  };

  const MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  const state = { sb: null, userId: null, isMember: false, canManage: false, events: [], selectedDay: null, lastFocus: null };

  /* ---------- Dates (days are plain "YYYY-MM-DD" strings, church time) ---------- */

  const zoneFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: ZONE, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
  const toChurchTime = (date) => {
    const part = Object.fromEntries(zoneFormat.formatToParts(date).map((p) => [p.type, p.value]));
    return { day: `${part.year}-${part.month}-${part.day}`, time: `${part.hour}:${part.minute}` };
  };
  const asUtc = (day, time) => Date.parse(`${day}T${time}:00Z`);
  // The moment when church clocks show this day and time, allowing for daylight saving.
  const fromChurchTime = (day, time) => {
    const wanted = asUtc(day, time);
    let guess = wanted;
    for (let i = 0; i < 2; i += 1) {
      const shown = toChurchTime(new Date(guess));
      guess += wanted - asUtc(shown.day, shown.time);
    }
    return new Date(guess).toISOString();
  };
  const today = () => toChurchTime(new Date()).day;
  const addDays = (day, count) => new Date(asUtc(day, "00:00") + count * 86400000).toISOString().slice(0, 10);
  const pad = (n) => String(n).padStart(2, "0");
  const dayOf = (year, month, date) => `${year}-${pad(month + 1)}-${pad(date)}`;
  const weekdayOf = (day) => new Date(asUtc(day, "00:00")).getUTCDay();
  const longDay = (day, withYear = true) => {
    const [y, m, d] = day.split("-").map(Number);
    return `${WEEKDAYS[weekdayOf(day)]}, ${MONTHS[m - 1]} ${d}${withYear ? `, ${y}` : ""}`;
  };
  const clock = (time) => {
    const [h, m] = time.split(":").map(Number);
    return `${h % 12 || 12}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
  };

  const prepare = (row) => {
    const start = toChurchTime(new Date(row.starts_at));
    const end = row.ends_at ? toChurchTime(new Date(row.ends_at)) : null;
    let lastDay = start.day;
    if (row.ends_at && row.ends_at !== row.starts_at) {
      // One minute earlier, so an event ending at midnight does not spill into the next day.
      lastDay = toChurchTime(new Date(Date.parse(row.ends_at) - 60000)).day;
      if (lastDay < start.day) lastDay = start.day;
    }
    return {
      ...row,
      type: TYPES[row.category] ? row.category : "other",
      startDay: start.day,
      startTime: start.time,
      endDay: end ? end.day : null,
      // 11:59 PM is how toRow() saves "runs through this day, no end time given".
      endTime: end && end.time !== "23:59" ? end.time : null,
      lastDay,
    };
  };

  const dateText = (event) => {
    if (event.lastDay === event.startDay) return longDay(event.startDay);
    const sameYear = event.lastDay.slice(0, 4) === event.startDay.slice(0, 4);
    return `${longDay(event.startDay, !sameYear)} – ${longDay(event.lastDay)}`;
  };
  const timeText = (event) => {
    if (event.all_day) return "All day";
    if (!event.endTime) return clock(event.startTime);
    if (event.lastDay === event.startDay) return `${clock(event.startTime)} – ${clock(event.endTime)}`;
    return `Starts ${clock(event.startTime)}, ends ${clock(event.endTime)} on ${longDay(event.lastDay, false)}`;
  };

  /* ---------- Small helpers ---------- */

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (className, label, onClick) => {
    const node = el("button", className, label);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  };
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
  const isValidEmail = (email) => /^[^\s@?&]+@[^\s@?&]+\.[^\s@?&]+$/.test(email);
  const membersTag = () => el("span", "ev-members", "Members only");
  const typeChip = (type) => el("span", `ev-chip ev-${type}`, TYPES[type]);
  const eventUrl = (event) => `event.html?id=${encodeURIComponent(event.id)}`;

  let noticeTimer = null;
  const showNotice = (message, isError) => {
    const notice = byId("events-notice");
    notice.textContent = message;
    notice.classList.toggle("sermons-notice--error", Boolean(isError));
    notice.hidden = false;
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => {
      notice.hidden = true;
    }, isError ? 9000 : 5000);
  };

  // `select=*` keeps the page working before 006_event_details.sql has been run.
  const fetchEvents = async (query) => {
    const pageSize = 1000;
    const rows = [];
    let token = supabaseAnonKey;
    if (state.isMember) {
      // Asking as the signed-in member is what makes the database include members-only events.
      const { data } = await state.sb.auth.getSession();
      if (data && data.session) token = data.session.access_token;
    }
    for (;;) {
      const response = await fetch(
        `${supabaseUrl}/rest/v1/church_events?select=*&${query}&limit=${pageSize}&offset=${rows.length}`,
        { headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${token}` }, cache: "no-store" }
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const page = await response.json();
      rows.push(...page);
      if (page.length < pageSize) return rows.map(prepare);
    }
  };

  /* ==========================================================================
     Events page
     ========================================================================== */

  const view = { columns: 1, year: false, month: today().slice(0, 7) };
  const filterInput = byId("events-filter");

  const loadView = () => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(VIEW_KEY) || "{}");
      if ([1, 2, 3].includes(saved.columns)) view.columns = saved.columns;
      view.year = saved.year === true;
    } catch {
      /* Not available: start with one month. */
    }
  };
  const saveView = () => {
    try {
      window.localStorage.setItem(VIEW_KEY, JSON.stringify({ columns: view.columns, year: view.year }));
    } catch {
      /* Not available: the choice lasts for this visit only. */
    }
  };

  const filtered = () => {
    const words = filterInput.value.toLowerCase().split(/\s+/).filter(Boolean);
    return state.events.filter((event) => {
      const title = event.title.toLowerCase();
      return words.every((word) => title.includes(word));
    });
  };

  const groupByDay = (events) => {
    const days = new Map();
    events.forEach((event) => {
      let day = event.startDay;
      for (let i = 0; i < 62 && day <= event.lastDay; i += 1) {
        if (!days.has(day)) days.set(day, []);
        days.get(day).push(event);
        day = addDays(day, 1);
      }
    });
    return days;
  };

  const renderDay = (day, date, events) => {
    const cell = button("cal-day", undefined, () => selectDay(day));
    cell.dataset.day = day;
    cell.appendChild(el("span", "cal-date", String(date)));
    const types = [...new Set(events.map((event) => event.type))];
    if (events.length) {
      cell.classList.add("has-events");
      if (types.length === 1) cell.classList.add(`ev-${types[0]}`);
      cell.appendChild(el("span", "cal-count", String(events.length)));

      const dots = el("span", "cal-dots");
      types.forEach((type) => dots.appendChild(el("span", `cal-dot ev-${type}`)));
      cell.appendChild(dots);

      // Used instead of the dots when one month fills the page.
      const titles = el("span", "cal-titles");
      events.slice(0, 2).forEach((event) => titles.appendChild(el("span", `cal-title ev-${event.type}`, event.title)));
      if (events.length > 2) titles.appendChild(el("span", "cal-more", `+${events.length - 2} more`));
      cell.appendChild(titles);
    }
    if (day === today()) cell.classList.add("is-today");
    if (day === state.selectedDay) cell.classList.add("is-selected");
    cell.setAttribute("aria-pressed", String(day === state.selectedDay));
    const kinds = types.map((type) => TYPES[type]).join(", ");
    cell.setAttribute(
      "aria-label",
      `${longDay(day)}, ${events.length ? `${plural(events.length, "event")}: ${kinds}` : "no events"}`
    );
    return cell;
  };

  const renderMonth = (year, month, days) => {
    const box = el("section", "cal-month");
    box.setAttribute("aria-label", `${MONTHS[month]} ${year}`);
    box.appendChild(el("h3", "cal-month-title", `${MONTHS[month]} ${year}`));

    // An event lasting several days counts once. It is "remaining" while any of its
    // days in this month is today or later, like the Upcoming Events list.
    const inMonth = new Set();
    const remaining = new Set();
    days.forEach((events, day) => {
      if (day.slice(0, 7) !== dayOf(year, month, 1).slice(0, 7)) return;
      events.forEach((event) => {
        inMonth.add(event.id);
        if (day >= today()) remaining.add(event.id);
      });
    });
    const counts = el("p", "cal-month-counts");
    if (inMonth.size) {
      counts.append(
        el("span", "cal-month-total", plural(inMonth.size, "event")),
        el("span", "cal-month-left", `${remaining.size} remaining`)
      );
    } else counts.textContent = "No events";
    box.appendChild(counts);

    const grid = el("div", "cal-grid");
    WEEKDAYS.forEach((name) => {
      const head = el("span", "cal-weekday", name.slice(0, 3));
      head.setAttribute("aria-hidden", "true");
      grid.appendChild(head);
    });
    const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    for (let date = 1; date <= length; date += 1) {
      const day = dayOf(year, month, date);
      const cell = renderDay(day, date, days.get(day) || []);
      if (date === 1) cell.style.gridColumnStart = String(weekdayOf(day) + 1);
      grid.appendChild(cell);
    }
    box.appendChild(grid);
    return box;
  };

  const renderCalendar = (days) => {
    const [year, month] = view.month.split("-").map(Number);
    const first = view.year ? 0 : month - 1;
    const count = view.year ? 12 : view.columns;
    const months = [];
    for (let i = 0; i < count; i += 1) {
      const at = new Date(Date.UTC(year, first + i, 1));
      months.push(renderMonth(at.getUTCFullYear(), at.getUTCMonth(), days));
    }
    calendarEl.className = `cal-months cal-months--${view.columns}`;
    calendarEl.replaceChildren(...months);

    // The colour key lists only the types that appear in the months being shown.
    const from = dayOf(year, first, 1);
    const next = new Date(Date.UTC(year, first + count, 1)).toISOString().slice(0, 10);
    const shown = new Set();
    days.forEach((events, day) => {
      if (day >= from && day < next) events.forEach((event) => shown.add(event.type));
    });
    const legend = byId("cal-legend");
    legend.hidden = shown.size === 0;
    legend.replaceChildren(
      ...Object.keys(TYPES).filter((type) => shown.has(type)).map((type) => {
        const item = el("li", "cal-legend-item");
        item.append(el("span", `cal-dot ev-${type}`), document.createTextNode(TYPES[type]));
        return item;
      })
    );

    const end = new Date(Date.UTC(year, first + count - 1, 1));
    const endYear = end.getUTCFullYear();
    let range = `${MONTHS[first]} ${year}`;
    if (view.year) range = String(year);
    else if (count > 1) {
      range = `${MONTHS[first]}${endYear === year ? "" : ` ${year}`} – ${MONTHS[end.getUTCMonth()]} ${endYear}`;
    }
    byId("cal-range").textContent = range;
    byId("cal-prev").setAttribute("aria-label", view.year ? "Previous year" : "Previous month");
    byId("cal-next").setAttribute("aria-label", view.year ? "Next year" : "Next month");
    document.querySelectorAll("[data-columns]").forEach((node) => {
      node.setAttribute("aria-pressed", String(Number(node.dataset.columns) === view.columns));
    });
    byId("cal-year").setAttribute("aria-pressed", String(view.year));
  };

  const renderRow = (event) => {
    const row = el("li", "event-row-item");
    const link = el("a", `event-row ev-${event.type}`);
    link.href = eventUrl(event);
    const [, m, d] = event.startDay.split("-").map(Number);
    const badge = el("span", "event-row-date");
    badge.setAttribute("aria-hidden", "true");
    badge.append(el("span", "event-row-month", MONTHS[m - 1].slice(0, 3)), el("span", "event-row-day", String(d)));
    const info = el("span", "event-row-info");
    info.appendChild(el("span", "event-row-title", event.title));
    info.appendChild(el("span", "event-row-when", `${dateText(event)} · ${timeText(event)}`));
    if (event.location_name) info.appendChild(el("span", "event-row-where", event.location_name));
    if (event.is_public === false) info.appendChild(membersTag());
    const arrow = el("span", "event-row-arrow", "→");
    arrow.setAttribute("aria-hidden", "true");
    link.append(badge, info, typeChip(event.type), arrow);
    row.appendChild(link);
    return row;
  };

  const renderDayPanel = (days) => {
    const panel = byId("day-panel");
    panel.hidden = !state.selectedDay;
    if (!state.selectedDay) return;
    const events = days.get(state.selectedDay) || [];
    byId("day-panel-title").textContent = longDay(state.selectedDay);
    byId("day-panel-count").textContent = events.length
      ? `${plural(events.length, "event")} on this day`
      : "No events are scheduled for this day.";
    byId("day-panel-list").replaceChildren(...events.map(renderRow));
    byId("day-panel-add").hidden = !state.canManage;
  };

  const renderEventsPage = () => {
    const events = filtered();
    const days = groupByDay(events);
    renderCalendar(days);
    renderDayPanel(days);

    const now = today();
    const upcoming = events.filter((event) => event.lastDay >= now);
    byId("events-list").replaceChildren(...upcoming.map(renderRow));
    const status = byId("events-status");
    status.hidden = upcoming.length > 0;
    status.textContent = filterInput.value.trim()
      ? "No upcoming events match your filter."
      : "No upcoming events have been posted yet. Please check back soon.";
    byId("events-filter-clear").hidden = !filterInput.value;
    byId("events-tools").hidden = !state.canManage;
  };

  const selectDay = (day) => {
    state.selectedDay = state.selectedDay === day ? null : day;
    renderEventsPage();
    const cell = calendarEl.querySelector(`[data-day="${day}"]`);
    if (cell) cell.focus({ preventScroll: true });
    if (state.selectedDay) byId("day-panel").scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const shiftMonths = (amount) => {
    const [year, month] = view.month.split("-").map(Number);
    view.month = new Date(Date.UTC(year, month - 1 + amount, 1)).toISOString().slice(0, 7);
    renderEventsPage();
  };

  const loadEventsPage = async () => {
    state.events = await fetchEvents("order=starts_at.asc,id.asc");
    renderEventsPage();
  };

  const setUpEventsPage = () => {
    loadView();
    byId("cal-prev").addEventListener("click", () => shiftMonths(view.year ? -12 : -1));
    byId("cal-next").addEventListener("click", () => shiftMonths(view.year ? 12 : 1));
    byId("cal-today").addEventListener("click", () => {
      view.month = today().slice(0, 7);
      renderEventsPage();
    });
    document.querySelectorAll("[data-columns]").forEach((node) => {
      node.addEventListener("click", () => {
        view.columns = Number(node.dataset.columns);
        saveView();
        renderEventsPage();
      });
    });
    byId("cal-year").addEventListener("click", () => {
      view.year = !view.year;
      saveView();
      renderEventsPage();
    });
    filterInput.addEventListener("input", renderEventsPage);
    byId("events-filter-clear").addEventListener("click", () => {
      filterInput.value = "";
      renderEventsPage();
      filterInput.focus();
    });
    byId("day-panel-close").addEventListener("click", () => selectDay(state.selectedDay));
    byId("day-panel-add").addEventListener("click", () => openEditor(null, state.selectedDay));
    byId("event-add-btn").addEventListener("click", () => openEditor(null, null));
    byId("event-import-btn").addEventListener("click", () => openImport(false));
    byId("event-ai-btn").addEventListener("click", () => openImport(true));
  };

  /* ==========================================================================
     One event's page
     ========================================================================== */

  const detailLine = (label, ...content) => {
    const row = el("div", "event-fact");
    row.appendChild(el("dt", "event-fact-label", label));
    const value = el("dd", "event-fact-value");
    value.append(...content);
    row.appendChild(value);
    return row;
  };

  const renderDetail = (event) => {
    byId("event-page-title").textContent = event.title;
    document.title = `${event.title} — Living Way`;

    const facts = el("dl", "event-facts");
    if (event.is_public === false) facts.appendChild(detailLine("Shown to", membersTag()));
    facts.appendChild(detailLine("Date", dateText(event)));
    facts.appendChild(detailLine("Time", timeText(event)));
    facts.appendChild(detailLine("Type", typeChip(event.type)));
    const address = (event.address || "").trim();
    if (event.location_name || address) {
      const place = [];
      if (event.location_name) place.push(el("span", "event-place", event.location_name));
      if (address) place.push(el("span", "event-address", address));
      facts.appendChild(detailLine("Location", ...place));
    }
    const contact = [];
    if (event.contact_name) contact.push(el("span", "event-place", event.contact_name));
    if (event.contact_phone) {
      const digits = event.contact_phone.replace(/[^\d+]/g, "");
      const phone = el(digits ? "a" : "span", "event-contact-link", event.contact_phone);
      if (digits) phone.href = `tel:${digits}`;
      contact.push(phone);
    }
    if (isValidEmail(event.contact_email || "")) {
      const email = el("a", "event-contact-link", event.contact_email);
      email.href = `mailto:${event.contact_email}`;
      contact.push(email);
    }
    if (contact.length) facts.appendChild(detailLine("Contact", ...contact));

    const parts = [];
    if (state.canManage) {
      const tools = el("div", "event-tools");
      tools.append(
        button("btn btn-outline-primary btn-sm", "Edit Event", () => openEditor(event, null)),
        button("btn btn-danger-outline btn-sm", "Delete Event", () => deleteEvent(event))
      );
      parts.push(tools);
    }
    parts.push(facts);
    if (event.summary && event.summary.trim()) {
      const about = el("section", "event-about");
      about.append(el("h2", "event-subheading", "About this event"), el("p", "event-description", event.summary.trim()));
      parts.push(about);
    }
    if (state.isMember && window.LivingWayEventTasks) {
      const tasks = el("section", "event-tasks"); // event-tasks.js
      parts.push(tasks);
      window.LivingWayEventTasks.mount(tasks, {
        sb: state.sb, eventId: event.id, userId: state.userId, canManage: state.canManage, today: today(),
      });
    }
    if (address) {
      const map = el("section", "event-map");
      map.appendChild(el("h2", "event-subheading", "Map"));
      const frameWrap = el("div", "map-frame-wrap");
      const frame = el("iframe", "map-frame");
      frame.title = `Google Map showing ${address}`;
      frame.loading = "lazy";
      frame.referrerPolicy = "no-referrer-when-downgrade";
      frame.allowFullscreen = true;
      frame.src = `https://maps.google.com/maps?q=${encodeURIComponent(address)}&z=16&ie=UTF8&output=embed`;
      frameWrap.appendChild(frame);
      const directions = el("a", "btn btn-primary event-directions", "Get Directions");
      directions.href = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
      directions.target = "_blank";
      directions.rel = "noopener noreferrer";
      map.append(frameWrap, directions);
      parts.push(map);
    }
    detailEl.replaceChildren(...parts);
  };

  const loadDetailPage = async () => {
    const id = new URLSearchParams(window.location.search).get("id") || "";
    const found = /^[0-9a-f-]{36}$/i.test(id) ? await fetchEvents(`id=eq.${id}`) : [];
    if (found.length === 0) {
      byId("event-page-title").textContent = "Event Not Found";
      const message = el("p", "sermons-status", "This event may have been removed.");
      if (!state.isMember) {
        const signIn = el("a", "text-link", "sign in");
        signIn.href = "members.html";
        message.append(" If it is for church members, please ", signIn, " and open this page again.");
      }
      detailEl.replaceChildren(message);
      return;
    }
    state.events = found;
    renderDetail(found[0]);
  };

  /* ==========================================================================
     Leaders: add, edit, delete, import
     ========================================================================== */

  // Turns form or imported values into a database row, or explains what is wrong.
  // Times are optional: with no start time the event is "all day".
  const toRow = (input) => {
    const title = (input.title || "").trim().replace(/\s+/g, " ");
    if (!title) return { problem: "Please enter a title." };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date || "")) return { problem: "Please choose the date." };
    const endDate = input.endDate || input.date;
    if (endDate < input.date) return { problem: "The end date is before the start date." };
    if (input.endTime && !input.startTime) return { problem: "Please enter a start time, or clear the end time." };
    const email = (input.email || "").trim();
    if (email && !isValidEmail(email)) return { problem: "The contact email address is not valid." };

    const allDay = !input.startTime;
    const startsAt = fromChurchTime(input.date, input.startTime || "00:00");
    let endsAt = null;
    if (allDay) {
      if (endDate > input.date) endsAt = fromChurchTime(endDate, "23:59");
    } else if (input.endTime) {
      endsAt = fromChurchTime(endDate, input.endTime);
      if (endsAt <= startsAt) return { problem: "The end time must be after the start time." };
    } else if (endDate > input.date) {
      endsAt = fromChurchTime(endDate, "23:59");
    }
    return {
      row: {
        title,
        category: TYPES[input.type] ? input.type : "other",
        starts_at: startsAt,
        ends_at: endsAt,
        all_day: allDay,
        is_public: input.visibility !== "members",
        location_name: (input.location || "").trim(),
        address: (input.address || "").trim(),
        summary: (input.description || "").trim(),
        contact_name: (input.contact || "").trim(),
        contact_phone: (input.phone || "").trim(),
        contact_email: email,
      },
    };
  };

  const explain = (message) =>
    /all_day|contact_(name|phone|email)/.test(message)
      ? "supabase/006_event_details.sql needs to be run in Supabase first."
      : message;

  const insertRows = async (rows) => {
    const { data, error } = await state.sb
      .from("church_events")
      .insert(rows.map((row) => ({ ...row, created_by: state.userId })))
      .select("id");
    if (error) return explain(error.message);
    return data && data.length ? null : "you may not have permission.";
  };

  const EDITOR_HTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-dialog modal-dialog--wide">
      <button type="button" class="icon-close modal-close" data-close aria-label="Close">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
      <div class="modal-header">
        <h2 class="modal-title" id="ev-modal-title"></h2>
        <p class="modal-subtitle">Public events, including their contact details, are shown to everyone on the website.</p>
      </div>
      <form class="modal-form" id="ev-form" novalidate>
        <div class="form-field"><label for="ev-title">Title</label><input type="text" id="ev-title" maxlength="200" autocomplete="off" required></div>
        <div class="form-row">
          <div class="form-field"><label for="ev-type">Type of Event</label><select id="ev-type"></select></div>
          <div class="form-field"><label for="ev-date">Date</label><input type="date" id="ev-date" required></div>
        </div>
        <div class="form-row">
          <div class="form-field"><label for="ev-start">Start Time (blank = all day)</label><input type="time" id="ev-start"></div>
          <div class="form-field"><label for="ev-end">End Time (optional)</label><input type="time" id="ev-end"></div>
        </div>
        <div class="form-field"><label for="ev-end-date">Last Day (only if it runs more than one day)</label><input type="date" id="ev-end-date"></div>
        <div class="form-field"><label for="ev-visibility">Who Can See This Event</label><select id="ev-visibility"><option value="public">Everyone (public)</option><option value="members">Church members only</option></select></div>
        <div class="form-field"><label for="ev-description">Description</label><textarea id="ev-description" rows="4"></textarea></div>
        <div class="form-field"><label for="ev-location">Location</label><input type="text" id="ev-location" maxlength="200" autocomplete="off"></div>
        <div class="form-field"><label for="ev-address">Address (used for the map)</label><input type="text" id="ev-address" maxlength="300" autocomplete="off"></div>
        <div class="form-field"><label for="ev-contact">Contact (who is leading or responsible)</label><input type="text" id="ev-contact" maxlength="200" autocomplete="off"></div>
        <div class="form-row">
          <div class="form-field"><label for="ev-phone">Contact Phone (optional)</label><input type="tel" id="ev-phone" maxlength="40" autocomplete="off"></div>
          <div class="form-field"><label for="ev-email">Contact Email (optional)</label><input type="email" id="ev-email" maxlength="200" autocomplete="off"></div>
        </div>
        <p class="form-error" id="ev-error" role="alert" hidden></p>
        <button type="submit" class="btn btn-primary btn-full" id="ev-submit">Save Event</button>
      </form>
    </div>`;

  // Builds a pop-up window. `html` is fixed text from this site's scripts, never user input.
  const createModal = (html, titleId) => {
    const modal = el("div", "modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", titleId);
    modal.hidden = true;
    modal.innerHTML = html;
    const close = () => {
      modal.hidden = true;
      document.body.style.overflow = "";
      if (state.lastFocus && state.lastFocus.isConnected) state.lastFocus.focus();
    };
    modal.querySelectorAll("[data-close]").forEach((node) => node.addEventListener("click", close));
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !modal.hidden) close();
    });
    document.body.appendChild(modal);
    const open = () => {
      state.lastFocus = document.activeElement;
      modal.hidden = false;
      document.body.style.overflow = "hidden";
    };
    return { modal, open, close };
  };

  let editor = null;
  let editing = null;

  const setEditorError = (message) => {
    byId("ev-error").textContent = message || "";
    byId("ev-error").hidden = !message;
  };

  const saveEditor = async (submitEvent) => {
    submitEvent.preventDefault();
    const submit = byId("ev-submit");
    if (!state.canManage || submit.disabled) return;
    const { row, problem } = toRow({
      title: byId("ev-title").value,
      type: byId("ev-type").value,
      visibility: byId("ev-visibility").value,
      date: byId("ev-date").value,
      startTime: byId("ev-start").value,
      endTime: byId("ev-end").value,
      endDate: byId("ev-end-date").value,
      description: byId("ev-description").value,
      location: byId("ev-location").value,
      address: byId("ev-address").value,
      contact: byId("ev-contact").value,
      phone: byId("ev-phone").value,
      email: byId("ev-email").value,
    });
    if (problem) {
      setEditorError(problem);
      return;
    }
    setEditorError("");
    submit.disabled = true;
    let failed;
    try {
      if (editing) {
        const { data, error } = await state.sb.from("church_events").update(row).eq("id", editing.id).select("id");
        if (error) failed = explain(error.message);
        else if (!data || data.length === 0) failed = "you may not have permission.";
      } else {
        failed = await insertRows([row]);
      }
    } catch (error) {
      failed = error.message;
    }
    submit.disabled = false;
    if (failed) {
      setEditorError(`Could not save: ${failed}`);
      return;
    }
    editor.close();
    showNotice(editing ? "The event was updated." : `“${row.title}” was added.`);
    await reload();
  };

  const openEditor = (event, day) => {
    if (!state.canManage) return;
    if (!editor) {
      editor = createModal(EDITOR_HTML, "ev-modal-title");
      Object.entries(TYPES).forEach(([key, label]) => {
        const option = el("option", "", label);
        option.value = key;
        byId("ev-type").appendChild(option);
      });
      byId("ev-form").addEventListener("submit", saveEditor);
    }
    editing = event;
    const set = (id, value) => {
      byId(id).value = value || "";
    };
    byId("ev-modal-title").textContent = event ? "Edit Event" : "Add Event";
    setEditorError("");
    set("ev-title", event && event.title);
    set("ev-type", event ? event.type : "fellowship");
    set("ev-visibility", event && event.is_public === false ? "members" : "public");
    set("ev-date", event ? event.startDay : day || today());
    set("ev-start", event && !event.all_day ? event.startTime : "");
    set("ev-end", event && !event.all_day ? event.endTime : "");
    set("ev-end-date", event && event.endDay && event.endDay > event.startDay ? event.endDay : "");
    set("ev-description", event && event.summary);
    set("ev-location", event ? event.location_name : DEFAULT_LOCATION);
    set("ev-address", event ? event.address : DEFAULT_ADDRESS);
    set("ev-contact", event && event.contact_name);
    set("ev-phone", event && event.contact_phone);
    set("ev-email", event && event.contact_email);
    editor.open();
    byId("ev-title").focus();
  };

  const deleteEvent = async (event) => {
    if (!state.canManage) return;
    const question = `Delete “${event.title}”?\n\nThis removes it, and any RSVPs, from the website and the iPhone app. It cannot be undone.`;
    if (!window.confirm(question)) return;
    const { data, error } = await state.sb.from("church_events").delete().eq("id", event.id).select("id");
    if (error || !data || data.length === 0) {
      showNotice(`Could not delete: ${error ? error.message : "you may not have permission."}`, true);
      return;
    }
    window.location.href = "events.html";
  };

  const loadScript = (src) =>
    new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`Could not load ${src}`));
      document.head.appendChild(script);
    });

  // The import window also reads an answer from the leader's own AI (withAI opens that part).
  const openImport = async (withAI) => {
    if (!state.canManage) return;
    try {
      if (!window.LivingWayEventImport) await loadScript("events-import.js");
      window.LivingWayEventImport.open({
        TYPES, DEFAULT_LOCATION, DEFAULT_ADDRESS,
        el, plural, today, dateText, timeText, prepare, toRow, insertRows, createModal,
        existing: state.events,
        done: async (count) => {
          showNotice(`${plural(count, "event")} imported.`);
          await reload();
        },
      }, withAI);
    } catch (error) {
      showNotice(`The import tool could not be opened: ${error.message}`, true);
    }
  };

  /* ---------- Start ---------- */

  const load = () => (calendarEl ? loadEventsPage() : loadDetailPage());
  const reload = async () => {
    try {
      await load();
    } catch {
      showNotice("Saved, but the page could not be refreshed. Please reload it.", true);
    }
  };

  const hasMemberSession = () => {
    try {
      return Object.keys(window.localStorage).some((key) => /^sb-.+-auth-token$/.test(key));
    } catch {
      return false;
    }
  };

  // Finds out whether the visitor is a signed-in member, and whether they may manage events.
  const connect = async () => {
    if (!hasMemberSession()) return;
    try {
      await loadScript(SUPABASE_JS);
      state.sb = window.supabase.createClient(supabaseUrl, supabaseAnonKey);
      const { data } = await state.sb.auth.getSession();
      const user = data && data.session ? data.session.user : null;
      if (!user) return;
      const profile = await state.sb.from("profiles").select("role,status").eq("id", user.id).maybeSingle();
      const row = profile.data;
      state.userId = user.id;
      state.isMember = Boolean(row && row.status === "approved");
      state.canManage = state.isMember && (row.role === "leader" || row.role === "admin");
    } catch (error) {
      console.error("Member features unavailable:", error.message);
    }
  };

  const init = async () => {
    if (calendarEl) {
      setUpEventsPage();
      renderEventsPage();
      byId("events-status").textContent = "Loading events…";
    }
    try {
      if (!supabaseUrl || !supabaseAnonKey) throw new Error("not configured");
      if (calendarEl) {
        // Show public events right away, then add what members may see.
        await load();
        await connect();
        if (state.isMember) await load();
      } else {
        await connect();
        await load();
      }
    } catch (error) {
      console.error("Events could not be loaded:", error.message);
      if (calendarEl && state.events.length) return;
      const message = "Events could not be loaded right now. Please try again later.";
      if (calendarEl) byId("events-status").textContent = message;
      else {
        byId("event-page-title").textContent = "Event";
        detailEl.replaceChildren(el("p", "sermons-status", message));
      }
    }
  };

  init();
})();
