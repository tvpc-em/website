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

  const BUCKET = "member-files";
  const MAX_BYTES = 50 * 1024 * 1024;
  const WEEKS_BACK = 4;
  const WEEKS_AHEAD = 12;
  const FIELDS = [
    "sermon_title", "preacher", "verses", "sermon_description", "service_time", "service_place", "service_note",
  ];

  // Accepted endings and the type each is stored as. The same list is in the app
  // (MemberFileRules in SundayPlan.swift); keep the two in step.
  const OTHER = "application/octet-stream";
  const TYPES = {
    pdf: "application/pdf",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    key: OTHER,
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    pages: OTHER,
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    numbers: OTHER,
    txt: "text/plain",
    rtf: "application/rtf",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    heic: "image/heic",
    webp: "image/webp",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    mp4: "video/mp4",
    mov: "video/quicktime",
    zip: "application/zip",
    pro: OTHER,
    pro6: OTHER,
    probundle: OTHER,
    proplaylist: OTHER,
  };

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

  const extension = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");
  const sizeText = (bytes) =>
    bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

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
    const [plan, files] = await Promise.all([
      sb.from("sunday_plans").select("*").eq("service_date", day).maybeSingle(),
      sb.from("sunday_files").select("*").eq("service_date", day).order("created_at"),
    ]);
    if (plan.error) throw plan.error;
    if (files.error) throw files.error;
    if (dateSelect.value !== day) return; // another Sunday was chosen meanwhile
    shownDate = day;
    fillForm(plan.data);
    showFiles(files.data);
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

  const showFiles = (files) => {
    if (!files.length) {
      fileList.replaceChildren(el("li", "stats-empty", "No files yet."));
      return;
    }
    fileList.replaceChildren(
      ...files.map((file) => {
        const row = el("li");
        const name = el("div", "sunday-file-name");
        if (file.link) {
          const link = el("a", "text-link", file.title);
          if (/^https:\/\//i.test(file.link)) link.href = file.link;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          name.append(link, el("span", "sunday-file-detail", "Link"));
        } else {
          const open = el("button", "text-link sunday-file-open", file.title);
          open.type = "button";
          open.addEventListener("click", () => download(file));
          name.append(open, el("span", "sunday-file-detail", `${extension(file.file_name).toUpperCase()} • ${sizeText(file.size_bytes)}`));
        }
        const remove = el("button", "btn btn-danger-outline btn-sm", "Delete");
        remove.type = "button";
        remove.setAttribute("aria-label", `Delete ${file.title}`);
        remove.addEventListener("click", () => deleteFile(file));
        row.append(name, remove);
        return row;
      })
    );
  };

  const refreshFiles = async () => {
    const { data, error } = await sb.from("sunday_files").select("*").eq("service_date", shownDate).order("created_at");
    if (error) throw error;
    showFiles(data);
  };

  const download = async (file) => {
    const { data, error } = await sb.storage
      .from(BUCKET)
      .createSignedUrl(file.storage_path, 300, { download: file.file_name || true });
    if (error) {
      say("sunday-files-message", explain(error), true);
      return;
    }
    // In a hidden frame, so the download does not count as leaving a page with unsaved changes.
    let frame = byId("sunday-download");
    if (!frame) {
      frame = el("iframe");
      frame.id = "sunday-download";
      frame.hidden = true;
      frame.title = "Download";
      document.body.appendChild(frame);
    }
    frame.src = data.signedUrl;
  };

  const uploadOne = async (file) => {
    const ending = extension(file.name);
    if (!TYPES[ending]) throw new Error("this kind of file can't be uploaded");
    if (!file.size) throw new Error("the file is empty");
    if (file.size > MAX_BYTES) throw new Error("it is larger than 50 MB. Put it on Google Drive and add a link instead");

    const path = `sunday/${shownDate}/${crypto.randomUUID()}.${ending}`;
    const body = new Blob([file], { type: TYPES[ending] });
    const stored = await sb.storage.from(BUCKET).upload(path, body, { contentType: TYPES[ending], upsert: false });
    if (stored.error) throw new Error(explain(stored.error));

    const fileName = file.name.slice(0, 200);
    const title = fileName.replace(/\.[^.]*$/, "").trim() || fileName;
    const { error } = await sb.from("sunday_files").insert({
      service_date: shownDate, title, storage_path: path, file_name: fileName, size_bytes: file.size,
    });
    if (error) {
      await sb.storage.from(BUCKET).remove([path]); // do not leave a file nobody can see
      throw new Error(explain(error));
    }
  };

  const uploadFiles = async () => {
    const files = Array.from(uploadInput.files);
    if (!files.length || busy) return;
    setBusy(true);
    const problems = [];
    for (const [i, file] of files.entries()) {
      say("sunday-files-message", `Uploading ${file.name} (${i + 1} of ${files.length})…`);
      try {
        await uploadOne(file);
      } catch (error) {
        problems.push(`${file.name}: ${error.message}.`);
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
    else say("sunday-files-message", files.length === 1 ? "File added." : `${files.length} files added.`);
  };

  const addLink = async (event) => {
    event.preventDefault();
    if (busy) return;
    const text = byId("sunday-link-url").value.trim();
    let url = null;
    try {
      url = new URL(text);
    } catch {
      /* handled below */
    }
    if (!url || url.protocol !== "https:" || /\s/.test(text)) {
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
      if (file.storage_path) await sb.storage.from(BUCKET).remove([file.storage_path]);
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
    uploadInput.accept = Object.keys(TYPES).map((ending) => `.${ending}`).join(",");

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
