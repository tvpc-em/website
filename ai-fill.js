/* ==========================================================================
   Living Way — "Fill In with My AI"
   Lets a leader use their own AI assistant (ChatGPT, Claude, Gemini, ...) to
   read a photo, a document or something they say, and fill in a form here:
     1. copy instructions and give them to the AI with the photo or document,
     2. paste the AI's answer back,
     3. check what was found before anything is saved.
   Nothing is sent to an AI from this site, and no account or key is kept. The
   answer is treated as plain text: it is only ever read as JSON and shown as
   text. The iPhone app has the same thing (AIFill.swift); keep the requests and
   field names in step.
   ========================================================================== */

(() => {
  "use strict";

  const MAX_ITEMS = 60;

  /* ---------- Reading an answer ---------- */

  // The first complete {...} or [...] in the text that `isUsable`, ignoring brackets inside quotes.
  // An AI may write something like "[1]" or "[ ]" before its answer, which is also valid JSON.
  const findJson = (text, isUsable) => {
    for (let start = text.search(/[{[]/); start >= 0; ) {
      let depth = 0;
      let quoted = false;
      for (let i = start; i < text.length; i += 1) {
        const ch = text[i];
        if (quoted) {
          if (ch === "\\") i += 1;
          else if (ch === '"') quoted = false;
        } else if (ch === '"') quoted = true;
        else if (ch === "{" || ch === "[") depth += 1;
        else if (ch === "}" || ch === "]") {
          depth -= 1;
          if (depth === 0) {
            const found = text.slice(start, i + 1);
            for (const attempt of [found, found.replace(/,(\s*[}\]])/g, "$1")]) {
              try {
                const value = JSON.parse(attempt);
                if (isUsable(value)) return value;
              } catch {
                /* try the next one */
              }
            }
            break;
          }
        }
      }
      const next = text.slice(start + 1).search(/[{[]/);
      start = next < 0 ? -1 : start + 1 + next;
    }
    return null;
  };

  // The plain objects in a list, up to the limit. Anything that is not a list gives none.
  const objects = (list) =>
    (Array.isArray(list) ? list : [])
      .filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
      .slice(0, MAX_ITEMS);

  // The entries in an answer, as plain objects. `name` is the list asked for, such as "announcements".
  const readEntries = (text, name) => {
    const entriesOf = (value) => {
      const inner = Array.isArray(value) ? value : value[name] ?? value;
      return objects(Array.isArray(inner) ? inner : [inner]);
    };
    const isUsable = (value) => entriesOf(value).some((entry) => Object.keys(entry).length);
    // Some apps turn straight quotes into curly ones when copying.
    const value = findJson(text, isUsable) ?? findJson(text.replace(/[“”„]/g, '"'), isUsable);
    return value === null ? [] : entriesOf(value);
  };

  const plain = (value, limit) => {
    const text = Array.isArray(value) ? value.map((part) => plain(part, limit)).filter(Boolean).join("\n") : value;
    if (typeof text !== "string" && typeof text !== "number") return "";
    return String(text).trim().slice(0, limit);
  };

  // On one line, for titles and names.
  const oneLine = (value, limit) => plain(value, limit).replace(/\s+/g, " ");

  // "YYYY-MM-DD" if that day exists, otherwise "".
  const day = (value) => {
    const text = plain(value, 10);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T12:00:00Z`) : null;
    return date && !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : "";
  };

  // "HH:MM" from "18:30", or from "6:30 PM" in case the AI ignores the instructions. Otherwise "".
  const time = (value) => {
    const parts = plain(value, 20).toLowerCase().replace(/\./g, "").match(/^(\d{1,2})(?::(\d{2}))?\s*([ap]m)?$/);
    if (!parts || (!parts[2] && !parts[3])) return "";
    let hour = Number(parts[1]);
    const minute = Number(parts[2] || 0);
    if (minute > 59 || hour > 23 || (parts[3] && (hour < 1 || hour > 12))) return "";
    if (parts[3]) hour = (hour % 12) + (parts[3] === "pm" ? 12 : 0);
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  };

  // For comparing titles and names: ignores capitals, accents, spaces and punctuation.
  const sameKey = (text) => {
    const lower = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    return lower.replace(/&/g, "and").replace(/[^\p{L}\p{N}]/gu, "") || lower.trim();
  };

  // The one person a name means: a full match, or "Grace" or "Grace K." when only one fits.
  const matchPerson = (name, people, nameOf) => {
    const exact = people.filter((person) => sameKey(nameOf(person)) === sameKey(name));
    if (exact.length) return exact.length === 1 ? exact[0] : null;
    const words = (text) => text.split(/\s+/).map(sameKey).filter(Boolean);
    const given = words(name);
    const close = people.filter((person) => {
      const full = words(nameOf(person));
      return given.length > 0 && given.length <= full.length && given[0] === full[0]
        && given.every((word, i) => full[i].startsWith(word));
    });
    return close.length === 1 ? close[0] : null;
  };

  /* ---------- What to ask the AI ---------- */

  const RULES = [
    "Rules:",
    '- Use only what I give you. Do not guess: use "" for anything it does not say.',
    "- Write dates as YYYY-MM-DD.",
    "- If I have not given you anything to read yet, ask me for it.",
  ];
  const START =
    "Help me fill in a form for my church. I will give you a photo or a document, or just tell you what it should say.";

  const announcementRequest = (sunday) =>
    [
      START,
      `List every announcement in it, for the service on ${sunday}.`,
      "Answer with only this JSON, in a code block:",
      '{"announcements": [{"title": "", "details": "", "link": "", "show_until": ""}]}',
      "- title: a short headline.",
      "- details: what people need to know, such as when, where and who to ask.",
      "- link: a full link that starts with https://, if there is one.",
      '- show_until: the last date it should still be announced, usually the day of the event. Use "" for this Sunday only.',
      ...RULES,
    ].join("\n");

  const sermonRequest = (sunday) =>
    [
      START,
      `It is about the sermon on ${sunday}.`,
      "Answer with only this JSON, in a code block:",
      '{"sermon": {"title": "", "preacher": "", "verses": [""], "description": "", "service_time": "", "service_place": "", "service_note": ""}}',
      '- verses: the main Bible passages, one in each entry, such as "Luke 2:1-7". References only, not the words of the verses.',
      "- description: 2 to 4 sentences for church members, using only what the notes say.",
      '- service_time, service_place, service_note: only if this Sunday is different from usual, such as a joint service. Otherwise "".',
      ...RULES,
    ].join("\n");

  const songRequest = () =>
    [
      START,
      "List every worship song in it.",
      "Answer with only this JSON, in a code block:",
      '{"songs": [{"title": "", "artist": "", "key": "", "notes": ""}]}',
      "- artist: the artist or writer, if it says.",
      '- key: the musical key, such as "G" or "Bb", if it says.',
      "- notes: short notes for the team, such as the tempo or who starts. Never the words of the song.",
      ...RULES,
    ].join("\n");

  const lineupRequest = (sunday) =>
    [
      START,
      `It says who is on the praise team and which songs we will sing on ${sunday}. If it covers several Sundays, use only that one.`,
      "Answer with only this JSON, in a code block:",
      '{"lineup": {"people": [{"name": "", "part": ""}], "songs": [{"title": "", "key": ""}]}}',
      '- people: everyone on stage. part is what they sing or play, such as "Vocals" or "Guitar".',
      '- songs: in the order we will sing them. key is the musical key, such as "G", if it says.',
      ...RULES,
    ].join("\n");

  const meetingRequest = (group, today) =>
    [
      START,
      `List every upcoming meeting of our small group, ${group}. Today is ${today}.`,
      "Answer with only this JSON, in a code block:",
      '{"meetings": [{"date": "", "start_time": "", "end_time": "", "title": "", "place": "", "notes": ""}]}',
      "- If it meets every week or every two weeks, list each meeting with its own date, up to 26 of them.",
      "- start_time and end_time: 24-hour times such as 19:00. If there is no start time anywhere, ask me for it.",
      "- title: the topic, if there is one.",
      "- notes: what to read or bring.",
      ...RULES,
    ].join("\n");

  /* ---------- The window ---------- */

  const HTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-dialog modal-dialog--wide">
      <button type="button" class="icon-close modal-close" data-close aria-label="Close">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
      <div class="modal-header">
        <h2 class="modal-title" id="ai-title">Fill In with My AI</h2>
        <p class="modal-subtitle" id="ai-subtitle"></p>
      </div>
      <div id="ai-step-ask" class="modal-form">
        <ol class="ai-steps">
          <li>
            <strong>Copy the instructions.</strong>
            <button type="button" class="btn btn-primary btn-sm" id="ai-copy">Copy Instructions</button>
            <details class="im-details"><summary>See the instructions</summary><p class="im-request praise-notes" id="ai-request"></p></details>
          </li>
          <li><strong>Paste them into your own AI,</strong> such as ChatGPT, Claude or Gemini. Add a photo or a document, or use its microphone.</li>
          <li>
            <label for="ai-answer"><strong>Copy its whole answer and paste it here.</strong></label>
            <div class="form-field"><textarea id="ai-answer" rows="6"></textarea></div>
            <button type="button" class="btn btn-primary btn-sm" id="ai-read">Read the Answer</button>
          </li>
        </ol>
        <p class="im-help">What you give your AI goes to the company that runs it. Please leave out prayer requests and members’ phone numbers and addresses.</p>
      </div>
      <div id="ai-step-check" class="modal-form" hidden>
        <p class="im-help" id="ai-summary"></p>
        <ul class="im-list" id="ai-list"></ul>
        <button type="button" class="btn btn-primary btn-full" id="ai-apply"></button>
        <button type="button" class="btn btn-outline-primary btn-full" id="ai-back">Go Back</button>
      </div>
      <p class="form-error im-error" id="ai-error" role="alert" hidden></p>
    </div>`;

  const byId = (id) => document.getElementById(id);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  let modal = null;
  let lastFocus = null;
  let task = null;
  let found = [];

  const setError = (message) => {
    byId("ai-error").textContent = message || "";
    byId("ai-error").hidden = !message;
  };
  const showStep = (step) => {
    byId("ai-step-ask").hidden = step !== "ask";
    byId("ai-step-check").hidden = step !== "check";
  };
  const close = () => {
    modal.hidden = true;
    document.body.style.overflow = "";
    if (lastFocus && lastFocus.isConnected) lastFocus.focus();
  };

  const updateApply = () => {
    const count = found.filter((item) => item.chosen).length;
    byId("ai-apply").textContent = count ? task.applyLabel(count) : "Nothing selected";
    byId("ai-apply").disabled = !count;
  };

  const readAnswer = () => {
    setError("");
    found = task.read(byId("ai-answer").value);
    if (!found.length) {
      setError("Nothing could be read from that answer. Copy the AI's whole reply, including the part in the code block, and paste it again.");
      return;
    }
    byId("ai-list").replaceChildren(
      ...found.map((item) => {
        const row = el("li", "im-item");
        const label = el("label", "im-label");
        const box = el("input");
        box.type = "checkbox";
        box.checked = item.chosen;
        box.addEventListener("change", () => {
          item.chosen = box.checked;
          updateApply();
        });
        const text = el("span", "im-text");
        text.append(el("span", "im-item-title", item.title));
        item.lines.forEach((line) => text.append(el("span", "im-item-when praise-notes", line)));
        if (item.warning) text.append(el("span", "im-problem", item.warning));
        label.append(box, text);
        row.append(label);
        return row;
      })
    );
    byId("ai-summary").textContent = task.checkNote;
    updateApply();
    showStep("check");
    byId("ai-apply").focus();
  };

  const applyChosen = async () => {
    const button = byId("ai-apply");
    const chosen = found.filter((item) => item.chosen);
    if (!chosen.length || button.disabled) return;
    button.disabled = true;
    setError("");
    try {
      await task.apply(chosen.map((item) => item.values));
      close();
    } catch (error) {
      setError(error.message || "Something went wrong. Please try again.");
      updateApply();
    }
  };

  const build = () => {
    modal = el("div", "modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "ai-title");
    modal.hidden = true;
    modal.innerHTML = HTML; // fixed text from this file, never an answer
    document.body.appendChild(modal);
    modal.querySelectorAll("[data-close]").forEach((node) => node.addEventListener("click", close));
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !modal.hidden) close();
    });
    byId("ai-copy").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(task.request);
        byId("ai-copy").textContent = "Copied";
      } catch {
        modal.querySelector("details").open = true;
        byId("ai-copy").textContent = "Select the text below to copy it";
      }
    });
    byId("ai-read").addEventListener("click", readAnswer);
    byId("ai-apply").addEventListener("click", applyChosen);
    byId("ai-back").addEventListener("click", () => {
      setError("");
      showStep("ask");
    });
  };

  window.LivingWayAI = {
    readEntries, objects, plain, oneLine, day, time, sameKey, matchPerson,
    announcementRequest, sermonRequest, songRequest, lineupRequest, meetingRequest,
    // task: { subtitle, request, checkNote, applyLabel(count), read(text) -> [{ title, lines, warning, chosen, values }],
    //         apply(values[]) -> promise; throw an Error to keep the window open and show why }
    open(next) {
      task = next;
      if (!modal) build();
      byId("ai-subtitle").textContent = task.subtitle;
      byId("ai-request").textContent = task.request;
      byId("ai-answer").value = "";
      byId("ai-copy").textContent = "Copy Instructions";
      setError("");
      showStep("ask");
      lastFocus = document.activeElement;
      modal.hidden = false;
      document.body.style.overflow = "hidden";
      byId("ai-copy").focus();
    },
  };
})();
