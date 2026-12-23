/* ==========================================================================
   Living Way — Import events from a spreadsheet or Word document
   Loaded by events.js when a leader presses "Import Events". Reads Excel
   (.xlsx), Word (.docx) and CSV files, or pasted text, entirely inside the
   browser; the file itself is not uploaded anywhere. The leader sees every
   event that was found and chooses which ones to add.
   ========================================================================== */

(() => {
  "use strict";

  const MAX_FILE_BYTES = 10 * 1024 * 1024;

  /* ---------- Recognising columns and labels ---------- */

  const FIELD_NAMES = {
    title: ["title", "event", "event title", "event name", "name of event", "name", "what", "activity"],
    date: ["date", "event date", "start date", "day", "when", "dates", "date of event"],
    startTime: ["time", "start time", "event time", "start", "starts", "begins", "time of event", "from"],
    endTime: ["end time", "end", "ends", "finish", "until", "to"],
    endDate: ["end date", "last day", "finish date"],
    type: ["type", "event type", "type of event", "category", "kind"],
    location: ["location", "place", "venue", "where", "location name", "room"],
    address: ["address", "street address", "location address"],
    description: ["description", "details", "detail", "notes", "note", "summary", "about", "info", "information"],
    contact: ["contact", "contact name", "contact person", "contacts", "leader", "led by", "organizer", "organiser",
      "host", "responsible", "person responsible", "in charge", "person in charge", "coordinator"],
    phone: ["phone", "contact phone", "phone number", "telephone", "tel", "cell", "mobile"],
    email: ["email", "e mail", "contact email", "email address"],
  };
  const FIELD_BY_NAME = new Map();
  Object.entries(FIELD_NAMES).forEach(([field, names]) => names.forEach((name) => FIELD_BY_NAME.set(name, field)));

  const fieldFor = (text) =>
    FIELD_BY_NAME.get(
      String(text ?? "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z]+/g, " ").trim()
    ) || null;

  const EMAIL = /[^\s@<>,;:()]+@[^\s@<>,;:()]+\.[a-z]{2,}/i;
  const CHURCH_ROOM = /\b(tvpc|(em|km|youth) chapel|main sanctuary|fellowship hall)\b|^(the )?(chapel|sanctuary)$/i;
  const PHONE = /\+?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/;

  /* ---------- Dates and times ---------- */

  const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const MONTH_PATTERN = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
  const pad = (n) => String(n).padStart(2, "0");

  const makeDay = (year, month, date, today) => {
    let y = year;
    if (y === null) {
      // No year written: use the next time this date comes around.
      y = Number(today.slice(0, 4));
      if (`${y}-${pad(month)}-${pad(date)}` < today) y += 1;
    } else if (y < 100) y += 2000;
    const check = new Date(Date.UTC(y, month - 1, date));
    if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) return null;
    return `${y}-${pad(month)}-${pad(date)}`;
  };

  // Spreadsheets store a date as days since 30 Dec 1899, and a time as a fraction of a day.
  const isSerialDate = (value) => typeof value === "number" && value > 20000 && value < 80000;
  const serialDay = (value) => new Date(Math.floor(value) * 86400000 - 2209161600000).toISOString().slice(0, 10);
  const serialTime = (value) => {
    const minutes = Math.round((value % 1) * 1440) % 1440;
    return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
  };

  // Returns { date, endDate } or null.
  const parseDates = (value, today) => {
    if (isSerialDate(value)) return { date: serialDay(value), endDate: null };
    const text = String(value ?? "").toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, "$1").replace(/[–—]/g, "-");
    const wrap = (date, endDate) => (date ? { date, endDate: endDate && endDate > date ? endDate : null } : null);
    const year = (digits) => (digits ? Number(digits) : null);

    let m = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return wrap(makeDay(+m[1], +m[2], +m[3], today));
    // January 8-10, 2027
    m = text.match(new RegExp(`\\b${MONTH_PATTERN}\\s+(\\d{1,2})\\s*(?:-|to)\\s*(\\d{1,2})(?![\\d:]|\\s*[ap]\\.?m)(?:,?\\s+(\\d{4}))?`));
    if (m) {
      const month = MONTH_NAMES.indexOf(m[1]) + 1;
      return wrap(makeDay(year(m[4]), month, +m[2], today), makeDay(year(m[4]), month, +m[3], today));
    }
    // December 24, 2026
    m = text.match(new RegExp(`\\b${MONTH_PATTERN}\\s+(\\d{1,2})(?!\\d)(?:,?\\s+(\\d{4}))?`));
    if (m) return wrap(makeDay(year(m[3]), MONTH_NAMES.indexOf(m[1]) + 1, +m[2], today));
    // 24 December 2026
    m = text.match(new RegExp(`\\b(\\d{1,2})\\s+${MONTH_PATTERN}(?:,?\\s+(\\d{4}))?`));
    if (m) return wrap(makeDay(year(m[3]), MONTH_NAMES.indexOf(m[2]) + 1, +m[1], today));
    // 12/24/2026, 12/24/26 or 12/24 (month first)
    m = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/);
    if (m) return wrap(makeDay(year(m[3]), +m[1], +m[2], today));
    return null;
  };

  // Returns up to two "HH:MM" times found in the value: [start, end].
  const parseTimes = (value) => {
    if (typeof value === "number") return value % 1 > 0 || value === 0 ? [serialTime(value)] : [];
    const text = String(value ?? "").toLowerCase().replace(/\bnoon\b/g, "12:00 pm").replace(/\bmidnight\b/g, "12:00 am");
    const found = [];
    const pattern = /(?<![\d/:-])(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap])?\.?(?:m\b\.?)?(?![\d/])/g;
    for (const m of text.matchAll(pattern)) {
      if ((m[2] || m[3]) || /^\s*(-|–|—|to)\s/.test(text.slice(m.index + m[0].length)) || /^\s*(-|–|—|to)\s*\d/.test(text.slice(m.index + m[0].length))) {
        found.push({ h: +m[1], min: m[2] || "00", half: m[3] || null });
      }
    }
    const times = found.slice(0, 2);
    // "6 - 8 PM": the first time borrows AM / PM from the second.
    if (times.length === 2 && !times[0].half && times[1].half) {
      const sameHalf = times[0].h % 12 <= times[1].h % 12 || times[1].h === 12;
      times[0].half = sameHalf && times[1].h !== 12 ? times[1].half : times[1].half === "p" ? "a" : "p";
    }
    return times
      .map(({ h, min, half }) => {
        if (h > 23 || Number(min) > 59) return null;
        let hour = h;
        if (half) hour = (h % 12) + (half === "p" ? 12 : 0);
        return `${pad(hour)}:${min}`;
      })
      .filter(Boolean);
  };

  /* ---------- One found event: raw values -> form values ---------- */

  const textOf = (value) => (value === null || value === undefined ? "" : String(value).trim());

  const guessType = (text, title, TYPES) => {
    const find = (source) => {
      const words = ` ${source.toLowerCase().replace(/[^a-z]+/g, " ")} `;
      if (/ (cya|college|young adults?) /.test(words)) return "cya";
      return (
        Object.keys(TYPES).find((key) => key !== "other" && words.includes(` ${key} `)) ||
        (/ (service|praise|communion) /.test(words) ? "worship" : null) ||
        (/ (mission|missions|volunteer) /.test(words) ? "outreach" : null)
      );
    };
    return find(text) || (text ? "other" : find(title) || "other");
  };

  const toInput = (raw, tools) => {
    const dates = parseDates(raw.date, tools.today());
    // The time may be in its own column, or written together with the date.
    let times = parseTimes(raw.startTime);
    if (!times.length) {
      if (isSerialDate(raw.date) && raw.date % 1 > 0) times = [serialTime(raw.date)];
      else if (typeof raw.date === "string") {
        times = parseTimes(raw.date).length && /\d:\d{2}|\d\s*[ap]\.?m/i.test(raw.date)
          ? parseTimes(raw.date.replace(/\d{4}-\d{1,2}-\d{1,2}t?/gi, " ")) : [];
      }
    }
    const endTimes = parseTimes(raw.endTime);
    const endDates = parseDates(raw.endDate, tools.today());
    const contactText = textOf(raw.contact);
    const email = (textOf(raw.email) || contactText).match(EMAIL);
    const phone = textOf(raw.phone) || (contactText.match(PHONE) || [""])[0];
    const contact = contactText.replace(EMAIL, "").replace(PHONE, "").replace(/[\s,;:|/()<>-]+$/g, "").replace(/^[\s,;:|/()<>-]+/g, "");
    const location = textOf(raw.location);
    const address = textOf(raw.address);
    return {
      title: textOf(raw.title),
      type: guessType(textOf(raw.type), textOf(raw.title), tools.TYPES),
      date: dates ? dates.date : "",
      endDate: (endDates && endDates.date) || (dates && dates.endDate) || "",
      startTime: times[0] || "",
      endTime: endTimes[0] || times[1] || "",
      description: textOf(raw.description),
      // Only assume the church's address when the place is one of our rooms, or none was given.
      location: location || (address ? "" : tools.DEFAULT_LOCATION),
      address: address || (!location || CHURCH_ROOM.test(location) ? tools.DEFAULT_ADDRESS : ""),
      contact,
      phone,
      email: email ? email[0] : "",
    };
  };

  /* ---------- Tables and labelled text -> raw events ---------- */

  const eventsFromGrid = (grid) => {
    for (let top = 0; top < Math.min(grid.length, 15); top += 1) {
      const fields = (grid[top] || []).map(fieldFor);
      if (fields.includes("title") && fields.includes("date")) {
        return grid
          .slice(top + 1)
          .map((row) => {
            const raw = {};
            fields.forEach((field, i) => {
              if (field && raw[field] === undefined && textOf(row[i]) !== "") raw[field] = row[i];
            });
            return raw;
          })
          .filter((raw) => raw.title !== undefined || raw.date !== undefined);
      }
    }
    return [];
  };

  // Reads text such as:   Title: Christmas Eve Service / Date: December 24, 2026 / Time: 6:00 PM
  const eventsFromLines = (lines) => {
    const events = [];
    let current = null;
    let lastField = null;
    let loose = "";
    const start = () => {
      current = {};
      events.push(current);
    };
    lines.forEach((line) => {
      const text = line.trim();
      if (!text) {
        lastField = null;
        return;
      }
      const m = text.match(/^([A-Za-z][A-Za-z \-/]{0,30}?)\s*[:：]\s*(.*)$/);
      const field = m ? fieldFor(m[1]) : null;
      if (field) {
        if (!current || field === "title" || current[field] !== undefined || (loose && current.title !== undefined)) start();
        // A heading above the labels is the title.
        if (loose && field !== "title" && current.title === undefined) current.title = loose;
        loose = "";
        if (m[2]) current[field] = m[2];
        lastField = field;
      } else if (lastField === "description") {
        current.description = current.description ? `${current.description}\n${text}` : text;
      } else {
        loose = text;
      }
    });
    return events.filter((raw) => raw.title !== undefined && raw.date !== undefined);
  };

  const gridFromText = (text) => {
    const firstLine = text.split(/\r?\n/).find((line) => line.trim()) || "";
    const separator = firstLine.includes("\t") ? "\t" : ",";
    const grid = [[""]];
    let quoted = false;
    for (let i = 0; i < text.length; i += 1) {
      const row = grid[grid.length - 1];
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') {
          row[row.length - 1] += '"';
          i += 1;
        } else if (ch === '"') quoted = false;
        else row[row.length - 1] += ch;
      } else if (ch === '"' && row[row.length - 1] === "") quoted = true;
      else if (ch === separator) row.push("");
      else if (ch === "\n") grid.push([""]);
      else if (ch !== "\r") row[row.length - 1] += ch;
    }
    return grid;
  };

  const eventsFromText = (text) => {
    // An AI's answer: only the part in the code block, without the chat around it.
    const block = text.match(/```[a-z]*[ \t]*\r?\n([\s\S]*?)```/i);
    const clean = (block ? block[1] : text).replace(/^\uFEFF/, "");
    const fromTable = eventsFromGrid(gridFromText(clean));
    return fromTable.length ? fromTable : eventsFromLines(clean.split(/\r?\n/));
  };

  /* ---------- Reading .xlsx and .docx (both are zip files of XML) ---------- */

  const openZip = async (buffer) => {
    const data = new DataView(buffer);
    let end = buffer.byteLength - 22;
    while (end >= 0 && data.getUint32(end, true) !== 0x06054b50) end -= 1;
    if (end < 0) throw new Error("This file could not be read. It may be damaged or protected with a password.");
    const files = new Map();
    let at = data.getUint32(end + 16, true);
    for (let i = data.getUint16(end + 10, true); i > 0; i -= 1) {
      const nameLength = data.getUint16(at + 28, true);
      files.set(new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength)), {
        method: data.getUint16(at + 10, true),
        size: data.getUint32(at + 20, true),
        offset: data.getUint32(at + 42, true),
      });
      at += 46 + nameLength + data.getUint16(at + 30, true) + data.getUint16(at + 32, true);
    }
    const xml = async (name) => {
      const file = files.get(name);
      if (!file) return null;
      const from = file.offset + 30 + data.getUint16(file.offset + 26, true) + data.getUint16(file.offset + 28, true);
      let stream = new Blob([new Uint8Array(buffer, from, file.size)]).stream();
      if (file.method === 8) stream = stream.pipeThrough(new DecompressionStream("deflate-raw"));
      return new DOMParser().parseFromString(await new Response(stream).text(), "application/xml");
    };
    return { names: [...files.keys()], xml };
  };

  const all = (node, name) => Array.from(node.getElementsByTagNameNS("*", name));

  const eventsFromXlsx = async (buffer) => {
    const zip = await openZip(buffer);
    const sharedXml = await zip.xml("xl/sharedStrings.xml");
    // Skip <rPh>, which holds pronunciation guides rather than cell text.
    const richText = (node) =>
      all(node, "t").filter((t) => t.parentNode.localName !== "rPh").map((t) => t.textContent).join("");
    const shared = sharedXml ? all(sharedXml, "si").map(richText) : [];
    const sheets = zip.names.filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const events = [];
    for (const name of sheets) {
      const sheet = await zip.xml(name);
      const grid = all(sheet, "row").map((row) => {
        const cells = [];
        all(row, "c").forEach((cell) => {
          const letters = (cell.getAttribute("r") || "").replace(/\d+/g, "");
          const column = letters
            ? [...letters].reduce((sum, ch) => sum * 26 + ch.charCodeAt(0) - 64, 0) - 1
            : cells.length;
          const type = cell.getAttribute("t");
          const valueNode = all(cell, "v")[0];
          const value = valueNode ? valueNode.textContent : "";
          if (type === "s") cells[column] = shared[Number(value)] || "";
          else if (type === "inlineStr") cells[column] = richText(cell);
          else if (type === "e") cells[column] = "";
          else if (type === "str" || type === "b" || type === "d" || value === "") cells[column] = value;
          else cells[column] = Number(value);
        });
        return Array.from(cells, (value) => (value === undefined ? "" : value));
      });
      events.push(...eventsFromGrid(grid));
    }
    return events;
  };

  const eventsFromDocx = async (buffer) => {
    const zip = await openZip(buffer);
    const doc = await zip.xml("word/document.xml");
    if (!doc) throw new Error("This Word document could not be read.");
    const paragraphText = (p) => {
      let text = "";
      const walk = (node) => {
        Array.from(node.childNodes).forEach((child) => {
          if (child.localName === "t") text += child.textContent;
          else if (child.localName === "tab") text += "\t";
          else if (child.localName === "br" || child.localName === "cr") text += "\n";
          else if (child.nodeType === 1 && !["del", "pPr", "rPr"].includes(child.localName)) walk(child);
        });
      };
      walk(p);
      return text;
    };
    const childrenNamed = (node, name) => Array.from(node.childNodes).filter((child) => child.localName === name);
    const grids = all(doc, "tbl").map((table) =>
      childrenNamed(table, "tr").map((row) =>
        childrenNamed(row, "tc").map((cell) => all(cell, "p").map(paragraphText).join("\n").trim())
      )
    );
    const events = grids.flatMap(eventsFromGrid);
    if (events.length) return events;
    // A two-column table of labels and values, one table per event.
    const labelled = grids.flatMap((grid) => [
      ...grid.filter((row) => row.length === 2 && fieldFor(row[0])).map((row) => `${row[0].replace(/:\s*$/, "")}: ${row[1]}`),
      "",
    ]);
    const fromLabels = eventsFromLines(labelled);
    if (fromLabels.length) return fromLabels;
    return eventsFromLines(all(doc, "p").flatMap((p) => paragraphText(p).split("\n")));
  };

  const eventsFromFile = async (file) => {
    if (file.size > MAX_FILE_BYTES) throw new Error("That file is larger than 10 MB. Please use a smaller one.");
    const name = file.name.toLowerCase();
    if (/\.(csv|tsv|txt)$/.test(name)) return eventsFromText(await file.text());
    if (/\.(xlsx|xlsm|docx)$/.test(name)) {
      if (typeof DecompressionStream === "undefined") {
        throw new Error("This browser is too old to open that file. Please update it, or save the file as CSV.");
      }
      const buffer = await file.arrayBuffer();
      return name.endsWith(".docx") ? eventsFromDocx(buffer) : eventsFromXlsx(buffer);
    }
    if (/\.(xls|doc)$/.test(name)) {
      throw new Error("That is an older file format. In Excel or Word, choose Save As and pick .xlsx or .docx.");
    }
    throw new Error("Please choose an Excel (.xlsx), Word (.docx) or CSV (.csv) file.");
  };

  /* ---------- The import window ---------- */

  const TEMPLATE = [
    ["Title", "Date", "Start Time", "End Time", "End Date", "Type", "Location", "Address", "Description", "Contact", "Phone", "Email"],
    ["Example: EM Potluck", "1/10/2027", "12:30 PM", "2:00 PM", "", "Potluck", "Fellowship Hall",
      "5925 W. Las Positas Blvd., Suite 200, Pleasanton, CA 94588", "Bring a dish to share.", "", "", ""],
  ];

  // Today's date lets the AI work out the year when a flyer leaves it out.
  const aiRequest = () =>
    `Today is ${new Date().toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" })}. ` +
    "I will give you a photo or a document, or just tell you about some church events. List every event as CSV that I " +
    "can paste, in a code block, with exactly these columns: " +
    "Title, Date, Start Time, End Time, End Date, Type, Location, Address, Description, Contact, Phone, Email. " +
    "Write dates like 12/24/2026 and times like 6:00 PM. For Type use one of: Worship, Fellowship, Potluck, Retreat, " +
    "Outreach, Youth, CYA, Other. Put double quotes around any value that contains a comma. Leave a value blank if I " +
    "do not say; do not guess. If I have not given you anything to read yet, ask me for it.";

  const HTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal-dialog modal-dialog--wide">
      <button type="button" class="icon-close modal-close" data-close aria-label="Close">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
      <div class="modal-header">
        <h2 class="modal-title" id="im-title">Import Events</h2>
        <p class="modal-subtitle">Add many events at once from a spreadsheet or Word document. You can check them before anything is added.</p>
      </div>
      <div id="im-step-choose" class="modal-form">
        <div class="form-field">
          <label for="im-file">Choose a file (Excel .xlsx, Word .docx or .csv)</label>
          <input type="file" id="im-file" accept=".xlsx,.xlsm,.docx,.csv,.tsv,.txt">
        </div>
        <p class="im-help">The file needs a table whose first row has headings such as Title, Date, Time and Location. A Word document can also have lines like “Title: …”, “Date: …”. <button type="button" class="im-link" id="im-template">Download a blank template</button></p>
        <div class="form-field">
          <label for="im-text">Or paste rows copied from a spreadsheet or table</label>
          <textarea id="im-text" rows="4"></textarea>
        </div>
        <button type="button" class="btn btn-outline-primary btn-sm im-read" id="im-read">Read Pasted Text</button>
        <details class="im-details" id="im-ai">
          <summary>Fill in with my AI: a photo, a flyer, or something I say</summary>
          <p class="im-help">Copy this request into your own AI, such as ChatGPT, Claude or Gemini, with your photo or document, or use its microphone. Then paste its whole answer in the box above and press Read Pasted Text. What you give your AI goes to the company that runs it. Please leave out prayer requests and members’ details, except a contact person who agreed to be listed.</p>
          <p class="im-request" id="im-request"></p>
          <button type="button" class="btn btn-outline-primary btn-sm" id="im-copy">Copy Request</button>
        </details>
      </div>
      <div id="im-step-check" class="modal-form" hidden>
        <p class="im-help" id="im-summary"></p>
        <ul class="im-list" id="im-list"></ul>
        <div class="form-field"><label for="im-visibility">Who Can See These Events</label><select id="im-visibility"><option value="public">Everyone (public)</option><option value="members">Church members only</option></select></div>
        <button type="button" class="btn btn-primary btn-full" id="im-add"></button>
        <button type="button" class="btn btn-outline-primary btn-full" id="im-back">Choose a Different File</button>
      </div>
      <p class="form-error im-error" id="im-error" role="alert" hidden></p>
    </div>`;

  const byId = (id) => document.getElementById(id);
  let tools = null;
  let dialog = null;
  let found = [];

  const setError = (message) => {
    byId("im-error").textContent = message || "";
    byId("im-error").hidden = !message;
  };
  const showStep = (step) => {
    byId("im-step-choose").hidden = step !== "choose";
    byId("im-step-check").hidden = step !== "check";
  };

  const key = (title, day) => `${title.toLowerCase().replace(/\s+/g, " ").trim()}|${day}`;

  const updateAddButton = () => {
    const count = found.filter((item) => item.chosen).length;
    const add = byId("im-add");
    add.textContent = count ? `Add ${tools.plural(count, "Event")}` : "No events selected";
    add.disabled = count === 0;
  };

  const showFound = (rawEvents) => {
    if (!rawEvents.length) {
      setError("No events were found. The file needs a heading row with at least Title and Date. You can start from the blank template.");
      return;
    }
    const known = new Set(tools.existing.map((event) => key(event.title, event.startDay)));
    found = rawEvents.map((raw) => {
      const input = toInput(raw, tools);
      const { row, problem } = tools.toRow(input);
      const id = key(input.title, input.date);
      const duplicate = !problem && known.has(id);
      if (!problem) known.add(id);
      return { input, row, problem, duplicate, chosen: !problem && !duplicate };
    });

    const { el } = tools;
    byId("im-list").replaceChildren(
      ...found.map((item) => {
        const line = el("li", "im-item");
        const label = el("label", "im-label");
        const box = el("input");
        box.type = "checkbox";
        box.checked = item.chosen;
        box.disabled = Boolean(item.problem);
        box.addEventListener("change", () => {
          item.chosen = box.checked;
          updateAddButton();
        });
        const text = el("span", "im-text");
        text.appendChild(el("span", "im-item-title", item.input.title || "(no title)"));
        if (item.problem) {
          text.appendChild(el("span", "im-problem", `Can’t be added: ${item.problem}`));
        } else {
          const shown = tools.prepare(item.row);
          text.appendChild(el("span", "im-item-when", `${tools.dateText(shown)} · ${tools.timeText(shown)}`));
          const extra = [item.row.location_name, item.row.contact_name].filter(Boolean).join(" · ");
          if (extra) text.appendChild(el("span", "im-item-when", extra));
          if (item.duplicate) text.appendChild(el("span", "im-problem", "Already on the calendar"));
        }
        label.append(box, text);
        line.appendChild(label);
        if (!item.problem) {
          const select = el("select", "im-type");
          select.setAttribute("aria-label", `Type of event for ${item.input.title}`);
          Object.entries(tools.TYPES).forEach(([value, name]) => {
            const option = el("option", "", name);
            option.value = value;
            select.appendChild(option);
          });
          select.value = item.row.category;
          select.addEventListener("change", () => {
            item.row.category = select.value;
          });
          line.appendChild(select);
        }
        return line;
      })
    );
    byId("im-summary").textContent =
      `Found ${tools.plural(found.length, "event")}. Check the dates, times and types, and untick any you don’t want. You can edit an event after adding it.`;
    updateAddButton();
    setError("");
    showStep("check");
  };

  const read = async (getEvents) => {
    setError("");
    try {
      showFound(await getEvents());
    } catch (error) {
      setError(error.message);
    }
  };

  const addChosen = async () => {
    const add = byId("im-add");
    const isPublic = byId("im-visibility").value !== "members";
    const rows = found.filter((item) => item.chosen).map((item) => ({ ...item.row, is_public: isPublic }));
    if (!rows.length || add.disabled) return;
    add.disabled = true;
    setError("");
    let problem;
    try {
      problem = await tools.insertRows(rows); // one request, so either all are added or none
    } catch (error) {
      problem = error.message;
    }
    if (problem) {
      setError(`Nothing was added: ${problem}`);
      updateAddButton();
      return;
    }
    dialog.close();
    await tools.done(rows.length);
  };

  const downloadTemplate = () => {
    const quote = (value) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
    const csv = `\uFEFF${TEMPLATE.map((row) => row.map(quote).join(",")).join("\r\n")}\r\n`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    link.download = "living-way-events-template.csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  const build = () => {
    dialog = tools.createModal(HTML, "im-title");
    byId("im-file").addEventListener("change", (event) => {
      const file = event.target.files[0];
      event.target.value = "";
      if (file) read(() => eventsFromFile(file));
    });
    byId("im-read").addEventListener("click", () => read(async () => eventsFromText(byId("im-text").value)));
    byId("im-template").addEventListener("click", downloadTemplate);
    byId("im-copy").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(byId("im-request").textContent);
        byId("im-copy").textContent = "Copied";
      } catch {
        byId("im-copy").textContent = "Select the text above to copy it";
      }
    });
    byId("im-add").addEventListener("click", addChosen);
    byId("im-back").addEventListener("click", () => {
      setError("");
      showStep("choose");
    });
  };

  window.LivingWayEventImport = {
    open(eventTools, withAI) {
      tools = eventTools;
      if (!dialog) build();
      byId("im-ai").open = Boolean(withAI);
      byId("im-request").textContent = aiRequest();
      byId("im-text").value = "";
      byId("im-visibility").value = "public";
      byId("im-copy").textContent = "Copy Request";
      setError("");
      showStep("choose");
      dialog.open();
      byId(withAI ? "im-copy" : "im-file").focus();
    },
  };
})();
