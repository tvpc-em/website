/* ==========================================================================
   Living Way — Members-only files, shared by sunday.js, praise.js and my-groups.js
   Files live in the private "member-files" bucket (supabase/008, 009 and 011). The
   database decides who may open, add or delete them.
   ========================================================================== */

(() => {
  "use strict";

  const BUCKET = "member-files";
  const MAX_BYTES = 50 * 1024 * 1024;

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

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const extension = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");
  const sizeText = (bytes) =>
    bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

  // Uploads a file into a folder and returns what its table row needs to hold.
  const store = async (sb, file, folder) => {
    const ending = extension(file.name);
    if (!TYPES[ending]) throw new Error("This kind of file can't be uploaded.");
    if (!file.size) throw new Error("The file is empty.");
    if (file.size > MAX_BYTES) throw new Error("It is larger than 50 MB. Put it on Google Drive and add a link instead.");

    const path = `${folder}/${crypto.randomUUID()}.${ending}`;
    const body = new Blob([file], { type: TYPES[ending] });
    const { error } = await sb.storage.from(BUCKET).upload(path, body, { contentType: TYPES[ending], upsert: false });
    if (error) throw error;

    const fileName = file.name.slice(0, 200);
    return {
      title: fileName.replace(/\.[^.]*$/, "").trim() || fileName,
      storage_path: path,
      file_name: fileName,
      size_bytes: file.size,
    };
  };

  const discard = async (sb, ...paths) => {
    const stored = paths.filter(Boolean);
    if (stored.length) await sb.storage.from(BUCKET).remove(stored);
  };

  const download = async (sb, file) => {
    const { data, error } = await sb.storage
      .from(BUCKET)
      .createSignedUrl(file.storage_path, 300, { download: file.file_name || true });
    if (error) throw error;
    // In a hidden frame, so the download does not count as leaving a page with unsaved changes.
    let frame = document.getElementById("member-file-download");
    if (!frame) {
      frame = el("iframe");
      frame.id = "member-file-download";
      frame.hidden = true;
      frame.title = "Download";
      document.body.appendChild(frame);
    }
    frame.src = data.signedUrl;
  };

  // The address of a secure web link, or null.
  const secureLink = (text) => {
    const clean = text.trim();
    if (/\s/.test(clean)) return null;
    try {
      const url = new URL(clean);
      return url.protocol === "https:" ? url : null;
    } catch {
      return null;
    }
  };

  // Fills a <ul>. Leave out `remove` for people who may only open files.
  const renderList = (list, rows, { open, remove }) => {
    if (!rows.length) {
      list.replaceChildren(el("li", "stats-empty", "No files yet."));
      return;
    }
    list.replaceChildren(
      ...rows.map((file) => {
        const row = el("li");
        const name = el("div", "member-file-name");
        if (file.link) {
          const link = el("a", "text-link", file.title);
          const url = secureLink(file.link);
          if (url) link.href = url.href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          name.append(link, el("span", "member-file-detail", "Link"));
        } else {
          const button = el("button", "text-link member-file-open", file.title);
          button.type = "button";
          button.addEventListener("click", () => open(file));
          const detail = `${extension(file.file_name).toUpperCase()} • ${sizeText(file.size_bytes)}`;
          name.append(button, el("span", "member-file-detail", detail));
        }
        row.append(name);
        if (remove) {
          const button = el("button", "btn btn-danger-outline btn-sm", "Delete");
          button.type = "button";
          button.setAttribute("aria-label", `Delete ${file.title}`);
          button.addEventListener("click", () => remove(file));
          row.append(button);
        }
        return row;
      })
    );
  };

  window.LivingWayFiles = {
    accept: Object.keys(TYPES).map((ending) => `.${ending}`).join(","),
    store, discard, download, secureLink, renderList,
  };
})();
