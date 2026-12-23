/* ==========================================================================
   Living Way — Sunday Planner (sunday.html), for Leaders and Pastors / Admins
   Fills in a Sunday's sermon, service details and files, which approved members
   see in the iPhone app (SupabaseService+Sunday.swift there edits the same
   rows). Uses `sunday_plans`, `sunday_files` and the private "member-files"
   bucket from supabase/008_sunday_plans.sql. The database decides who may read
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
  const fileList = byId("sunday-files");
  const uploadInput = byId("sunday-upload");
  const linkForm = byId("sunday-link-form");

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
  const hasChanges = () => Boolean(shownDate) && JSON.stringify(readForm()) !== savedValues;

  const fillForm = (plan) => {
    FIELDS.forEach((name) => {
      form.elements[name].value = (plan && plan[name]) || "";
    });
    savedValues = JSON.stringify(readForm());
  };

  const loadSunday = async (day) => {
    const [plan, list] = await Promise.all([
      sb.from("sunday_plans").select("*").eq("service_date", day).maybeSingle(),
      sb.from("sunday_files").select("*").eq("service_date", day).order("created_at"),
    ]);
    if (plan.error) throw plan.error;
    if (list.error) throw list.error;
    if (dateSelect.value !== day) return; // another Sunday was chosen meanwhile
    shownDate = day;
    fillForm(plan.data);
    showFiles(list.data);
    say("sunday-form-message", "");
    say("sunday-files-message", "");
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

  // Nothing may be saved to one Sunday while the page is moving to another.
  const setBusy = (value) => {
    busy = value;
    planner.querySelectorAll("button, input, select, textarea").forEach((node) => {
      node.disabled = value;
    });
  };

  const showFiles = (rows) => {
    files.renderList(fileList, rows, { open: download, remove: deleteFile });
  };

  const refreshFiles = async () => {
    const { data, error } = await sb.from("sunday_files").select("*").eq("service_date", shownDate).order("created_at");
    if (error) throw error;
    showFiles(data);
  };

  const download = async (file) => {
    try {
      await files.download(sb, file);
    } catch (error) {
      say("sunday-files-message", explain(error), true);
    }
  };

  const uploadOne = async (file) => {
    const stored = await files.store(sb, file, `sunday/${shownDate}`);
    const { error } = await sb.from("sunday_files").insert({ service_date: shownDate, ...stored });
    if (error) {
      await files.discard(sb, stored.storage_path); // do not leave a file nobody can see
      throw error;
    }
  };

  const uploadFiles = async () => {
    const chosen = Array.from(uploadInput.files);
    if (!chosen.length || busy) return;
    setBusy(true);
    const problems = [];
    for (const [i, file] of chosen.entries()) {
      say("sunday-files-message", `Uploading ${file.name} (${i + 1} of ${chosen.length})…`);
      try {
        await uploadOne(file);
      } catch (error) {
        problems.push(`${file.name}: ${explain(error)}`);
      }
    }
    uploadInput.value = "";
    try {
      await refreshFiles();
    } catch (error) {
      problems.push(explain(error));
    }
    setBusy(false);
    if (problems.length) say("sunday-files-message", problems.join(" "), true);
    else say("sunday-files-message", chosen.length === 1 ? "File added." : `${chosen.length} files added.`);
  };

  const addLink = async (event) => {
    event.preventDefault();
    if (busy) return;
    const url = files.secureLink(byId("sunday-link-url").value);
    if (!url) {
      say("sunday-files-message", "Please paste a full link that starts with https://", true);
      return;
    }
    setBusy(true);
    const { error } = await sb.from("sunday_files").insert({
      service_date: shownDate, title: byId("sunday-link-title").value.trim() || url.hostname, link: url.href,
    });
    let problem = error;
    if (!error) {
      linkForm.reset();
      await refreshFiles().catch((e) => {
        problem = e;
      });
    }
    setBusy(false);
    say("sunday-files-message", problem ? explain(problem) : "Link added.", problem);
  };

  const deleteFile = async (file) => {
    if (busy || !window.confirm(`Delete "${file.title}"? It will be removed for everyone.`)) return;
    setBusy(true);
    const { data, error } = await sb.from("sunday_files").delete().eq("id", file.id).select("id");
    let problem = error || (data.length ? null : { code: "42501" });
    if (!problem) {
      await files.discard(sb, file.storage_path);
      await refreshFiles().catch((e) => {
        problem = e;
      });
    }
    setBusy(false);
    say("sunday-files-message", problem ? explain(problem) : "Deleted.", problem);
  };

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
    uploadInput.accept = files.accept;

    await loadSunday(first);
    status.hidden = true;
    planner.hidden = false;

    form.addEventListener("submit", savePlan);
    linkForm.addEventListener("submit", addLink);
    uploadInput.addEventListener("change", uploadFiles);
    dateSelect.addEventListener("change", changeSunday);
    window.addEventListener("beforeunload", (event) => {
      if (busy || hasChanges()) event.preventDefault();
    });
  };

  init().catch((error) => showStatus(`The Sunday Planner could not be loaded. ${explain(error)}`));
})();
