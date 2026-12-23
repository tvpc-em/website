/* ==========================================================================
   Living Way — Sunday Planner (sunday.html), for Leaders and Pastors / Admins
   Fills in a Sunday's sermon, service details, bulletin board and files, which
   approved members see in the iPhone app (SupabaseService+Sunday.swift and
   SupabaseService+Bulletin.swift there edit the same rows). Uses `sunday_plans`,
   `sunday_files` and the private "member-files" bucket (supabase/008), and
   `bulletin_items` (supabase/010). The database decides who may read
   and change them; hiding the form here is only a convenience.
   ========================================================================== */

(() => {
  "use strict";

  const config = window.LIVING_WAY_AUTH_CONFIG || {};
  const byId = (id) => document.getElementById(id);
  const status = byId("sunday-status");
  const planner = byId("sunday-planner");
  if (!status || !planner) return;

  const form = byId("sunday-form");
  const dateSelect = byId("sunday-date");
  const boardForm = byId("board-form");

  const files = window.LivingWayFiles; // member-files.js
  const WEEKS_BACK = 4;
  const WEEKS_AHEAD = 12;
  const FIELDS = [
    "sermon_title", "preacher", "verses", "sermon_description", "service_time", "service_place", "service_note",
  ];

  let sb = null;
  let shownDate = ""; // the Sunday on the page
  let savedValues = ""; // what the form held when it was loaded or saved
  let busy = false;
  let items = []; // the bulletin board for that Sunday, in order
  let editing = null; // the item in the bulletin form, or null when adding

  // Two lists of files, each with its own upload, link form and message on the page.
  const FILE_KINDS = [
    { kind: "sermon", prefix: "sermon-files" },
    { kind: "announcements", prefix: "announcement-files" },
  ];

  /* ---------- Small helpers ---------- */

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const showStatus = (message, withSignIn) => {
    status.textContent = message;
    if (withSignIn) {
      const link = el("a", "text-link", "Sign in");
      link.href = "members.html";
      status.append(" ", link);
    }
    status.hidden = false;
    planner.hidden = true;
  };

  const say = (id, message, isError) => {
    const node = byId(id);
    node.textContent = message;
    node.classList.toggle("is-error", Boolean(isError));
  };

  const explain = (error) => {
    if (error.code === "PGRST205" || error.code === "42P01") {
      return "supabase/008_sunday_plans.sql needs to be run in Supabase first.";
    }
    if (["PGRST202", "PGRST204", "42703"].includes(error.code)) {
      return "supabase/010_bulletin_board.sql needs to be run in Supabase first.";
    }
    if (error.code === "42501" || /row-level security/i.test(error.message || "")) {
      return "Only leaders and pastors can change this.";
    }
    return error.message || "Something went wrong. Please try again.";
  };

  // Days are plain "YYYY-MM-DD" text, counted at noon UTC so no time zone can shift them.
  const addDays = (day, count) => {
    const date = new Date(`${day}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + count);
    return date.toISOString().slice(0, 10);
  };
  const longDay = (day) =>
    new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
      timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric",
    });
  // This Sunday in church time; today when today is Sunday.
  const thisSunday = () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
    return addDays(today, (7 - weekday) % 7);
  };

  /* ---------- The plan ---------- */

  const cleanValue = (name) => {
    const text = form.elements[name].value.trim();
    if (name !== "verses") return text;
    return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join("\n");
  };
  const readForm = () => Object.fromEntries(FIELDS.map((name) => [name, cleanValue(name)]));
  const hasChanges = () =>
    Boolean(shownDate) && (JSON.stringify(readForm()) !== savedValues || JSON.stringify(readItem()) !== savedItem);

  const fillForm = (plan) => {
    FIELDS.forEach((name) => {
      form.elements[name].value = (plan && plan[name]) || "";
    });
    savedValues = JSON.stringify(readForm());
  };

  const loadSunday = async (day) => {
    const [plan, list, board] = await Promise.all([
      sb.from("sunday_plans").select("*").eq("service_date", day).maybeSingle(),
      loadFiles(day),
      loadBoard(day),
    ]);
    if (plan.error) throw plan.error;
    if (dateSelect.value !== day) return; // another Sunday was chosen meanwhile
    shownDate = day;
    fillForm(plan.data);
    showFiles(list);
    items = board;
    showBoard();
    editItem(null);
    ["sunday-form-message", "board-message", ...FILE_KINDS.map(({ prefix }) => `${prefix}-message`)].forEach((id) => say(id, ""));
  };

  const savePlan = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    say("sunday-form-message", "Saving…");
    const values = readForm();
    const { data, error } = await sb
      .from("sunday_plans")
      .upsert({ service_date: shownDate, ...values }, { onConflict: "service_date" })
      .select("service_date");
    setBusy(false);
    if (error || !data.length) {
      say("sunday-form-message", explain(error || { code: "42501" }), true);
      return;
    }
    savedValues = JSON.stringify(values);
    say("sunday-form-message", `Saved for ${longDay(shownDate)}.`);
  };

  /* ---------- Files ---------- */

  // Nothing may be saved to one Sunday while the page is moving to another. Controls that were
  // already off, such as "move up" on the first item, stay off afterwards.
  const setBusy = (value) => {
    busy = value;
    if (value) {
      planner.querySelectorAll("button:enabled, input:enabled, select:enabled, textarea:enabled").forEach((node) => {
        node.disabled = true;
        node.dataset.paused = "1";
      });
    } else {
      planner.querySelectorAll("[data-paused]").forEach((node) => {
        node.disabled = false;
        delete node.dataset.paused;
      });
    }
  };

  const loadFiles = async (day) => {
    const { data, error } = await sb.from("sunday_files").select("*").eq("service_date", day).order("created_at");
    if (error) throw error;
    return data;
  };

  const showFiles = (rows) => {
    FILE_KINDS.forEach(({ kind, prefix }) => {
      const mine = rows.filter((file) => (file.kind || "sermon") === kind);
      files.renderList(byId(`${prefix}-list`), mine, {
        open: (file) => download(file, prefix),
        remove: (file) => deleteFile(file, prefix),
      });
    });
  };

  const refreshFiles = async () => showFiles(await loadFiles(shownDate));

  const download = async (file, prefix) => {
    try {
      await files.download(sb, file);
    } catch (error) {
      say(`${prefix}-message`, explain(error), true);
    }
  };

  const uploadOne = async (file, kind) => {
    const stored = await files.store(sb, file, `sunday/${shownDate}`);
    const { error } = await sb.from("sunday_files").insert({ service_date: shownDate, kind, ...stored });
    if (error) {
      await files.discard(sb, stored.storage_path); // do not leave a file nobody can see
      throw error;
    }
  };

  const uploadFiles = async ({ kind, prefix }) => {
    const input = byId(`${prefix}-upload`);
    const chosen = Array.from(input.files);
    if (!chosen.length || busy) return;
    setBusy(true);
    const problems = [];
    for (const [i, file] of chosen.entries()) {
      say(`${prefix}-message`, `Uploading ${file.name} (${i + 1} of ${chosen.length})…`);
      try {
        await uploadOne(file, kind);
      } catch (error) {
        problems.push(`${file.name}: ${explain(error)}`);
      }
    }
    input.value = "";
    try {
      await refreshFiles();
    } catch (error) {
      problems.push(explain(error));
    }
    setBusy(false);
    if (problems.length) say(`${prefix}-message`, problems.join(" "), true);
    else say(`${prefix}-message`, chosen.length === 1 ? "File added." : `${chosen.length} files added.`);
  };

  // Runs one change at a time and shows how it went. `action` returns the message to show.
  const run = async (messageId, action) => {
    if (busy) return;
    setBusy(true);
    try {
      say(messageId, await action());
    } catch (error) {
      say(messageId, explain(error), true);
    }
    setBusy(false);
  };
  const changed = ({ data, error }) => {
    if (error) throw error;
    // When the database hides a row from someone, a change simply affects nothing.
    if (!data || (Array.isArray(data) && !data.length)) throw { code: "42501" };
  };

  const addLink = (event, { kind, prefix }) => {
    event.preventDefault();
    run(`${prefix}-message`, async () => {
      const url = files.secureLink(byId(`${prefix}-link-url`).value);
      if (!url) throw new Error("Please paste a full link that starts with https://");
      const title = byId(`${prefix}-link-title`).value.trim() || url.hostname;
      const { error } = await sb.from("sunday_files").insert({ service_date: shownDate, kind, title, link: url.href });
      if (error) throw error;
      byId(`${prefix}-link-form`).reset();
      await refreshFiles();
      return "Link added.";
    });
  };

  const deleteFile = (file, prefix) => {
    if (busy || !window.confirm(`Delete "${file.title}"? It will be removed for everyone.`)) return;
    run(`${prefix}-message`, async () => {
      changed(await sb.from("sunday_files").delete().eq("id", file.id).select("id"));
      await files.discard(sb, file.storage_path);
      await refreshFiles();
      return "Deleted.";
    });
  };

  /* ---------- Bulletin board ---------- */

  let savedItem = ""; // what the bulletin form held when it was opened

  const loadBoard = async (day) => {
    const { data, error } = await sb
      .from("bulletin_items")
      .select("*")
      .lte("first_sunday", day)
      .gte("last_sunday", day)
      .order("sort_order")
      .order("created_at");
    if (error && error.code === "PGRST205") return []; // the rest of the page works without migration 010
    if (error) throw error;
    return data;
  };
  const refreshBoard = async () => {
    items = await loadBoard(shownDate);
    showBoard();
  };

  const readItem = () =>
    Object.fromEntries(["title", "details", "link", "last_sunday"].map((name) => [name, boardForm.elements[name].value.trim()]));

  // Puts an item in the form, or empties it to add a new one.
  const editItem = (item) => {
    editing = item;
    const first = item ? item.first_sunday : shownDate;
    const last = item ? item.last_sunday : shownDate;
    const select = boardForm.elements.last_sunday;
    const days = [];
    for (let day = first; day <= addDays(shownDate, 12 * 7); day = addDays(day, 7)) days.push(day);
    if (!days.includes(last)) days.push(last);
    select.replaceChildren(
      ...days.map((day, i) => {
        const option = el("option", "", i ? longDay(day).replace("Sunday, ", "") : "One Sunday only");
        option.value = day;
        return option;
      })
    );
    ["title", "details", "link"].forEach((name) => {
      boardForm.elements[name].value = item ? item[name] : "";
    });
    select.value = last;
    savedItem = JSON.stringify(readItem());
    byId("board-form-heading").textContent = item ? "Edit announcement" : "Add an announcement";
    byId("board-save").textContent = item ? "Save" : "Add";
    byId("board-cancel").hidden = !item;
  };

  const saveItem = (event) => {
    event.preventDefault();
    run("board-message", async () => {
      const values = readItem();
      if (!values.title) throw new Error("Please type the announcement.");
      if (values.link) {
        const url = files.secureLink(values.link);
        if (!url) throw new Error("Please paste a full link that starts with https://, or leave it empty.");
        values.link = url.href;
      }
      if (editing) {
        changed(await sb.from("bulletin_items").update(values).eq("id", editing.id).select("id"));
      } else {
        const last = Math.max(0, ...items.map((item) => item.sort_order));
        const { error } = await sb.from("bulletin_items").insert({ ...values, first_sunday: shownDate, sort_order: last + 1 });
        if (error) throw error;
      }
      const message = editing ? "Saved." : "Added.";
      editItem(null);
      await refreshBoard();
      return message;
    });
  };

  const moveItem = (from, to) =>
    run("board-message", async () => {
      const ids = items.map((item) => item.id);
      ids.splice(to, 0, ...ids.splice(from, 1));
      changed(await sb.rpc("reorder_bulletin_items", { ordered_ids: ids }));
      await refreshBoard();
      return "";
    });

  const deleteItem = (item) => {
    const everywhere = item.first_sunday === item.last_sunday ? "" : " It will be removed from every Sunday it is shown on.";
    if (busy || !window.confirm(`Delete "${item.title}"?${everywhere}`)) return;
    run("board-message", async () => {
      changed(await sb.from("bulletin_items").delete().eq("id", item.id).select("id"));
      if (editing && editing.id === item.id) editItem(null);
      await refreshBoard();
      return "Deleted.";
    });
  };

  const showBoard = () => {
    const list = byId("board-items");
    if (!items.length) {
      list.replaceChildren(el("li", "stats-empty", "Nothing on the board yet."));
      return;
    }
    list.replaceChildren(
      ...items.map((item, index) => {
        const row = el("li");
        const text = el("div", "board-item-text");
        text.append(el("strong", "", item.title));
        if (item.details) text.append(el("p", "praise-notes", item.details));
        const url = item.link && files.secureLink(item.link);
        if (url) {
          const link = el("a", "text-link", "Open link");
          link.href = url.href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          text.append(link);
        }
        if (item.first_sunday !== item.last_sunday) {
          text.append(el("span", "member-file-detail", `Shown until ${longDay(item.last_sunday).replace("Sunday, ", "")}`));
        }
        const control = (label, symbol, onClick, off) => {
          const node = el("button", "", symbol);
          node.type = "button";
          node.setAttribute("aria-label", `${label} ${item.title}`);
          node.title = label;
          node.disabled = Boolean(off);
          node.addEventListener("click", onClick);
          return node;
        };
        const buttons = el("div", "praise-row-buttons");
        buttons.append(
          control("Move up", "↑", () => moveItem(index, index - 1), index === 0),
          control("Move down", "↓", () => moveItem(index, index + 1), index === items.length - 1),
          control("Edit", "✎", () => {
            if (JSON.stringify(readItem()) !== savedItem && !window.confirm("Leave what you typed below behind?")) return;
            editItem(item);
            boardForm.elements.title.focus();
          }),
          control("Delete", "✕", () => deleteItem(item))
        );
        row.append(text, buttons);
        return row;
      })
    );
  };

  /* ---------- Fill In with My AI (ai-fill.js) ---------- */

  const ai = window.LivingWayAI;

  const fillSermon = () =>
    ai.open({
      subtitle: `The sermon on ${longDay(shownDate)}, from a photo, a document, or something you say.`,
      request: ai.sermonRequest(longDay(shownDate)),
      checkNote: "Check this against the original. It goes into the form, where you can change it before you save.",
      applyLabel: () => "Put in the Form",
      read: (text) => {
        const [entry] = ai.readEntries(text, "sermon");
        if (!entry) return [];
        const names = {
          title: "sermon_title", preacher: "preacher", verses: "verses", description: "sermon_description",
          service_time: "service_time", service_place: "service_place", service_note: "service_note",
        };
        const values = {};
        Object.entries(names).forEach(([from, to]) => {
          const value = ai.plain(entry[from], form.elements[to].maxLength);
          if (value) values[to] = value;
        });
        if (!Object.keys(values).length) return [];
        const labels = {
          sermon_title: "Title", preacher: "Preacher", verses: "Verses", sermon_description: "Description",
          service_time: "Time", service_place: "Place", service_note: "Notes",
        };
        const now = readForm();
        const replaced = Object.keys(values).filter((name) => now[name] && now[name] !== values[name]).map((name) => labels[name]);
        return [{
          title: values.sermon_title || "Sermon details",
          lines: Object.entries(values).map(([name, value]) => `${labels[name]}: ${value}`),
          warning: replaced.length ? `Replaces what is in the form now: ${replaced.join(", ")}` : "",
          chosen: true,
          values,
        }];
      },
      apply: async ([values]) => {
        Object.entries(values).forEach(([name, value]) => {
          form.elements[name].value = value;
        });
        say("sunday-form-message", "Filled in. Check it, then press Save.");
      },
    });

  // The last Sunday on or before a date, but never before the one on the page.
  const lastSundayFor = (value) => {
    const day = ai.day(value);
    if (!day) return shownDate;
    const sunday = addDays(day, -new Date(`${day}T12:00:00Z`).getUTCDay());
    const furthest = addDays(shownDate, 52 * 7);
    if (sunday < shownDate) return shownDate;
    return sunday > furthest ? furthest : sunday;
  };

  const fillBoard = () =>
    ai.open({
      subtitle: `Announcements for ${longDay(shownDate)}, from a photo, a document, or something you say.`,
      request: ai.announcementRequest(longDay(shownDate)),
      checkNote: "Check these against the original, and untick any you don't want. You can edit and reorder them after they are added.",
      applyLabel: (count) => `Add ${count} Announcement${count === 1 ? "" : "s"}`,
      read: (text) => {
        const known = new Set(items.map((item) => item.title.toLowerCase()));
        return ai.readEntries(text, "announcements").flatMap((entry) => {
          const title = ai.plain(entry.title, 200).replace(/\s+/g, " ");
          if (!title) return [];
          const link = files.secureLink(ai.plain(entry.link, 2000));
          const values = {
            title, details: ai.plain(entry.details, 3000), link: link ? link.href : "", last_sunday: lastSundayFor(entry.show_until),
          };
          const repeated = known.has(title.toLowerCase());
          known.add(title.toLowerCase());
          return [{
            title,
            lines: [
              values.details,
              values.link,
              values.last_sunday > shownDate ? `Shown until ${longDay(values.last_sunday)}` : "",
            ].filter(Boolean),
            warning: repeated ? "Already on the board" : "",
            chosen: !repeated,
            values,
          }];
        });
      },
      apply: async (rows) => {
        const last = Math.max(0, ...items.map((item) => item.sort_order));
        // One request, so either all are added or none.
        const { error } = await sb
          .from("bulletin_items")
          .insert(rows.map((row, i) => ({ ...row, first_sunday: shownDate, sort_order: last + 1 + i })));
        if (error) throw new Error(`Nothing was added: ${explain(error)}`);
        say("board-message", rows.length === 1 ? "Added." : `${rows.length} announcements added.`);
        await refreshBoard().catch((e) => say("board-message", `Added, but the list could not be reloaded: ${explain(e)}`, true));
      },
    });

  /* ---------- Start ---------- */

  const changeSunday = async () => {
    if (hasChanges() && !window.confirm("You have changes that are not saved. Leave them behind?")) {
      dateSelect.value = shownDate;
      return;
    }
    const day = dateSelect.value;
    setBusy(true);
    try {
      await loadSunday(day);
    } catch (error) {
      dateSelect.value = shownDate;
      say("sunday-form-message", explain(error), true);
    }
    setBusy(false);
  };

  const init = async () => {
    if (!window.supabase || !config.supabaseUrl) {
      showStatus("The Sunday Planner is not available right now.");
      return;
    }
    sb = window.supabase.createClient(config.supabaseUrl.trim(), config.supabaseAnonKey.trim());
    const { data } = await sb.auth.getSession();
    if (!data || !data.session) {
      showStatus("Please sign in as a leader or pastor to use the Sunday Planner.", true);
      return;
    }
    const profile = await sb.from("profiles").select("role, status").eq("id", data.session.user.id).maybeSingle();
    if (profile.error) throw profile.error;
    const { role, status: approval } = profile.data || {};
    if (approval !== "approved" || !["leader", "admin"].includes(role)) {
      showStatus("The Sunday Planner is for leaders and pastors. Members can see this Sunday's details in the iPhone app.");
      return;
    }

    const first = thisSunday();
    for (let week = -WEEKS_BACK; week <= WEEKS_AHEAD; week += 1) {
      const day = addDays(first, week * 7);
      const option = el("option", "", week === 0 ? `This Sunday, ${longDay(day).replace("Sunday, ", "")}` : longDay(day));
      option.value = day;
      dateSelect.appendChild(option);
    }
    dateSelect.value = first;

    await loadSunday(first);
    status.hidden = true;
    planner.hidden = false;

    form.addEventListener("submit", savePlan);
    boardForm.addEventListener("submit", saveItem);
    byId("board-cancel").addEventListener("click", () => editItem(null));
    byId("board-ai").addEventListener("click", fillBoard);
    byId("sermon-ai").addEventListener("click", fillSermon);
    FILE_KINDS.forEach((section) => {
      const upload = byId(`${section.prefix}-upload`);
      upload.accept = files.accept;
      upload.addEventListener("change", () => uploadFiles(section));
      byId(`${section.prefix}-link-form`).addEventListener("submit", (event) => addLink(event, section));
    });
    dateSelect.addEventListener("change", changeSunday);
    window.addEventListener("beforeunload", (event) => {
      if (busy || hasChanges()) event.preventDefault();
    });
  };

  init().catch((error) => showStatus(`The Sunday Planner could not be loaded. ${explain(error)}`));
})();
