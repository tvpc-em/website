/* ==========================================================================
   Living Way — Worship & Media: Sermons list
   - Anyone can view published sermons and play them on this page.
   - Approved Leaders and Pastors / Admins (signed in through members.html)
     can add, edit, and delete sermons.
   Reads and writes the shared `public.sermons` table that the iPhone app also
   uses. Access is enforced by Row-Level Security in Supabase; hiding the
   buttons here is only a convenience.
   ========================================================================== */

(() => {
  "use strict";

  const config = window.LIVING_WAY_AUTH_CONFIG || {};
  const supabaseUrl = (config.supabaseUrl || "").trim();
  const supabaseAnonKey = (config.supabaseAnonKey || "").trim();

  const byId = (id) => document.getElementById(id);

  const addBtn = byId("sermon-add-btn");
  const notice = byId("sermons-notice");
  const statusLine = byId("sermons-status");
  const listEl = byId("sermon-list");
  const signinNote = byId("sermons-signin-note");

  const player = byId("sermon-player");
  const playerFrame = byId("sermon-player-frame");
  const playerTitle = byId("sermon-player-title");
  const playerDate = byId("sermon-player-date");

  const modal = byId("sermon-modal");
  const modalTitle = byId("sermon-modal-title");
  const form = byId("sermon-form");
  const idInput = byId("sermon-id");
  const titleInput = byId("sermon-title");
  const dateInput = byId("sermon-date");
  const urlInput = byId("sermon-url");
  const formError = byId("sermon-form-error");
  const submitBtn = byId("sermon-submit-btn");

  if (!listEl || !form) return;

  const state = {
    sb: null,
    sermons: [],
    signedIn: false,
    canManage: false,
    activeId: null,
    lastFocus: null,
  };

  /* ---------- Helpers ---------- */

  const MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];

  // Dates are stored as plain YYYY-MM-DD. Format them without going through
  // Date(), which would shift the day in time zones behind UTC.
  const formatDate = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
    if (!m) return "";
    const month = MONTHS[Number(m[2]) - 1];
    return month ? `${month} ${Number(m[3])}, ${m[1]}` : "";
  };

  const todayISO = () => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  const YT_ID = /^[A-Za-z0-9_-]{11}$/;
  const YT_HOSTS = new Set([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
  ]);

  // Returns the 11-character video id for a YouTube link, or null.
  const youTubeId = (raw) => {
    let text = String(raw || "").trim();
    if (!text) return null;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
    let url;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.toLowerCase();
    const parts = url.pathname.split("/").filter(Boolean);
    let id = null;
    if (host === "youtu.be") {
      id = parts[0];
    } else if (YT_HOSTS.has(host)) {
      if (parts[0] === "watch") id = url.searchParams.get("v");
      else if (["live", "shorts", "embed", "v"].includes(parts[0])) id = parts[1];
    }
    return id && YT_ID.test(id) ? id : null;
  };

  const isSafeUrl = (raw) => {
    try {
      const url = new URL(String(raw || ""));
      return url.protocol === "https:" || url.protocol === "http:";
    } catch {
      return false;
    }
  };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const SVG_NS = "http://www.w3.org/2000/svg";
  const playIcon = () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "22");
    svg.setAttribute("height", "22");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M8 5.5v13l11-6.5z");
    path.setAttribute("fill", "currentColor");
    svg.appendChild(path);
    return svg;
  };

  let noticeTimer = null;
  const showNotice = (message, isError) => {
    if (!notice) return;
    notice.textContent = message;
    notice.classList.toggle("sermons-notice--error", Boolean(isError));
    notice.hidden = false;
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => {
      notice.hidden = true;
    }, isError ? 8000 : 4000);
  };

  /* ---------- Player ---------- */

  const setPlayer = (sermon, autoplay) => {
    const videoId = sermon ? youTubeId(sermon.video_url) : null;
    if (!videoId) {
      player.hidden = true;
      playerFrame.replaceChildren();
      state.activeId = null;
      return;
    }
    const iframe = document.createElement("iframe");
    iframe.src = `https://www.youtube-nocookie.com/embed/${videoId}?rel=0${autoplay ? "&autoplay=1" : ""}`;
    iframe.title = sermon.title || "Sermon video";
    iframe.loading = "lazy";
    iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    playerFrame.replaceChildren(iframe);
    playerTitle.textContent = sermon.title || "";
    playerDate.textContent = formatDate(sermon.sermon_date);
    player.hidden = false;
    state.activeId = sermon.id;
  };

  /* ---------- Rendering ---------- */

  const renderRow = (sermon) => {
    const videoId = youTubeId(sermon.video_url);
    const item = el("li", "sermon-item");
    if (sermon.id === state.activeId) item.classList.add("is-active");

    const info = el("span", "sermon-info");
    info.appendChild(el("span", "sermon-title", sermon.title || "Untitled sermon"));
    const dateText = formatDate(sermon.sermon_date);
    const meta = el("span", "sermon-date", dateText);
    if (sermon.is_published === false) {
      meta.appendChild(el("span", "sermon-tag", "Hidden from public"));
    }
    info.appendChild(meta);

    const thumb = el("span", "sermon-thumb");
    if (videoId) {
      const img = document.createElement("img");
      img.src = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
      img.alt = "";
      img.loading = "lazy";
      img.width = 320;
      img.height = 180;
      thumb.appendChild(img);
    }
    const icon = el("span", "sermon-play-icon");
    icon.appendChild(playIcon());
    thumb.appendChild(icon);

    let main;
    if (videoId) {
      main = el("button", "sermon-main sermon-main--play");
      main.type = "button";
      main.setAttribute("aria-label", `Play sermon: ${sermon.title || "Untitled"}${dateText ? `, ${dateText}` : ""}`);
      main.addEventListener("click", () => {
        setPlayer(sermon, true);
        listEl.querySelectorAll(".sermon-item.is-active").forEach((n) => n.classList.remove("is-active"));
        item.classList.add("is-active");
        player.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    } else {
      main = el("div", "sermon-main sermon-main--novideo");
      thumb.classList.add("sermon-thumb--empty");
      if (isSafeUrl(sermon.video_url)) {
        const link = el("a", "text-link sermon-external", "Open video");
        link.href = sermon.video_url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        info.appendChild(link);
      } else {
        info.appendChild(el("span", "sermon-novideo", "Video not available yet"));
      }
    }
    main.appendChild(thumb);
    main.appendChild(info);
    item.appendChild(main);

    if (state.canManage) {
      const actions = el("div", "sermon-actions");
      const editBtn = el("button", "btn-link-subtle", "Edit");
      editBtn.type = "button";
      editBtn.addEventListener("click", () => openModal(sermon));
      const deleteBtn = el("button", "btn-link-subtle btn-link-subtle--danger", "Delete");
      deleteBtn.type = "button";
      deleteBtn.addEventListener("click", () => deleteSermon(sermon));
      actions.appendChild(editBtn);
      actions.appendChild(deleteBtn);
      item.appendChild(actions);
    }
    return item;
  };

  const render = () => {
    addBtn.hidden = !state.canManage;
    signinNote.hidden = state.signedIn;

    // Keep the current video if it still exists; otherwise show the newest one.
    const stillThere = state.sermons.find((s) => s.id === state.activeId && youTubeId(s.video_url));
    if (!stillThere) {
      const newest = state.sermons.find((s) => youTubeId(s.video_url));
      setPlayer(newest || null, false);
    }

    listEl.replaceChildren(...state.sermons.map(renderRow));

    if (state.sermons.length === 0) {
      statusLine.textContent = state.canManage
        ? "No sermons yet. Use “Add Sermon” to post the first one."
        : "No sermons have been posted yet. Please check back soon.";
      statusLine.hidden = false;
    } else {
      statusLine.hidden = true;
    }
  };

  /* ---------- Data ---------- */

  const loadSermons = async () => {
    const { data, error } = await state.sb
      .from("sermons")
      .select("id,title,sermon_date,video_url,is_published")
      .order("sermon_date", { ascending: false })
      .order("created_at", { ascending: false });
    if (error) {
      statusLine.textContent = "Sermons could not be loaded right now. Please try again later.";
      statusLine.hidden = false;
      console.error("Sermons load failed:", error.message);
      return;
    }
    state.sermons = data || [];
    render();
  };

  const refreshPermissions = async (session) => {
    state.signedIn = Boolean(session);
    state.canManage = false;
    if (session && session.user) {
      const { data } = await state.sb
        .from("profiles")
        .select("role,status")
        .eq("id", session.user.id)
        .maybeSingle();
      state.canManage = Boolean(
        data && data.status === "approved" && (data.role === "leader" || data.role === "admin")
      );
    }
  };

  const deleteSermon = async (sermon) => {
    if (!state.canManage) return;
    const ok = window.confirm(
      `Delete “${sermon.title}”?\n\nThis removes it from the website and the iPhone app, and cannot be undone.`
    );
    if (!ok) return;
    const { data, error } = await state.sb.from("sermons").delete().eq("id", sermon.id).select("id");
    if (error || !data || data.length === 0) {
      showNotice(error ? `Could not delete: ${error.message}` : "Could not delete: you may not have permission.", true);
      return;
    }
    showNotice("Sermon deleted.");
    await loadSermons();
  };

  /* ---------- Add / Edit modal ---------- */

  const setFormError = (message) => {
    formError.textContent = message || "";
    formError.hidden = !message;
  };

  const openModal = (sermon) => {
    if (!state.canManage) return;
    state.lastFocus = document.activeElement;
    setFormError("");
    if (sermon) {
      modalTitle.textContent = "Edit Sermon";
      idInput.value = sermon.id;
      titleInput.value = sermon.title || "";
      dateInput.value = String(sermon.sermon_date || "").slice(0, 10);
      urlInput.value = sermon.video_url || "";
    } else {
      modalTitle.textContent = "Add Sermon";
      idInput.value = "";
      titleInput.value = "";
      dateInput.value = todayISO();
      urlInput.value = "";
    }
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    titleInput.focus();
  };

  const closeModal = () => {
    modal.hidden = true;
    document.body.style.overflow = "";
    if (state.lastFocus && typeof state.lastFocus.focus === "function") state.lastFocus.focus();
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.canManage) return;

    const title = titleInput.value.trim();
    const sermonDate = dateInput.value;
    const videoId = youTubeId(urlInput.value);

    if (!title) {
      setFormError("Please enter the sermon title.");
      titleInput.focus();
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sermonDate)) {
      setFormError("Please choose the date the sermon was recorded.");
      dateInput.focus();
      return;
    }
    if (!videoId) {
      setFormError("Please paste a YouTube link, for example https://www.youtube.com/watch?v=… or https://youtu.be/…");
      urlInput.focus();
      return;
    }

    const payload = {
      title,
      sermon_date: sermonDate,
      video_url: `https://www.youtube.com/watch?v=${videoId}`,
    };

    setFormError("");
    submitBtn.disabled = true;
    const id = idInput.value;
    const query = id
      ? state.sb.from("sermons").update(payload).eq("id", id).select("id")
      : state.sb.from("sermons").insert(payload).select("id");
    const { data, error } = await query;
    submitBtn.disabled = false;

    if (error || !data || data.length === 0) {
      setFormError(error ? `Could not save: ${error.message}` : "Could not save: you may not have permission.");
      return;
    }
    closeModal();
    showNotice(id ? "Sermon updated." : "Sermon added.");
    await loadSermons();
  });

  addBtn.addEventListener("click", () => openModal(null));
  modal.querySelectorAll("[data-sermon-modal-close]").forEach((node) => {
    node.addEventListener("click", closeModal);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !modal.hidden) closeModal();
  });

  /* ---------- Start ---------- */

  const init = async () => {
    if (!supabaseUrl || !supabaseAnonKey || !window.supabase || typeof window.supabase.createClient !== "function") {
      statusLine.textContent = "Sermons are not available right now.";
      return;
    }
    state.sb = window.supabase.createClient(supabaseUrl, supabaseAnonKey);

    const { data } = await state.sb.auth.getSession();
    await refreshPermissions(data ? data.session : null);
    await loadSermons();

    // Signing in or out (here or in another tab) changes what can be seen and
    // edited. Deferred with setTimeout so no Supabase call runs inside the
    // auth callback itself.
    state.sb.auth.onAuthStateChange((event, session) => {
      if (event !== "SIGNED_IN" && event !== "SIGNED_OUT") return;
      window.setTimeout(async () => {
        if (window.LivingWay && window.LivingWay.refreshNavAuth) window.LivingWay.refreshNavAuth();
        const wasManaging = state.canManage;
        const wasSignedIn = state.signedIn;
        await refreshPermissions(session);
        if (wasManaging !== state.canManage || wasSignedIn !== state.signedIn) await loadSermons();
      }, 0);
    });
  };

  init();
})();
