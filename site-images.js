/* ==========================================================================
   Living Way — Home page and page title photos
   - Everyone sees the photos leaders have chosen for the main background and
     for each home page box. A place with no chosen photo keeps its default.
   - The main background can also be a short video, which plays silently on a
     loop over the photo. (Website only: the iPhone app keeps showing the photo.)
   - The page each box links to shows the same photo behind its title, unless
     leaders choose a different one there, or hide it. (Website only.)
   - Approved Leaders and Pastors / Admins (signed in through members.html) get
     "Change photo" buttons on this page.
   Backed by `public.site_images` and the `site-images` storage bucket
   (supabase/003_site_images.sql, plus 004_site_videos.sql for video). The
   iPhone app uses the same table, so the photo slot names here must match
   `SiteImageSlot` in the app; `home_hero_video` is used by the website only.
   ========================================================================== */

(() => {
  "use strict";

  const config = window.LIVING_WAY_AUTH_CONFIG || {};
  const supabaseUrl = (config.supabaseUrl || "").trim().replace(/\/+$/, "");
  const supabaseAnonKey = (config.supabaseAnonKey || "").trim();
  if (!supabaseUrl || !supabaseAnonKey) return;

  const BUCKET = "site-images";
  const CACHE_KEY = "lw-site-images-v1";
  const SUPABASE_JS = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
  const MAX_EDGE = 2400; // longest side, in pixels, of an uploaded photo
  const JPEG_QUALITY = 0.85;
  const VIDEO_MAX_BYTES = 50 * 1024 * 1024; // matches the bucket limit in 004_site_videos.sql
  const PUBLIC_PREFIX = `${supabaseUrl}/storage/v1/object/public/${BUCKET}/`;

  // Which part of the background video stays in view when it has to be cropped
  // (for example a tall phone clip on a wide screen). The choice is saved as its own
  // row in site_images, slot "home_hero_video_focus", whose link is not a real file:
  // it ends in "focus/top", "focus/center" or "focus/bottom". Saving it this way
  // needs no extra database column, and the iPhone app ignores the slot.
  const FOCUS_SLOT = "home_hero_video_focus";
  const FOCUS_POSITIONS = { top: "50% 22%", center: "50% 50%", bottom: "50% 80%" };
  const FOCUS_LABELS = { top: "Top", center: "Middle", bottom: "Bottom" };
  const DEFAULT_FOCUS = "top";

  const SLOTS = [
    { slot: "home_hero", selector: ".hero", target: ".hero-bg", kind: "hero", label: "main background" },
    { slot: "home_hero_video", selector: ".hero", kind: "hero-video", media: "video", label: "main background video" },
    { slot: "home_about", selector: ".home-widget--about", kind: "widget", label: "About Us box" },
    { slot: "home_join", selector: ".home-widget--join", kind: "widget", label: "Join Us box" },
    { slot: "home_ministries", selector: ".home-widget--ministries", kind: "widget", label: "Our Ministries box" },
    { slot: "home_events", selector: ".home-widget--events", kind: "widget", label: "Events box" },
    { slot: "home_contact", selector: ".home-widget--contact", kind: "widget", label: "Contact box" },
    ...["about", "join", "ministries", "events", "contact"].map((page) => ({
      slot: `page_${page}`,
      inherit: `home_${page}`, // the home page box whose photo is used until this page has its own
      viewSlot: `page_${page}_view`,
      selector: `[data-title-photo="${page}"]`,
      kind: "title",
      label: "page title",
    })),
  ].filter((entry) => document.querySelector(entry.selector));
  if (SLOTS.length === 0) return;

  // How a title photo is shown is saved like the video choice above: a row whose link ends
  // in "view/35" (which part shows: 0 = top of the photo, 100 = bottom) or "view/hidden".
  const VIEW_PREFIX = `${PUBLIC_PREFIX}view/`;
  const DEFAULT_VIEW = 35;
  const VIEW_STEP = 7;

  const state = {
    rows: new Map(), // slot -> { image_url, storage_path }
    backendReady: false,
    sb: null,
    userId: null,
    canManage: false,
    busy: false,
  };

  /* ---------- Showing photos ---------- */

  // Only ever use photos from our own storage bucket, and only links made of
  // plain URL characters, because the link is placed inside a CSS url("...").
  const isOurImage = (url) =>
    typeof url === "string" &&
    url.startsWith(PUBLIC_PREFIX) &&
    /^[A-Za-z0-9_\-./]+$/.test(url.slice(PUBLIC_PREFIX.length));

  // Visitors who asked their device for less motion, or to save data, get the photo only.
  const prefersStillBackground = () => {
    const lessMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const saveData = navigator.connection && navigator.connection.saveData;
    return Boolean(lessMotion || saveData);
  };

  const currentFocus = () => {
    const row = state.rows.get(FOCUS_SLOT);
    const value = row ? row.image_url.slice(`${PUBLIC_PREFIX}focus/`.length) : "";
    return row && Object.prototype.hasOwnProperty.call(FOCUS_POSITIONS, value) ? value : DEFAULT_FOCUS;
  };

  // The video sits on top of the background photo and fades in once it is playing,
  // so the photo is what shows while it loads or if it cannot play.
  const applyHeroVideo = (host, url) => {
    const existing = host.querySelector(".hero-video");
    if (!url || prefersStillBackground()) {
      if (existing) existing.remove();
      host.classList.remove("hero--wide-video");
      return;
    }
    if (existing && existing.dataset.src === url) {
      existing.style.objectPosition = FOCUS_POSITIONS[currentFocus()];
      return;
    }
    if (existing) existing.remove();
    host.classList.remove("hero--wide-video");

    const video = document.createElement("video");
    video.className = "hero-video";
    video.dataset.src = url;
    video.muted = true;
    video.defaultMuted = true;
    video.loop = true;
    video.autoplay = true;
    video.playsInline = true;
    video.preload = "auto";
    video.disablePictureInPicture = true;
    video.tabIndex = -1;
    video.setAttribute("muted", "");
    video.setAttribute("playsinline", "");
    video.setAttribute("aria-hidden", "true");
    video.addEventListener(
      "playing",
      () => {
        video.classList.add("is-playing");
        // A wide clip would lose both sides on an upright phone, so styles.css shows it
        // whole there, above the heading, instead of cropping it to fill the screen.
        if (video.videoWidth > video.videoHeight) {
          host.style.setProperty("--hero-video-ratio", String(video.videoWidth / video.videoHeight));
          host.classList.add("hero--wide-video");
        }
      },
      { once: true }
    );
    video.addEventListener("error", () => {
      video.remove();
      host.classList.remove("hero--wide-video");
    });
    video.style.objectPosition = FOCUS_POSITIONS[currentFocus()];
    video.src = url;

    const background = host.querySelector(".hero-bg");
    if (background) background.after(video);
    else host.prepend(video);

    const attempt = video.play();
    if (attempt && typeof attempt.catch === "function") attempt.catch(() => {});
  };

  // Returns { hidden, y } for a page title photo.
  const titleView = (entry) => {
    const row = state.rows.get(entry.viewSlot);
    const value = row && row.image_url.startsWith(VIEW_PREFIX) ? row.image_url.slice(VIEW_PREFIX.length) : "";
    return { hidden: value === "hidden", y: /^\d{1,3}$/.test(value) ? Math.min(100, Number(value)) : DEFAULT_VIEW };
  };

  const photoUrl = (entry) => {
    if (entry.kind === "title" && titleView(entry).hidden) return null;
    const row = state.rows.get(entry.slot) || (entry.inherit && state.rows.get(entry.inherit));
    return row && isOurImage(row.image_url) ? row.image_url : null;
  };

  // The photo in a home page box is its own layer: beside the text on wide screens, above it
  // on phones. The box is sized from the photo's shape so that the whole photo shows.
  const showBoxPhoto = (host, url, photo) => {
    let layer = host.querySelector(".home-widget-photo");
    host.classList.toggle("home-widget--photo", Boolean(url));
    host.classList.toggle("home-widget--tall-photo", Boolean(url) && photo.naturalWidth < photo.naturalHeight);
    if (!url) {
      if (layer) layer.remove();
      return;
    }
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "home-widget-photo";
      layer.setAttribute("aria-hidden", "true");
      host.querySelector(".home-widget-inner").prepend(layer);
    }
    layer.style.backgroundImage = `url("${url}")`;
    host.style.setProperty("--photo-ratio", String(photo.naturalWidth / photo.naturalHeight));
  };

  const showTitlePhoto = (entry, host, url) => {
    host.classList.toggle("page-title-band--photo", Boolean(url));
    if (url) {
      host.style.setProperty("--title-photo", `url("${url}")`);
      host.style.setProperty("--title-photo-y", `${titleView(entry).y}%`);
    } else host.style.removeProperty("--title-photo");
  };

  const applySlot = (entry) => {
    const host = document.querySelector(entry.selector);
    if (!host) return;
    const url = photoUrl(entry);

    if (entry.kind === "hero-video") {
      applyHeroVideo(host, url);
      return;
    }

    const probe = new Image();
    const show = (ready) => {
      if (entry.kind === "hero") {
        const bg = host.querySelector(entry.target);
        if (bg) bg.style.backgroundImage = ready ? `url("${url}")` : "";
      } else if (entry.kind === "title") showTitlePhoto(entry, host, ready ? url : null);
      else showBoxPhoto(host, ready ? url : null, probe);
    };

    if (!url) {
      show(false);
      return;
    }
    // Swap only once the photo has loaded, so the default stays visible until then.
    probe.onload = () => {
      if (photoUrl(entry) === url) show(true);
    };
    probe.src = url;
  };

  const applyAll = () => SLOTS.forEach(applySlot);

  const setRows = (list) => {
    state.rows = new Map();
    (list || []).forEach((row) => {
      if (row && typeof row.slot === "string" && isOurImage(row.image_url)) {
        state.rows.set(row.slot, { image_url: row.image_url, storage_path: row.storage_path || "" });
      }
    });
  };

  const saveCache = () => {
    try {
      const list = Array.from(state.rows, ([slot, row]) => ({ slot, ...row }));
      window.localStorage.setItem(CACHE_KEY, JSON.stringify(list));
    } catch {
      /* Storage unavailable: the page still works, it just re-fetches each visit. */
    }
  };

  const loadCache = () => {
    try {
      setRows(JSON.parse(window.localStorage.getItem(CACHE_KEY) || "[]"));
    } catch {
      setRows([]);
    }
  };

  const fetchRows = async () => {
    const response = await fetch(`${supabaseUrl}/rest/v1/site_images?select=slot,image_url,storage_path`, {
      headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${supabaseAnonKey}` },
    });
    if (!response.ok) throw new Error(`site_images request failed (HTTP ${response.status})`);
    return response.json();
  };

  /* ---------- Leader controls ---------- */

  let toastTimer = null;
  const toast = (message, isError, keepOpen) => {
    let node = document.getElementById("site-photo-toast");
    if (!node) {
      node = document.createElement("div");
      node.id = "site-photo-toast";
      node.className = "site-photo-toast";
      node.setAttribute("role", "status");
      node.setAttribute("aria-live", "polite");
      document.body.appendChild(node);
    }
    node.textContent = message;
    node.classList.toggle("site-photo-toast--error", Boolean(isError));
    node.hidden = false;
    window.clearTimeout(toastTimer);
    if (keepOpen) return; // stays until the next message replaces it
    toastTimer = window.setTimeout(() => {
      node.hidden = true;
    }, isError ? 9000 : 4000);
  };

  const hasMemberSession = () => {
    try {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        if (/^sb-.+-auth-token$/.test(window.localStorage.key(i) || "")) return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  };

  const loadSupabaseJs = () =>
    new Promise((resolve, reject) => {
      if (window.supabase && typeof window.supabase.createClient === "function") {
        resolve();
        return;
      }
      const script = document.createElement("script");
      script.src = SUPABASE_JS;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Could not load the sign-in library."));
      document.head.appendChild(script);
    });

  // Shrinks the chosen photo and re-saves it as a JPEG. This keeps uploads small
  // and drops hidden details such as the location the photo was taken.
  const toJpegBlob = async (file) => {
    let source;
    try {
      source = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        const objectUrl = URL.createObjectURL(file);
        img.onload = () => {
          URL.revokeObjectURL(objectUrl);
          resolve(img);
        };
        img.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          reject(new Error("This photo format can't be read here. Please choose a JPEG or PNG."));
        };
        img.src = objectUrl;
      });
    }
    const width = source.width || source.naturalWidth;
    const height = source.height || source.naturalHeight;
    if (!width || !height) throw new Error("This photo could not be read. Please choose a different one.");
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff"; // behind transparent PNGs
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    if (typeof source.close === "function") source.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    if (!blob) throw new Error("This photo could not be prepared for upload.");
    return blob;
  };

  // Videos are uploaded as they are (a browser cannot shrink or convert them),
  // so check the type, the size, and that this browser can actually play it.
  const prepareVideo = async (file) => {
    const name = (file.name || "").toLowerCase();
    const isWebm = file.type === "video/webm" || name.endsWith(".webm");
    const isMp4Family =
      file.type === "video/mp4" || file.type === "video/quicktime" || /\.(mp4|m4v|mov)$/.test(name);
    if (!isWebm && !isMp4Family) {
      throw new Error("Please choose an MP4 video. A MOV recorded on an iPhone also works.");
    }
    if (file.size > VIDEO_MAX_BYTES) {
      const megabytes = Math.round(file.size / (1024 * 1024));
      throw new Error(`That video is ${megabytes} MB. Please use a shorter or smaller clip, under 50 MB.`);
    }

    await new Promise((resolve, reject) => {
      const probe = document.createElement("video");
      const objectUrl = URL.createObjectURL(file);
      let settled = false;
      const finish = (playable) => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(objectUrl);
        if (playable) resolve();
        else reject(new Error("This browser can't play that video. Please save it as an MP4 (H.264) and try again."));
      };
      probe.preload = "metadata";
      probe.muted = true;
      probe.onloadedmetadata = () => finish(probe.videoWidth > 0);
      probe.onerror = () => finish(false);
      window.setTimeout(() => finish(false), 15000);
      probe.src = objectUrl;
    });

    // iPhone MOV files hold the same kind of video as MP4, and browsers other than Safari
    // only play them when they are served as MP4, so they are stored under that type.
    return isWebm
      ? { blob: file, extension: "webm", contentType: "video/webm" }
      : { blob: file, extension: "mp4", contentType: "video/mp4" };
  };

  const removeFile = async (path) => {
    if (!path) return;
    // Best effort: a leftover file is harmless, so a failure here is not shown.
    try {
      await state.sb.storage.from(BUCKET).remove([path]);
    } catch {
      /* ignore */
    }
  };

  const setBusy = (busy) => {
    state.busy = busy;
    document.querySelectorAll(".site-photo-controls button").forEach((button) => {
      button.disabled = busy;
    });
  };

  const changePhoto = async (entry, file) => {
    if (!state.canManage || state.busy || !file) return;
    const isVideo = entry.media === "video";
    setBusy(true);
    toast(
      isVideo
        ? "Uploading the video. This can take a minute; please keep this page open…"
        : `Uploading the new photo for the ${entry.label}…`,
      false,
      isVideo
    );
    try {
      const prepared = isVideo
        ? await prepareVideo(file)
        : { blob: await toJpegBlob(file), extension: "jpg", contentType: "image/jpeg" };
      const path = `${entry.slot}/${Date.now()}.${prepared.extension}`;
      const upload = await state.sb.storage
        .from(BUCKET)
        .upload(path, prepared.blob, { contentType: prepared.contentType, cacheControl: "31536000", upsert: false });
      if (upload.error) {
        const setupHint =
          isVideo && /mime|type|size|large|exceed/i.test(upload.error.message)
            ? " Video uploads need supabase/004_site_videos.sql to be run in Supabase first."
            : "";
        throw new Error(upload.error.message + setupHint);
      }

      const imageUrl = `${PUBLIC_PREFIX}${path}`;
      const previous = state.rows.get(entry.slot);
      const saved = await state.sb
        .from("site_images")
        .upsert(
          { slot: entry.slot, image_url: imageUrl, storage_path: path, updated_by: state.userId },
          { onConflict: "slot" }
        )
        .select("slot");
      if (saved.error || !saved.data || saved.data.length === 0) {
        await removeFile(path);
        throw new Error(saved.error ? saved.error.message : "You may not have permission to change photos.");
      }

      state.rows.set(entry.slot, { image_url: imageUrl, storage_path: path });
      if (entry.kind === "title" && (await saveTitleView(entry, String(DEFAULT_VIEW)))) {
        // A new photo starts out visible, at the usual position.
        state.rows.set(entry.viewSlot, { image_url: `${VIEW_PREFIX}${DEFAULT_VIEW}`, storage_path: "" });
      }
      saveCache();
      applySlot(entry);
      renderControls();
      if (previous && previous.storage_path && previous.storage_path !== path) {
        await removeFile(previous.storage_path);
      }
      toast(
        isVideo
          ? "The main background video is now live on the website."
          : `The ${entry.label} photo was updated${entry.kind === "hero" ? " on the website and the app" : ""}.`
      );
    } catch (error) {
      toast(`Could not change the ${isVideo ? "video" : "photo"}: ${error.message}`, true);
    } finally {
      setBusy(false);
    }
  };

  const resetPhoto = async (entry) => {
    if (!state.canManage || state.busy) return;
    const previous = state.rows.get(entry.slot);
    if (!previous) return;
    const isVideo = entry.media === "video";
    const question = isVideo
      ? "Remove the main background video?\n\nThe background photo will show instead."
      : entry.kind === "title"
      ? "Remove this page's own photo?\n\nThe photo from its box on the home page will show instead, if there is one."
      : `Go back to the original ${entry.label}?\n\nThe current photo will be removed from the website and the app.`;
    if (!window.confirm(question)) return;
    setBusy(true);
    try {
      const removed = await state.sb.from("site_images").delete().eq("slot", entry.slot).select("slot");
      if (removed.error || !removed.data || removed.data.length === 0) {
        throw new Error(removed.error ? removed.error.message : "You may not have permission to change photos.");
      }
      state.rows.delete(entry.slot);
      saveCache();
      applySlot(entry);
      renderControls();
      await removeFile(previous.storage_path);
      toast(isVideo ? "The main background video was removed." : `The ${entry.label} is back to the original.`);
    } catch (error) {
      toast(`Could not ${isVideo ? "remove the video" : "reset the photo"}: ${error.message}`, true);
    } finally {
      setBusy(false);
    }
  };

  /* ----- Page title photo: move it up or down, or hide it ----- */

  const saveTitleView = async (entry, value) => {
    const imageUrl = `${VIEW_PREFIX}${value}`;
    try {
      const saved = await state.sb
        .from("site_images")
        .upsert(
          { slot: entry.viewSlot, image_url: imageUrl, storage_path: "", updated_by: state.userId },
          { onConflict: "slot" }
        )
        .select("slot");
      if (saved.error || !saved.data || saved.data.length === 0) {
        throw new Error(saved.error ? saved.error.message : "You may not have permission to change this.");
      }
      saveCache();
      return true;
    } catch (error) {
      toast(`Could not save the change: ${error.message}`, true);
      return false;
    }
  };

  let moveTimer = null;
  const moveTitlePhoto = (entry, amount) => {
    if (!state.canManage || state.busy) return;
    const y = Math.max(0, Math.min(100, titleView(entry).y + amount));
    state.rows.set(entry.viewSlot, { image_url: `${VIEW_PREFIX}${y}`, storage_path: "" });
    showTitlePhoto(entry, document.querySelector(entry.selector), photoUrl(entry));
    // Shown at once; saved when the leader stops pressing.
    window.clearTimeout(moveTimer);
    moveTimer = window.setTimeout(async () => {
      if (await saveTitleView(entry, y)) toast("The photo's position was saved.");
    }, 700);
  };

  const setTitleHidden = async (entry, hidden) => {
    if (!state.canManage || state.busy) return;
    window.clearTimeout(moveTimer);
    setBusy(true);
    const value = hidden ? "hidden" : String(DEFAULT_VIEW);
    if (await saveTitleView(entry, value)) {
      state.rows.set(entry.viewSlot, { image_url: `${VIEW_PREFIX}${value}`, storage_path: "" });
      saveCache();
      applySlot(entry);
      renderControls();
      toast(hidden ? "The photo behind this title is hidden." : "The photo is showing again.");
    }
    setBusy(false);
  };

  const addTitleButtons = (entry, wrap) => {
    const add = (text, label, onClick) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "site-photo-btn site-photo-btn--subtle";
      button.textContent = text;
      button.setAttribute("aria-label", label);
      button.addEventListener("click", onClick);
      wrap.appendChild(button);
    };
    if (photoUrl(entry)) {
      add("Move ↑", "Move the photo up", () => moveTitlePhoto(entry, VIEW_STEP));
      add("Move ↓", "Move the photo down", () => moveTitlePhoto(entry, -VIEW_STEP));
      add("Hide", "Hide the photo behind this page title", () => setTitleHidden(entry, true));
    } else if (titleView(entry).hidden) {
      add("Show photo", "Show the photo behind this page title", () => setTitleHidden(entry, false));
    }
  };

  const setVideoFocus = async (focus) => {
    if (!state.canManage || state.busy || !FOCUS_POSITIONS[focus] || focus === currentFocus()) return;
    setBusy(true);
    try {
      const imageUrl = `${PUBLIC_PREFIX}focus/${focus}`;
      const saved = await state.sb
        .from("site_images")
        .upsert(
          { slot: FOCUS_SLOT, image_url: imageUrl, storage_path: "", updated_by: state.userId },
          { onConflict: "slot" }
        )
        .select("slot");
      if (saved.error || !saved.data || saved.data.length === 0) {
        throw new Error(saved.error ? saved.error.message : "You may not have permission to change this.");
      }
      state.rows.set(FOCUS_SLOT, { image_url: imageUrl, storage_path: "" });
      saveCache();
      applyAll();
      renderControls();
      toast(`The video now shows its ${FOCUS_LABELS[focus].toLowerCase()} part.`);
    } catch (error) {
      toast(`Could not change which part of the video shows: ${error.message}`, true);
    } finally {
      setBusy(false);
    }
  };

  const renderFocusControls = (host) => {
    const wrap = document.createElement("div");
    wrap.className = "site-photo-controls site-photo-controls--hero-focus";
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", "Which part of the video to show");

    const label = document.createElement("span");
    label.className = "site-photo-seg-label";
    label.textContent = "Show";
    wrap.appendChild(label);

    const active = currentFocus();
    Object.keys(FOCUS_POSITIONS).forEach((focus) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "site-photo-btn site-photo-btn--seg";
      button.textContent = FOCUS_LABELS[focus];
      button.setAttribute("aria-pressed", String(focus === active));
      button.addEventListener("click", () => setVideoFocus(focus));
      wrap.appendChild(button);
    });
    host.appendChild(wrap);
  };

  const VIDEO_ICON =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>';

  const CAMERA_ICON =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';

  const renderControls = () => {
    document.querySelectorAll(".site-photo-controls").forEach((node) => node.remove());
    if (!state.canManage) return;

    SLOTS.forEach((entry) => {
      const host = document.querySelector(entry.selector);
      if (!host) return;

      const wrap = document.createElement("div");
      wrap.className = `site-photo-controls site-photo-controls--${entry.kind}`;

      const isVideo = entry.media === "video";
      const hasCustom = state.rows.has(entry.slot);

      const input = document.createElement("input");
      input.type = "file";
      input.accept = isVideo
        ? "video/mp4,video/quicktime,video/webm,.mp4,.m4v,.mov,.webm"
        : "image/jpeg,image/png,image/webp,image/heic,image/heif";
      input.hidden = true;
      input.addEventListener("change", () => {
        const file = input.files && input.files[0];
        input.value = "";
        changePhoto(entry, file);
      });

      const change = document.createElement("button");
      change.type = "button";
      change.className = "site-photo-btn";
      change.innerHTML = isVideo ? VIDEO_ICON : CAMERA_ICON;
      change.appendChild(
        document.createTextNode(isVideo ? (hasCustom ? "Change video" : "Use a video") : "Change photo")
      );
      change.setAttribute(
        "aria-label",
        isVideo ? "Choose a video for the main background" : `Change the photo for the ${entry.label}`
      );
      change.addEventListener("click", () => input.click());

      wrap.appendChild(input);
      wrap.appendChild(change);

      if (hasCustom) {
        const reset = document.createElement("button");
        reset.type = "button";
        reset.className = "site-photo-btn site-photo-btn--subtle";
        reset.textContent = isVideo ? "Remove video" : entry.kind === "title" ? "Use home page photo" : "Reset";
        reset.setAttribute(
          "aria-label",
          isVideo ? "Remove the main background video" : `Go back to the original ${entry.label}`
        );
        reset.addEventListener("click", () => resetPhoto(entry));
        wrap.appendChild(reset);
      }

      if (entry.kind === "title") addTitleButtons(entry, wrap);
      host.appendChild(wrap);
      if (isVideo && hasCustom) renderFocusControls(host);
    });
  };

  const enableLeaderControls = async () => {
    if (!state.backendReady || !hasMemberSession()) return;
    try {
      await loadSupabaseJs();
      state.sb = window.supabase.createClient(supabaseUrl, supabaseAnonKey);
      const { data } = await state.sb.auth.getSession();
      const session = data ? data.session : null;
      if (!session || !session.user) return;
      const profile = await state.sb
        .from("profiles")
        .select("role,status")
        .eq("id", session.user.id)
        .maybeSingle();
      const row = profile.data;
      state.userId = session.user.id;
      state.canManage = Boolean(
        row && row.status === "approved" && (row.role === "leader" || row.role === "admin")
      );
      renderControls();
    } catch (error) {
      console.error("Photo controls unavailable:", error.message);
    }
  };

  /* ---------- Start ---------- */

  const init = async () => {
    loadCache();
    applyAll(); // photos remembered from the last visit, shown without waiting

    try {
      setRows(await fetchRows());
      state.backendReady = true;
      saveCache();
      applyAll();
    } catch (error) {
      // Typically: supabase/003_site_images.sql has not been run yet. Defaults stay.
      console.info("Home page photos are using the defaults:", error.message);
      return;
    }

    enableLeaderControls();
  };

  init();
})();
