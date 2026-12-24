/* ==========================================================================
   Living Way — Praise Team (praise.html)
   Each Sunday's lineup and songs, the song library with its files, and the
   team list. For the praise team and leaders; the iPhone app edits the same
   rows (SupabaseService+Praise.swift there). Tables and rules are in
   supabase/009_praise_team.sql. The database decides who may read and change
   what; hiding buttons here is only a convenience.
   ========================================================================== */

(() => {
  "use strict";

  const config = window.LIVING_WAY_AUTH_CONFIG || {};
  const files = window.LivingWayFiles; // member-files.js
  const ai = window.LivingWayAI; // ai-fill.js
  const byId = (id) => document.getElementById(id);
  const status = byId("praise-status");
  const page = byId("praise-page");
  if (!status || !page) return;

  const dateSelect = byId("praise-date");
  const peopleList = byId("praise-people");
  const setList = byId("praise-set");
  const WEEKS_BACK = 8;
  const WEEKS_AHEAD = 12;
  const GUEST = "guest";
  const KINDS = [
    { kind: "sheet", title: "Words & music" },
    { kind: "propresenter", title: "ProPresenter files & images" },
  ];

  let sb = null;
  let canEdit = false; // songs and Sundays
  let isLeader = false; // the team list too
  let busy = false;
  const data = { members: [], songs: [], files: [], lineup: [], set: [], profiles: [] };

  // The Sunday being shown, as edited so far.
  let shownDate = "";
  let people = []; // { memberId, name, part }
  let songs = []; // { songId, title, key, singerId, singer }
  let savedSunday = "";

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
  const option = (value, label) => {
    const node = el("option", "", label);
    node.value = value;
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
    page.hidden = true;
  };

  const say = (where, message, isError) => {
    const node = byId(`praise-${where}-message`);
    node.textContent = message;
    node.classList.toggle("is-error", Boolean(isError));
  };

  const explain = (error) => {
    if (["PGRST202", "PGRST205", "42P01"].includes(error.code)) {
      return "supabase/009_praise_team.sql needs to be run in Supabase first.";
    }
    if (error.code === "42501" || /row-level security/i.test(error.message || "")) {
      return "You don't have permission to change this.";
    }
    if (error.code === "23505") return "That app account is already used by another team member.";
    return error.message || "Something went wrong. Please try again.";
  };

  // Stops anything else on the page being changed while something is saved. Controls that
  // were already off, such as "move up" on the first row, stay off afterwards.
  const setBusy = (value) => {
    busy = value;
    if (value) {
      page.querySelectorAll("button:enabled, input:enabled, select:enabled, textarea:enabled").forEach((node) => {
        node.disabled = true;
        node.dataset.paused = "1";
      });
    } else {
      page.querySelectorAll("[data-paused]").forEach((node) => {
        node.disabled = false;
        delete node.dataset.paused;
      });
    }
  };

  // Runs one change at a time and shows how it went.
  const run = async (where, working, action) => {
    if (busy) return false;
    setBusy(true);
    say(where, working);
    try {
      const message = await action();
      say(where, message || "");
      return true;
    } catch (error) {
      say(where, explain(error), true);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const check = ({ data: rows, error }) => {
    if (error) throw error;
    return rows;
  };
  // When the database hides a row from someone, a change simply affects nothing.
  const checkChanged = (result) => {
    if (!check(result).length) throw { code: "42501" };
  };

  const addDays = (day, count) => {
    const date = new Date(`${day}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + count);
    return date.toISOString().slice(0, 10);
  };
  const dayText = (day, options) =>
    new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...options });
  const longDay = (day) => dayText(day, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const shortDay = (day) => dayText(day, { month: "short", day: "numeric", year: "numeric" });
  const churchToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const thisSunday = () => {
    const today = churchToday();
    return addDays(today, (7 - new Date(`${today}T12:00:00Z`).getUTCDay()) % 7);
  };
  const byName = (key) => (a, b) => a[key].localeCompare(b[key], undefined, { sensitivity: "base" });

  /* ---------- Loading ---------- */

  const loadSongs = async () => {
    const [songRows, fileRows] = await Promise.all([
      sb.from("praise_songs").select("*"),
      sb.from("praise_song_files").select("*").order("created_at"),
    ]);
    data.songs = check(songRows).sort(byName("title"));
    data.files = check(fileRows);
  };
  const loadMembers = async () => {
    data.members = check(await sb.from("praise_members").select("*")).sort(byName("full_name"));
  };
  const loadSundays = async () => {
    const from = addDays(thisSunday(), -371); // a year, so songs can say when they were last used
    const [lineup, set] = await Promise.all([
      sb.from("praise_lineup").select("*").gte("service_date", from).order("sort_order"),
      sb.from("praise_set_songs").select("*").gte("service_date", from).order("sort_order"),
    ]);
    data.lineup = check(lineup);
    data.set = check(set);
  };

  /* ---------- A Sunday ---------- */

  const sundayText = () => JSON.stringify([people, songs]);
  const hasChanges = () => canEdit && Boolean(shownDate) && sundayText() !== savedSunday;

  const openSunday = (day) => {
    shownDate = day;
    people = data.lineup
      .filter((row) => row.service_date === day)
      .map((row) => ({ memberId: row.member_id, name: row.member_name, part: row.part }));
    songs = data.set
      .filter((row) => row.service_date === day)
      .map((row) => ({ songId: row.song_id, title: row.song_title, key: row.song_key, singerId: row.singer_id || null, singer: row.singer_name || "" }));
    savedSunday = sundayText();
    renderSunday();
  };

  const rowButtons = (list, index, name) => {
    const box = el("div", "praise-row-buttons");
    const move = (label, symbol, to) => {
      const node = button("", symbol, () => {
        [list[index], list[to]] = [list[to], list[index]];
        renderSunday();
      });
      node.setAttribute("aria-label", `Move ${name} ${label}`);
      node.disabled = to < 0 || to >= list.length;
      return node;
    };
    const remove = button("", "✕", () => {
      list.splice(index, 1);
      renderSunday();
    });
    remove.setAttribute("aria-label", `Remove ${name}`);
    box.append(move("up", "↑", index - 1), move("down", "↓", index + 1), remove);
    return box;
  };

  const textInput = (label, value, maxLength, onInput) => {
    const input = el("input");
    input.type = "text";
    input.value = value;
    input.maxLength = maxLength;
    input.placeholder = label;
    input.setAttribute("aria-label", label);
    input.addEventListener("input", () => onInput(input.value));
    return input;
  };

  const personRow = (person, index) => {
    const row = el("div", "form-field praise-row");
    const select = el("select");
    select.setAttribute("aria-label", "Person");
    data.members
      .filter((member) => member.is_active || member.id === person.memberId)
      .forEach((member) => select.appendChild(option(member.id, member.full_name)));
    select.appendChild(option(GUEST, "Guest (type a name)"));
    select.value = person.memberId || GUEST;
    select.addEventListener("change", () => {
      const member = data.members.find((entry) => entry.id === select.value);
      person.memberId = member ? member.id : null;
      person.name = member ? member.full_name : "";
      person.part = member ? member.parts.slice(0, 100) : person.part;
      renderSunday();
    });
    row.append(select, textInput("Part", person.part, 100, (value) => (person.part = value)));
    if (!person.memberId) row.append(textInput("Guest's name", person.name, 100, (value) => (person.name = value)));
    row.append(rowButtons(people, index, person.name || "guest"));
    return row;
  };

  const songRow = (song, index) => {
    const row = el("div", "form-field praise-row");
    const select = el("select");
    select.setAttribute("aria-label", "Song");
    // A song since removed from the library keeps its title on the Sundays that used it.
    if (!song.songId) select.appendChild(option("", song.title));
    data.songs.forEach((entry) => select.appendChild(option(entry.id, entry.title)));
    select.value = song.songId || "";
    select.addEventListener("change", () => {
      const entry = data.songs.find((item) => item.id === select.value);
      if (!entry) return;
      Object.assign(song, { songId: entry.id, title: entry.title, key: entry.song_key });
      renderSunday();
    });
    const singer = el("select");
    singer.className = "praise-singer";
    singer.setAttribute("aria-label", `Who sings ${song.title}`);
    singer.append(
      option("", "Sung by: not chosen"),
      ...data.members
        .filter((member) => member.is_active || member.id === song.singerId)
        .map((member) => option(member.id, `Sung by ${member.full_name}`))
    );
    // Someone since removed from the team list keeps their name on the Sundays they sang.
    if (!song.singerId && song.singer) singer.append(option("former", `Sung by ${song.singer}`));
    singer.value = song.singerId || (song.singer ? "former" : "");
    singer.addEventListener("change", () => {
      if (singer.value === "former") return;
      const member = data.members.find((entry) => entry.id === singer.value);
      song.singerId = member ? member.id : null;
      song.singer = member ? member.full_name : "";
      renderSunday();
    });
    row.append(
      select, textInput("Key", song.key, 20, (value) => (song.key = value)), singer, rowButtons(songs, index, song.title)
    );
    return row;
  };

  const renderSunday = () => {
    const fill = (list, items, editRow, text, empty) => {
      list.replaceChildren(
        ...(items.length ? items : [null]).map((item, index) => {
          const node = el("li", item ? "" : "stats-empty", item ? undefined : empty);
          if (item && canEdit) node.appendChild(editRow(item, index));
          else if (item) node.textContent = text(item);
          return node;
        })
      );
    };
    fill(peopleList, people, personRow, (p) => (p.part ? `${p.name} – ${p.part}` : p.name), "TBD");
    fill(setList, songs, songRow, (s) => `${s.key ? `${s.title} (${s.key})` : s.title}${s.singer ? ` – ${s.singer}` : ""}`, "TBD");
  };

  const addPerson = () => {
    const used = new Set(people.map((person) => person.memberId));
    const next = data.members.find((member) => member.is_active && !used.has(member.id));
    people.push(
      next ? { memberId: next.id, name: next.full_name, part: next.parts.slice(0, 100) } : { memberId: null, name: "", part: "" }
    );
    renderSunday();
  };

  const addSong = () => {
    if (!data.songs.length) {
      say("sunday", "Add a song to the library below first.", true);
      return;
    }
    const used = new Set(songs.map((song) => song.songId));
    const next = data.songs.find((song) => !used.has(song.id)) || data.songs[0];
    songs.push({ songId: next.id, title: next.title, key: next.song_key, singerId: null, singer: "" });
    renderSunday();
  };

  const saveSunday = () =>
    run("sunday", "Saving…", async () => {
      if (people.some((person) => !person.name.trim())) throw new Error("Please type each guest's name, or remove the row.");
      check(
        await sb.rpc("save_praise_sunday", {
          p_date: shownDate,
          p_people: people.map((p) => ({ member_id: p.memberId, member_name: p.name, part: p.part })),
          p_songs: songs.map((s) => ({ song_id: s.songId, song_title: s.title, song_key: s.key, singer_id: s.singerId, singer_name: s.singer })),
        })
      );
      savedSunday = sundayText();
      await loadSundays();
      openSunday(shownDate);
      renderSongs();
      return `Saved for ${longDay(shownDate)}.`;
    });

  /* ---------- Forms for songs and members ---------- */

  let fieldCount = 0;
  const field = (name, label, value, { type = "text", maxLength, rows } = {}) => {
    const box = el("div", "form-field");
    const input = el(rows ? "textarea" : "input");
    if (rows) input.rows = rows;
    else input.type = type;
    fieldCount += 1;
    input.id = `praise-field-${fieldCount}`;
    input.name = name;
    input.value = value || "";
    if (maxLength) input.maxLength = maxLength;
    const text = el("label", "", label);
    text.htmlFor = input.id;
    box.append(text, input);
    return box;
  };
  const checkbox = (name, label, checked) => {
    const box = el("label", "checkbox-label");
    const input = el("input");
    input.type = "checkbox";
    input.name = name;
    input.checked = checked;
    box.append(input, label);
    return box;
  };
  const pair = (...fields) => {
    const row = el("div", "form-row");
    row.append(...fields);
    return row;
  };
  const buildForm = (parts, saveLabel, onSave, onDelete) => {
    const form = el("form", "praise-form");
    form.noValidate = true;
    const buttons = el("div", "praise-form-buttons");
    const save = el("button", "btn btn-primary btn-sm", saveLabel);
    save.type = "submit";
    buttons.append(save);
    if (onDelete) buttons.append(button("btn btn-danger-outline btn-sm", "Delete", onDelete));
    form.append(...parts, buttons);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      onSave(form);
    });
    return form;
  };
  // One can be open at a time, so nothing typed in another is lost when the list is redrawn.
  const item = (group, title, detail) => {
    const node = el("details", "praise-item");
    node.name = group;
    const summary = el("summary", "", title);
    if (detail) summary.appendChild(el("span", "praise-item-detail", detail));
    const body = el("div", "praise-item-body");
    node.append(summary, body);
    return { node, body };
  };

  /* ---------- Songs ---------- */

  const lastUsed = (song) => {
    const today = churchToday();
    const days = data.set
      .filter((row) => row.song_id === song.id && row.service_date <= today)
      .map((row) => row.service_date)
      .sort();
    return days.length ? `Last used ${shortDay(days[days.length - 1])}` : "";
  };

  const songForm = (song) => {
    const parts = [
      field("title", "Title", song && song.title, { maxLength: 200 }),
      pair(
        field("artist", "Artist or writer", song && song.artist, { maxLength: 200 }),
        field("song_key", "Usual key", song && song.song_key, { maxLength: 20 })
      ),
      field("notes", "Notes for the team", song && song.notes, { rows: 3, maxLength: 2000 }),
    ];
    return buildForm(parts, song ? "Save Song" : "Add Song", (form) => saveSong(form, song), song && (() => deleteSong(song)));
  };

  const saveSong = (form, song) =>
    run("songs", "Saving…", async () => {
      const values = Object.fromEntries(
        ["title", "artist", "song_key", "notes"].map((name) => [name, form.elements[name].value.trim()])
      );
      if (!values.title) throw new Error("Please enter the song's title.");
      const id = song ? song.id : crypto.randomUUID();
      if (song) checkChanged(await sb.from("praise_songs").update(values).eq("id", id).select("id"));
      else check(await sb.from("praise_songs").insert({ id, ...values }));
      await loadSongs();
      songs.filter((row) => row.songId === id).forEach((row) => (row.title = values.title));
      if (!song) {
        resetNew("song");
        byId("praise-search").value = ""; // so the new song is not hidden by an old search
      }
      renderSongs(id);
      renderSunday();
      return song ? "Song saved." : "Song added. You can add its files now.";
    });

  const deleteSong = async (song) => {
    if (!window.confirm(`Delete "${song.title}" and its files? Sundays that used it keep the title.`)) return;
    await run("songs", "Deleting…", async () => {
      const paths = data.files.filter((file) => file.song_id === song.id).map((file) => file.storage_path);
      checkChanged(await sb.from("praise_songs").delete().eq("id", song.id).select("id"));
      await files.discard(sb, ...paths);
      songs.filter((row) => row.songId === song.id).forEach((row) => (row.songId = null));
      await loadSongs();
      renderSongs();
      renderSunday();
      return "Song deleted.";
    });
  };

  const renderSongFiles = (song, box) => {
    const refresh = async () => {
      await loadSongs();
      renderSongFiles(song, box);
    };
    box.replaceChildren(
      ...KINDS.map(({ kind, title }) => {
        const section = el("div");
        const list = el("ul", "member-files");
        files.renderList(list, data.files.filter((file) => file.song_id === song.id && file.kind === kind), {
          open: (file) => files.download(sb, file).catch((error) => say("songs", explain(error), true)),
          remove: canEdit ? (file) => deleteSongFile(file, refresh) : null,
        });
        section.append(el("h3", "sunday-subheading", title), list);
        if (canEdit) {
          const upload = field("files", "Upload files (up to 50 MB each)", "", { type: "file" });
          const input = upload.querySelector("input");
          input.multiple = true;
          input.accept = files.accept;
          input.addEventListener("change", () => uploadSongFiles(song, kind, input, refresh));
          section.append(upload, button("btn-link-subtle", "Add a link instead", () => addSongLink(song, kind, refresh)));
        }
        return section;
      })
    );
  };

  const uploadSongFiles = (song, kind, input, refresh) => {
    const chosen = Array.from(input.files);
    if (!chosen.length) return;
    run("songs", "Uploading…", async () => {
      const problems = [];
      for (const [i, file] of chosen.entries()) {
        say("songs", `Uploading ${file.name} (${i + 1} of ${chosen.length})…`);
        try {
          const stored = await files.store(sb, file, `praise/${song.id}`);
          const { error } = await sb.from("praise_song_files").insert({ song_id: song.id, kind, ...stored });
          if (error) {
            await files.discard(sb, stored.storage_path); // do not leave a file nobody can see
            throw error;
          }
        } catch (error) {
          problems.push(`${file.name}: ${explain(error)}`);
        }
      }
      await refresh();
      if (problems.length) throw new Error(problems.join(" "));
      return chosen.length === 1 ? "File added." : `${chosen.length} files added.`;
    });
  };

  const addSongLink = (song, kind, refresh) => {
    const text = window.prompt("Paste a link that starts with https:// (for example, from Google Drive)");
    if (text === null) return;
    const url = files.secureLink(text);
    if (!url) {
      say("songs", "Please paste a full link that starts with https://", true);
      return;
    }
    const title = window.prompt("Name for this link", url.hostname);
    if (title === null) return;
    run("songs", "Saving…", async () => {
      check(
        await sb.from("praise_song_files").insert({
          song_id: song.id, kind, title: title.trim().slice(0, 200) || url.hostname, link: url.href,
        })
      );
      await refresh();
      return "Link added.";
    });
  };

  const deleteSongFile = (file, refresh) => {
    if (!window.confirm(`Delete "${file.title}"? It will be removed for everyone.`)) return;
    run("songs", "Deleting…", async () => {
      checkChanged(await sb.from("praise_song_files").delete().eq("id", file.id).select("id"));
      await files.discard(sb, file.storage_path);
      await refresh();
      return "Deleted.";
    });
  };

  // The songs whose forms hold something that is not saved, with what is on the page for each.
  const unsavedSongs = () => {
    const tidy = (text) => (text || "").replace(/\r\n/g, "\n").trim();
    const unsaved = new Map();
    byId("praise-songs").querySelectorAll("[data-song-id]").forEach((node) => {
      const form = node.querySelector("form");
      const song = data.songs.find((entry) => entry.id === node.dataset.songId);
      if (form && song && ["title", "artist", "song_key", "notes"].some((name) => tidy(form.elements[name].value) !== tidy(song[name]))) {
        unsaved.set(song.id, node);
      }
    });
    return unsaved;
  };

  // Redraws the list, except the songs with unsaved changes, which stay as they are.
  const renderSongs = (openId) => {
    const unsaved = unsavedSongs();
    const words = byId("praise-search").value.trim().toLowerCase();
    const shown = data.songs.filter(
      (song) => unsaved.has(song.id) || `${song.title} ${song.artist}`.toLowerCase().includes(words)
    );
    const box = byId("praise-songs");
    if (!shown.length) {
      box.replaceChildren(el("p", "stats-empty", data.songs.length ? "No songs match." : "No songs yet."));
      return;
    }
    box.replaceChildren(
      ...shown.map((song) => {
        if (unsaved.has(song.id)) return unsaved.get(song.id);
        const details = [song.artist, song.song_key && `Key of ${song.song_key}`, lastUsed(song)].filter(Boolean).join(" • ");
        const { node, body } = item("praise-song", song.title, details);
        node.dataset.songId = song.id;
        const fileBox = el("div", "praise-item-body");
        // Built when first opened, so a long library stays quick.
        const build = () => {
          if (body.childElementCount) return;
          if (canEdit) body.append(songForm(song));
          else if (song.notes) body.append(el("p", "praise-notes", song.notes));
          body.append(fileBox);
          renderSongFiles(song, fileBox);
        };
        node.addEventListener("toggle", () => node.open && build());
        if (song.id === openId) {
          build();
          node.open = true;
        }
        return node;
      })
    );
  };

  /* ---------- Fill In with My AI ---------- */

  // Puts people and songs in the Sunday being edited. Nothing is saved until Save Sunday.
  const fillSunday = () =>
    ai.open({
      subtitle: `Who is on stage and the songs for ${longDay(shownDate)}, from a photo, a document, or something you say.`,
      request: ai.lineupRequest(longDay(shownDate)),
      checkNote: "Check these against the original, and untick any you don't want. They go into the lineup, where you can change them before you save.",
      applyLabel: () => "Put in the Lineup",
      read: (text) => {
        const [entry] = ai.readEntries(text, "lineup");
        if (!entry) return [];
        const active = data.members.filter((member) => member.is_active);
        const personKey = (person) => person.memberId || ai.sameKey(person.name);
        const onStage = new Set(people.map(personKey));
        const found = new Map(); // someone listed twice, such as for vocals and guitar, becomes one row
        ai.objects(entry.people).forEach((given) => {
          const name = ai.oneLine(given.name, 100);
          if (!name) return;
          const part = ai.oneLine(given.part, 100);
          const member = ai.matchPerson(name, active, (person) => person.full_name);
          const person = { memberId: member ? member.id : null, name: member ? member.full_name : name, part };
          const known = found.get(personKey(person));
          if (known) known.part = [known.part, part].filter(Boolean).join(", ").slice(0, 100);
          else found.set(personKey(person), person);
        });
        const rows = Array.from(found, ([key, person]) => {
          const member = active.find((entry) => entry.id === person.memberId);
          if (!person.part && member) person.part = member.parts.slice(0, 100);
          const repeated = onStage.has(key);
          return {
            title: person.name,
            lines: [person.part].filter(Boolean),
            warning: repeated ? "Already in the lineup"
              : member ? "" : "Not matched to one person on the team list, so added as a guest",
            chosen: !repeated,
            values: { person },
          };
        });
        const inSet = new Set(songs.map((song) => ai.sameKey(song.title)));
        ai.objects(entry.songs).forEach((given) => {
          const title = ai.oneLine(given.title, 200);
          if (!title) return;
          const key = ai.sameKey(title);
          const match = data.songs.find((song) => ai.sameKey(song.title) === key);
          const repeated = inSet.has(key);
          inSet.add(key);
          const song = {
            songId: match ? match.id : null,
            title: match ? match.title : title,
            key: ai.oneLine(given.key, 20) || (match ? match.song_key : ""),
            singerId: null,
            singer: "",
          };
          rows.push({
            title: `Song: ${song.title}`,
            lines: [song.key && `Key of ${song.key}`].filter(Boolean),
            warning: repeated ? "Already in the songs"
              : match ? "" : "Not in the song library, so only its title is added",
            chosen: !repeated,
            values: { song },
          });
        });
        return rows;
      },
      apply: async (rows) => {
        rows.forEach(({ person, song }) => (person ? people.push(person) : songs.push(song)));
        renderSunday();
        say("sunday", "Filled in. Check it, then press Save Sunday.");
      },
    });

  const addSongsWithAI = () =>
    ai.open({
      subtitle: "Songs for the library, from a photo, a document, or something you say.",
      request: ai.songRequest(),
      checkNote: "Check these against the original, and untick any you don't want. You can edit a song and add its files afterwards.",
      applyLabel: (count) => `Add ${count} Song${count === 1 ? "" : "s"}`,
      read: (text) => {
        const known = new Set(data.songs.map((song) => ai.sameKey(song.title)));
        return ai.readEntries(text, "songs").flatMap((entry) => {
          const title = ai.oneLine(entry.title, 200);
          if (!title) return [];
          const values = {
            title,
            artist: ai.oneLine(entry.artist, 200),
            song_key: ai.oneLine(entry.key, 20),
            notes: ai.plain(entry.notes, 2000),
          };
          const repeated = known.has(ai.sameKey(title));
          known.add(ai.sameKey(title));
          return [{
            title,
            lines: [values.artist, values.song_key && `Key of ${values.song_key}`, values.notes].filter(Boolean),
            warning: repeated ? "A song with this title is already in the library" : "",
            chosen: !repeated,
            values,
          }];
        });
      },
      apply: async (rows) => {
        // One request, so either all are added or none.
        const { error } = await sb.from("praise_songs").insert(rows);
        if (error) throw new Error(`Nothing was added: ${explain(error)}`);
        say("songs", rows.length === 1 ? "Song added." : `${rows.length} songs added.`);
        try {
          await loadSongs();
          byId("praise-search").value = ""; // so the new songs are not hidden by an old search
          renderSongs();
          renderSunday();
        } catch (e) {
          say("songs", `Added, but the list could not be reloaded: ${explain(e)}`, true);
        }
      },
    });

  /* ---------- Members ---------- */

  const memberForm = (member) => {
    const accounts = el("div", "form-field");
    const select = el("select");
    fieldCount += 1;
    select.id = `praise-field-${fieldCount}`;
    select.name = "profile_id";
    select.appendChild(option("", "None"));
    const taken = new Set(data.members.filter((entry) => entry !== member).map((entry) => entry.profile_id));
    data.profiles
      .filter((profile) => !taken.has(profile.id))
      .forEach((profile) => select.appendChild(option(profile.id, `${profile.full_name || profile.email} (${profile.email})`)));
    const linked = member && member.profile_id;
    // A suspended account is not in the list, but stays linked unless someone changes it.
    if (linked && !data.profiles.some((profile) => profile.id === linked)) {
      select.appendChild(option(linked, `${member.full_name} (account not active)`));
    }
    select.value = linked || "";
    const label = el("label", "", "App account (lets them open team pages and get reminders)");
    label.htmlFor = select.id;
    accounts.append(label, select);

    const checks = el("div", "form-checks");
    checks.append(
      checkbox("can_edit", "Can change songs and Sunday lineups", Boolean(member && member.can_edit)),
      checkbox("is_active", "On the team now", member ? member.is_active : true)
    );
    const parts = [
      pair(
        field("full_name", "Name", member && member.full_name, { maxLength: 100 }),
        field("parts", "Sings or plays", member && member.parts, { maxLength: 200 })
      ),
      pair(
        field("phone", "Phone", member && member.phone, { type: "tel", maxLength: 40 }),
        field("email", "Email", member && member.email, { type: "email", maxLength: 200 })
      ),
      accounts,
      checks,
    ];
    const form = buildForm(
      parts, member ? "Save Member" : "Add Member", (node) => saveMember(node, member), member && (() => deleteMember(member))
    );
    select.addEventListener("change", () => {
      const profile = data.profiles.find((entry) => entry.id === select.value);
      if (!profile) return;
      if (!form.elements.full_name.value) form.elements.full_name.value = profile.full_name || "";
      if (!form.elements.email.value) form.elements.email.value = profile.email;
    });
    return form;
  };

  const saveMember = (form, member) =>
    run("members", "Saving…", async () => {
      const values = Object.fromEntries(
        ["full_name", "parts", "phone", "email"].map((name) => [name, form.elements[name].value.trim()])
      );
      if (!values.full_name) throw new Error("Please enter a name.");
      values.profile_id = form.elements.profile_id.value || null;
      values.can_edit = form.elements.can_edit.checked;
      values.is_active = form.elements.is_active.checked;
      if (values.can_edit && !values.profile_id) throw new Error("Choose their app account first, so they can sign in to make changes.");
      if (member) checkChanged(await sb.from("praise_members").update(values).eq("id", member.id).select("id"));
      else check(await sb.from("praise_members").insert(values));
      await loadMembers();
      if (member) people.filter((row) => row.memberId === member.id).forEach((row) => (row.name = values.full_name));
      if (member) songs.filter((row) => row.singerId === member.id).forEach((row) => (row.singer = values.full_name));
      if (!member) resetNew("member");
      renderMembers();
      renderSunday();
      return member ? "Saved." : "Member added.";
    });

  const deleteMember = async (member) => {
    if (!window.confirm(`Remove ${member.full_name} from the praise team list? Sundays they served keep their name.`)) return;
    await run("members", "Deleting…", async () => {
      checkChanged(await sb.from("praise_members").delete().eq("id", member.id).select("id"));
      people.filter((row) => row.memberId === member.id).forEach((row) => (row.memberId = null));
      songs.filter((row) => row.singerId === member.id).forEach((row) => (row.singerId = null));
      await loadMembers();
      renderMembers();
      renderSunday();
      return "Removed.";
    });
  };

  const renderMembers = () => {
    const box = byId("praise-members");
    if (!data.members.length) {
      box.replaceChildren(el("p", "stats-empty", "No team members yet."));
      return;
    }
    box.replaceChildren(
      ...data.members.map((member) => {
        const details = [member.parts, member.can_edit && "Editor", !member.is_active && "Not on the team now"]
          .filter(Boolean).join(" • ");
        const { node, body } = item("praise-member", member.full_name, details);
        const contacts = [
          member.phone && ["tel:", member.phone, member.phone.replace(/[^\d+]/g, "")],
          member.email && ["mailto:", member.email, encodeURIComponent(member.email).replace(/%40/g, "@")],
        ].filter(Boolean);
        contacts.forEach(([scheme, text, address]) => {
          const link = el("a", "text-link", text);
          link.href = scheme + address;
          body.append(link);
        });
        if (isLeader) body.append(memberForm(member));
        else if (!contacts.length) body.append(el("p", "stats-empty", "No contact details."));
        return node;
      })
    );
  };

  /* ---------- Start ---------- */

  const resetNew = (what) => {
    const node = byId(`praise-new-${what}`);
    node.open = false;
    node.querySelector(".praise-item-body").replaceChildren(what === "song" ? songForm(null) : memberForm(null));
  };

  const init = async () => {
    if (!window.supabase || !config.supabaseUrl) {
      showStatus("The Worship page is not available right now.");
      return;
    }
    sb = window.supabase.createClient(config.supabaseUrl.trim(), config.supabaseAnonKey.trim());
    const { data: session } = await sb.auth.getSession();
    if (!session || !session.session) {
      showStatus("Please sign in to open the Worship page.", true);
      return;
    }
    const [team, editor, profile] = await Promise.all([
      sb.rpc("is_praise_team"),
      sb.rpc("can_edit_praise"),
      sb.from("profiles").select("role, status").eq("id", session.session.user.id).maybeSingle(),
    ]);
    if (check(team) !== true) {
      showStatus("This page is for the praise team. Ask a leader to add your account to the team.");
      return;
    }
    canEdit = check(editor) === true;
    const { role } = check(profile) || {};
    isLeader = role === "leader" || role === "admin";

    await Promise.all([loadSongs(), loadMembers(), loadSundays()]);
    if (isLeader) {
      data.profiles = check(await sb.from("profiles").select("id, full_name, email").eq("status", "approved")).sort(
        (a, b) => (a.full_name || a.email).localeCompare(b.full_name || b.email)
      );
    }

    const first = thisSunday();
    for (let week = -WEEKS_BACK; week <= WEEKS_AHEAD; week += 1) {
      const day = addDays(first, week * 7);
      dateSelect.appendChild(option(day, week === 0 ? `This Sunday, ${longDay(day).replace("Sunday, ", "")}` : longDay(day)));
    }
    dateSelect.value = first;
    openSunday(first);
    renderSongs();
    renderMembers();

    ["praise-add-person", "praise-add-song", "praise-save", "praise-new-song", "praise-ai-row", "praise-songs-ai-row"].forEach((id) => {
      byId(id).hidden = !canEdit;
    });
    byId("praise-new-member").hidden = !isLeader;
    if (canEdit) resetNew("song");
    if (isLeader) resetNew("member");
    status.hidden = true;
    page.hidden = false;

    byId("praise-add-person").addEventListener("click", addPerson);
    byId("praise-add-song").addEventListener("click", addSong);
    byId("praise-ai").addEventListener("click", fillSunday);
    byId("praise-songs-ai").addEventListener("click", addSongsWithAI);
    byId("praise-save").addEventListener("click", saveSunday);
    byId("praise-search").addEventListener("input", () => renderSongs());
    dateSelect.addEventListener("change", () => {
      if (hasChanges() && !window.confirm("This Sunday has changes that are not saved. Leave them behind?")) {
        dateSelect.value = shownDate;
        return;
      }
      say("sunday", "");
      openSunday(dateSelect.value);
    });
    window.addEventListener("beforeunload", (event) => {
      if (busy || hasChanges()) event.preventDefault();
    });
  };

  init().catch((error) => showStatus(`The Worship page could not be loaded. ${explain(error)}`));
})();
