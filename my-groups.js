/* ==========================================================================
   Living Way — My Small Groups (my-groups.html)
   A group's meetings, study materials and members, for the people in it.
   Group leaders, and church leaders and Pastors, can change the meetings and
   materials; church leaders and Pastors also create groups inside a ministry
   (supabase/013_groups_in_ministries.sql), add members and choose group leaders. The iPhone app edits
   the same rows (SupabaseService+Groups.swift there). Tables and rules are in
   supabase/011_small_groups.sql; hiding buttons here is only a convenience.
   Times are church time (Pacific), wherever the visitor is.
   ========================================================================== */

(() => {
  "use strict";

  const config = window.LIVING_WAY_AUTH_CONFIG || {};
  const files = window.LivingWayFiles; // member-files.js
  const ai = window.LivingWayAI; // ai-fill.js
  const byId = (id) => document.getElementById(id);
  const status = byId("group-status");
  const page = byId("group-page");
  if (!status || !page) return;

  const ZONE = "America/Los_Angeles";
  const groupSelect = byId("group-select");
  const form = byId("meeting-form");
  const FIELDS = ["date", "title", "start", "end", "location", "notes"];

  let sb = null;
  let userId = "";
  let isAdmin = false;
  let isChurchLeader = false;
  let busy = false;
  let allGroups = []; // everyone may see their names
  let groups = []; // the ones this person may open
  let myIds = new Set();
  let shown = null; // the group on the page
  let canManage = false;
  let meetings = [];
  let editing = null; // the meeting in the form, or null when adding
  let savedForm = "";
  let renaming = false; // the group form changes the group on the page, rather than creating one
  let addable = []; // people who are not in the group yet
  const picked = new Set();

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

  const say = (id, message, isError) => {
    const node = byId(id);
    node.textContent = message;
    node.classList.toggle("is-error", Boolean(isError));
  };

  const explain = (error) => {
    if (["PGRST202", "PGRST205", "42P01"].includes(error.code)) {
      return "supabase/011_small_groups.sql needs to be run in Supabase first.";
    }
    if (error.code === "42501" || /row-level security/i.test(error.message || "")) {
      return "You don't have permission to change this.";
    }
    if (error.code === "23505") return "There is already a group with that name. Please choose another.";
    if (/parent_id/.test(error.message || "")) return "supabase/013_groups_in_ministries.sql needs to be run in Supabase first.";
    return error.message || "Something went wrong. Please try again.";
  };

  const check = ({ data, error }) => {
    if (error) throw error;
    return data;
  };
  // When the database hides a row from someone, a change simply affects nothing.
  const checkChanged = (result) => {
    if (!check(result).length) throw { code: "42501" };
  };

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
  // Runs one change at a time and shows how it went. `action` returns the message to show.
  const run = async (messageId, action) => {
    if (busy) return;
    setBusy(true);
    try {
      say(messageId, (await action()) || "");
    } catch (error) {
      say(messageId, explain(error), true);
    }
    setBusy(false);
  };

  /* ---------- Church time ---------- */

  const zoneFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const toChurchTime = (date) => {
    const part = Object.fromEntries(zoneFormat.formatToParts(date).map((p) => [p.type, p.value]));
    return { day: `${part.year}-${part.month}-${part.day}`, time: `${part.hour}:${part.minute}` };
  };
  const asUtc = (day, time) => Date.parse(`${day}T${time}:00Z`);
  const fromChurchTime = (day, time) => {
    const wanted = asUtc(day, time);
    let guess = wanted;
    for (let i = 0; i < 2; i += 1) {
      const seen = toChurchTime(new Date(guess));
      guess += wanted - asUtc(seen.day, seen.time);
    }
    return new Date(guess).toISOString();
  };
  const addDays = (day, count) => {
    const date = new Date(`${day}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + count);
    return date.toISOString().slice(0, 10);
  };
  const clock = (value) => new Date(value).toLocaleTimeString("en-US", { timeZone: ZONE, hour: "numeric", minute: "2-digit" });
  const whenText = (meeting) => {
    const day = new Date(meeting.starts_at).toLocaleDateString("en-US", {
      timeZone: ZONE, weekday: "long", month: "long", day: "numeric",
    });
    return `${day}, ${clock(meeting.starts_at)}${meeting.ends_at ? ` – ${clock(meeting.ends_at)}` : ""}`;
  };

  /* ---------- Meetings ---------- */

  const readForm = () => Object.fromEntries(FIELDS.map((name) => [name, form.elements[name].value.trim()]));
  const hasChanges = () => canManage && JSON.stringify(readForm()) !== savedForm;

  const editMeeting = (meeting) => {
    editing = meeting;
    const start = meeting && toChurchTime(new Date(meeting.starts_at));
    const values = meeting
      ? {
          date: start.day, start: start.time, end: meeting.ends_at ? toChurchTime(new Date(meeting.ends_at)).time : "",
          title: meeting.title, location: meeting.location, notes: meeting.notes,
        }
      : {};
    FIELDS.forEach((name) => {
      form.elements[name].value = values[name] || "";
    });
    form.elements.repeat.value = "0";
    form.elements.count.disabled = true;
    delete form.elements.count.dataset.paused; // stays off when saving finishes
    byId("meeting-repeat-row").hidden = Boolean(meeting);
    byId("meeting-form-heading").textContent = meeting ? "Edit this meeting" : "Add a meeting";
    byId("meeting-save").textContent = meeting ? "Save" : "Add";
    byId("meeting-cancel").hidden = !meeting;
    savedForm = JSON.stringify(readForm());
  };

  const saveMeeting = (event) => {
    event.preventDefault();
    run("meeting-message", async () => {
      const input = readForm();
      if (!input.date || !input.start) throw new Error("Please choose the date and start time.");
      if (input.end && input.end <= input.start) throw new Error("The end time must be after the start time.");
      const row = (day) => ({
        title: input.title,
        location: input.location,
        notes: input.notes,
        starts_at: fromChurchTime(day, input.start),
        ends_at: input.end ? fromChurchTime(day, input.end) : null,
      });
      let message = "Saved.";
      if (editing) {
        checkChanged(await sb.from("group_meetings").update(row(input.date)).eq("id", editing.id).select("id"));
      } else {
        const weeks = Number(form.elements.repeat.value);
        const count = weeks ? Number(form.elements.count.value) : 1;
        if (!Number.isInteger(count) || count < 1 || count > 26) throw new Error("Please choose between 2 and 26 meetings.");
        const series = count > 1 ? crypto.randomUUID() : null;
        const rows = Array.from({ length: count }, (_, i) => ({
          group_id: shown.id, series_id: series, ...row(addDays(input.date, i * weeks * 7)),
        }));
        check(await sb.from("group_meetings").insert(rows));
        message = count > 1 ? `${count} meetings added.` : "Meeting added.";
      }
      editMeeting(null);
      await loadMeetings();
      return message;
    });
  };

  const deleteMeetings = (meeting, andLater) => {
    const question = andLater ? "Delete this meeting and the later ones added with it?" : "Delete this meeting?";
    if (busy || !window.confirm(`${question}\n${whenText(meeting)}`)) return;
    run("meeting-message", async () => {
      const request = sb.from("group_meetings").delete();
      const narrowed = andLater
        ? request.eq("series_id", meeting.series_id).gte("starts_at", meeting.starts_at)
        : request.eq("id", meeting.id);
      checkChanged(await narrowed.select("id"));
      if (editing) editMeeting(null);
      await loadMeetings();
      return "Deleted.";
    });
  };

  const loadMeetings = async () => {
    const today = fromChurchTime(toChurchTime(new Date()).day, "00:00");
    meetings = check(
      await sb.from("group_meetings").select("*").eq("group_id", shown.id).gte("starts_at", today).order("starts_at")
    );
    const list = byId("group-meetings");
    if (!meetings.length) {
      list.replaceChildren(el("li", "stats-empty", "No meetings scheduled yet."));
      return;
    }
    list.replaceChildren(
      ...meetings.map((meeting) => {
        const row = el("li");
        const text = el("div");
        text.append(el("strong", "", whenText(meeting)));
        if (meeting.title) text.append(el("div", "", meeting.title));
        if (meeting.location) text.append(el("div", "member-file-detail", meeting.location));
        if (meeting.notes) text.append(el("p", "praise-notes", meeting.notes));
        row.append(text);
        if (canManage) {
          const buttons = el("div", "praise-form-buttons");
          buttons.append(
            button("btn btn-outline-primary btn-sm", "Edit", () => {
              if (hasChanges() && !window.confirm("Leave what you typed below behind?")) return;
              editMeeting(meeting);
              form.elements.date.focus();
            }),
            button("btn btn-danger-outline btn-sm", "Delete", () => deleteMeetings(meeting, false))
          );
          const later = meetings.some((other) => other.series_id && other.series_id === meeting.series_id && other.starts_at > meeting.starts_at);
          if (later) {
            buttons.append(button("btn btn-danger-outline btn-sm", "Delete This and Later", () => deleteMeetings(meeting, true)));
          }
          row.append(buttons);
        }
        return row;
      })
    );
  };

  // Adds meetings read by the person's own AI. Checked in the window before anything is saved.
  const fillMeetings = () => {
    const group = shown;
    const today = toChurchTime(new Date()).day;
    ai.open({
      subtitle: `Meetings for ${group.name}, from a photo, a document, or something you say.`,
      request: ai.meetingRequest(group.name, today),
      checkNote: "Check the dates and times against the original, and untick any you don't want. You can edit a meeting after it is added.",
      applyLabel: (count) => `Add ${count} Meeting${count === 1 ? "" : "s"}`,
      read: (text) => {
        const known = new Set(meetings.map((meeting) => Date.parse(meeting.starts_at)));
        return ai.readEntries(text, "meetings").flatMap((entry) => {
          const day = ai.day(entry.date);
          if (!day) return [];
          const given = ai.time(entry.start_time);
          const start = given || "19:00";
          const end = ai.time(entry.end_time);
          const values = {
            group_id: group.id,
            title: ai.oneLine(entry.title, 200),
            location: ai.oneLine(entry.place, 300),
            notes: ai.plain(entry.notes, 3000),
            starts_at: fromChurchTime(day, start),
            ends_at: end > start ? fromChurchTime(day, end) : null,
          };
          const repeated = known.has(Date.parse(values.starts_at));
          known.add(Date.parse(values.starts_at));
          const warning = repeated ? "There is already a meeting at this time"
            : day < today ? "This date has passed"
            : given ? "" : "No start time was given. 7:00 PM is only a placeholder";
          return [{
            title: `${whenText(values)}${day.slice(0, 4) === today.slice(0, 4) ? "" : ` (${day.slice(0, 4)})`}`,
            lines: [values.title, values.location, values.notes].filter(Boolean),
            warning,
            chosen: !warning,
            values,
          }];
        });
      },
      apply: async (rows) => {
        // One request, so either all are added or none.
        const { error } = await sb.from("group_meetings").insert(rows);
        if (error) throw new Error(`Nothing was added: ${explain(error)}`);
        say("meeting-message", rows.length === 1 ? "Meeting added." : `${rows.length} meetings added.`);
        await loadMeetings().catch((e) =>
          say("meeting-message", `Added, but the list could not be reloaded: ${explain(e)}`, true)
        );
      },
    });
  };

  /* ---------- Study materials ---------- */

  const loadFiles = async () => {
    const [stored, posted] = await Promise.all([
      sb.from("group_files").select("*").eq("group_id", shown.id).order("created_at"),
      sb.from("resources").select("*").eq("group_id", shown.id).order("created_at"),
    ]);
    const list = byId("group-files");
    files.renderList(list, check(stored), {
      open: (file) => files.download(sb, file).catch((error) => say("files-message", explain(error), true)),
      remove: canManage ? deleteFile : null,
    });
    // Links added in the Members Portal are changed there.
    const links = check(posted).filter((resource) => files.secureLink(resource.url || ""));
    if (links.length && !check(stored).length) list.replaceChildren();
    links.forEach((resource) => {
      const row = el("li");
      const name = el("div", "member-file-name");
      const link = el("a", "text-link", resource.title);
      link.href = files.secureLink(resource.url).href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      name.append(link, el("span", "member-file-detail", resource.description || "From the Members Portal"));
      row.append(name);
      list.append(row);
    });
  };

  const uploadFiles = () => {
    const input = byId("group-upload");
    const chosen = Array.from(input.files);
    if (!chosen.length) return;
    run("files-message", async () => {
      const problems = [];
      for (const [i, file] of chosen.entries()) {
        say("files-message", `Uploading ${file.name} (${i + 1} of ${chosen.length})…`);
        try {
          const stored = await files.store(sb, file, `groups/${shown.id}`);
          const { error } = await sb.from("group_files").insert({ group_id: shown.id, ...stored });
          if (error) {
            await files.discard(sb, stored.storage_path); // do not leave a file nobody can see
            throw error;
          }
        } catch (error) {
          problems.push(`${file.name}: ${explain(error)}`);
        }
      }
      input.value = "";
      await loadFiles();
      if (problems.length) throw new Error(problems.join(" "));
      return chosen.length === 1 ? "File added." : `${chosen.length} files added.`;
    });
  };

  const addLink = (event) => {
    event.preventDefault();
    run("files-message", async () => {
      const url = files.secureLink(byId("group-link-url").value);
      if (!url) throw new Error("Please paste a full link that starts with https://");
      check(
        await sb.from("group_files").insert({
          group_id: shown.id, title: byId("group-link-title").value.trim() || url.hostname, link: url.href,
        })
      );
      byId("group-link-form").reset();
      await loadFiles();
      return "Link added.";
    });
  };

  const deleteFile = (file) => {
    if (busy || !window.confirm(`Delete "${file.title}"? It will be removed for everyone in the group.`)) return;
    run("files-message", async () => {
      checkChanged(await sb.from("group_files").delete().eq("id", file.id).select("id"));
      await files.discard(sb, file.storage_path);
      await loadFiles();
      return "Deleted.";
    });
  };

  /* ---------- Members ---------- */

  const nameOf = (person) => person.full_name || person.email;

  const updateMemberSave = () => {
    byId("member-save").textContent = picked.size > 1 ? `Add ${picked.size} Members` : "Add Member";
    byId("member-save").disabled = !picked.size;
  };

  const renderChoices = () => {
    const words = byId("member-search").value.trim().toLowerCase();
    const matches = addable.filter((person) => `${nameOf(person)} ${person.email}`.toLowerCase().includes(words));
    byId("member-choices").replaceChildren(
      ...(matches.length
        ? matches.map((person) => {
            const row = el("li");
            const label = el("label", "checkbox-label");
            const box = el("input");
            box.type = "checkbox";
            box.checked = picked.has(person.id);
            box.addEventListener("change", () => {
              if (box.checked) picked.add(person.id);
              else picked.delete(person.id);
              updateMemberSave();
            });
            label.append(box, el("span", "", person.full_name ? `${person.full_name} (${person.email})` : person.email));
            row.append(label);
            return row;
          })
        : [el("li", "stats-empty", addable.length ? "No one matches." : "Everyone with an account is already in this group.")])
    );
    updateMemberSave();
  };

  const showMemberForm = (visible) => {
    picked.clear();
    byId("member-search").value = "";
    byId("member-form").hidden = !visible;
    byId("member-add-row").hidden = visible || !isChurchLeader;
    renderChoices();
    if (visible) byId("member-search").focus();
  };

  const addMembers = (event) => {
    event.preventDefault();
    const ids = addable.map((person) => person.id).filter((id) => picked.has(id));
    if (!ids.length) return;
    run("members-message", async () => {
      // Someone added elsewhere since this page loaded is simply left as they are.
      check(
        await sb
          .from("group_members")
          .upsert(ids.map((id) => ({ group_id: shown.id, user_id: id })), { onConflict: "group_id,user_id", ignoreDuplicates: true })
      );
      showMemberForm(false);
      await loadMembers();
      return ids.length === 1 ? "Member added." : `${ids.length} members added.`;
    });
  };

  const removeMember = (person, isLeader) => {
    if (busy || !window.confirm(`Remove ${nameOf(person)} from ${shown.name}?`)) return;
    run("members-message", async () => {
      // First, so that adding them back later does not make them a leader again unnoticed.
      if (isLeader) check(await sb.from("group_leaders").delete().eq("group_id", shown.id).eq("user_id", person.id).select("user_id"));
      checkChanged(await sb.from("group_members").delete().eq("group_id", shown.id).eq("user_id", person.id).select("user_id"));
      await loadMembers();
      return `${nameOf(person)} was removed from the group.`;
    });
  };

  const loadMembers = async () => {
    const [memberships, leaders, profiles] = await Promise.all([
      sb.from("group_members").select("*").eq("group_id", shown.id),
      sb.from("group_leaders").select("*").eq("group_id", shown.id),
      sb.from("profiles").select("*").eq("status", "approved"),
    ]);
    const inGroup = new Set(check(memberships).map((row) => row.user_id));
    const leaderIds = new Set(check(leaders).map((row) => row.user_id));
    const people = check(profiles)
      .filter((profile) => inGroup.has(profile.id))
      .sort((a, b) => leaderIds.has(b.id) - leaderIds.has(a.id) || (a.full_name || a.email).localeCompare(b.full_name || b.email));
    addable = profiles.data
      .filter((profile) => !inGroup.has(profile.id))
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    renderChoices();
    const list = byId("group-members");
    if (!people.length) {
      list.replaceChildren(el("li", "stats-empty", "No members yet."));
      return;
    }
    list.replaceChildren(
      ...people.map((person) => {
        const row = el("li");
        const text = el("div");
        const isLeader = leaderIds.has(person.id);
        text.append(el("strong", "", person.full_name || person.email));
        if (isLeader) text.append(el("div", "member-file-detail", "Group leader"));
        [
          ["mailto:", person.email, encodeURIComponent(person.email || "").replace(/%40/g, "@")],
          ["tel:", person.phone, (person.phone || "").replace(/[^\d+]/g, "")],
        ].forEach(([scheme, label, address]) => {
          if (!address) return;
          const link = el("a", "text-link", label);
          link.href = scheme + address;
          text.append(link);
        });
        row.append(text);
        if (isChurchLeader) {
          const buttons = el("div", "praise-form-buttons");
          buttons.append(
            button("btn btn-outline-primary btn-sm", isLeader ? "Remove as Group Leader" : "Make Group Leader", () => setLeader(person, !isLeader)),
            button("btn btn-danger-outline btn-sm", "Remove", () => removeMember(person, isLeader))
          );
          row.append(buttons);
        }
        return row;
      })
    );
  };

  const setLeader = (person, lead) =>
    run("members-message", async () => {
      const table = sb.from("group_leaders");
      if (lead) check(await table.insert({ group_id: shown.id, user_id: person.id }));
      else checkChanged(await table.delete().eq("group_id", shown.id).eq("user_id", person.id).select("user_id"));
      await loadMembers();
      const name = person.full_name || person.email;
      return lead ? `${name} can now add meetings and study materials.` : `${name} is no longer a group leader.`;
    });

  /* ---------- Groups inside a ministry ---------- */

  const parentOf = (group) => allGroups.find((other) => other.id === group.parent_id);
  // "Small Groups › Dublin"
  const labelOf = (group) => (parentOf(group) ? `${parentOf(group).name} › ${group.name}` : group.name);

  const loadGroups = async () => {
    const [all, mine] = await Promise.all([
      sb.from("groups").select("*").order("name"),
      sb.from("group_members").select("*").eq("user_id", userId),
    ]);
    allGroups = check(all);
    allGroups.sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
    myIds = new Set(check(mine).map((row) => row.group_id));
    groups = allGroups.filter((group) => isChurchLeader || myIds.has(group.id));
    groupSelect.replaceChildren(
      ...groups.map((group) => {
        const option = el("option", "", labelOf(group));
        option.value = group.id;
        return option;
      })
    );
  };

  const showGroupForm = (visible, rename = false) => {
    renaming = rename;
    byId("group-form").hidden = !visible;
    byId("group-form-name").value = rename ? shown.name : "";
    byId("group-form-description").value = rename ? shown.description : "";
    byId("group-form-heading").textContent = rename ? "Edit this group" : `Create a group in ${shown.name}`;
    byId("group-form-save").textContent = rename ? "Save" : "Create Group";
    say("group-form-message", "");
    if (visible) byId("group-form-name").focus();
  };

  const renderChildren = () => {
    const isMinistry = !shown.parent_id;
    const children = allGroups.filter((group) => group.parent_id === shown.id);
    byId("group-tools").hidden = !isChurchLeader || isMinistry;
    byId("group-children-card").hidden = !isMinistry || (!children.length && !isChurchLeader);
    byId("group-create-row").hidden = !isChurchLeader;
    byId("group-children-heading").textContent = `Groups in ${shown.name}`;
    byId("group-children").replaceChildren(
      ...(children.length
        ? children.map((group) => {
            const row = el("li");
            const text = el("div");
            text.append(el("strong", "", group.name));
            if (group.description) text.append(el("div", "member-file-detail", group.description));
            row.append(text);
            if (groups.includes(group)) {
              row.append(
                button("btn btn-outline-primary btn-sm", "Open", () => {
                  groupSelect.value = group.id;
                  changeGroup();
                })
              );
            }
            return row;
          })
        : [el("li", "stats-empty", "No groups yet.")])
    );
  };

  // Reads the groups again and opens one of them.
  const reopen = async (id) => {
    await loadGroups();
    const group = groups.find((other) => other.id === id) || groups[0];
    groupSelect.value = group.id;
    await openGroup(group);
  };

  const saveGroup = (event) => {
    event.preventDefault();
    if (hasChanges() && !window.confirm("You have a meeting that is not saved. Leave it behind?")) return;
    const name = byId("group-form-name").value.trim();
    const description = byId("group-form-description").value.trim();
    run("group-form-message", async () => {
      if (!name) throw new Error("Please type the group's name.");
      let id = shown.id;
      if (renaming) {
        checkChanged(await sb.from("groups").update({ name, description }).eq("id", id).select("id"));
      } else {
        const parent = shown.id;
        id = crypto.randomUUID();
        check(await sb.from("groups").insert({ id, name, description, parent_id: parent }));
      }
      const message = renaming ? "Saved." : `${name} was created. Add its members below.`;
      await reopen(id);
      say("group-message", message);
      return "";
    });
  };

  const deleteGroup = () => {
    const group = shown;
    if (busy || !window.confirm(
      `Delete ${group.name}? Its member list, meetings, study materials and Members Portal resources are deleted too. The people keep their accounts. This cannot be undone.`
    )) return;
    run("group-message", async () => {
      const stored = check(await sb.from("group_files").select("*").eq("group_id", group.id));
      // Files first: once the group is gone, storage no longer knows who may delete them.
      await files.discard(sb, ...stored.map((file) => file.storage_path));
      checkChanged(await sb.from("groups").delete().eq("id", group.id).select("id"));
      await reopen(group.parent_id);
      return `${group.name} was deleted.`;
    });
  };

  /* ---------- Start ---------- */

  const openGroup = async (group) => {
    shown = group;
    canManage = isChurchLeader || check(await sb.rpc("can_manage_group", { target_group_id: group.id })) === true;
    byId("group-description").textContent = group.description;
    form.hidden = !canManage;
    byId("meeting-ai-row").hidden = !canManage;
    byId("group-files-edit").hidden = !canManage;
    byId("group-members-note").hidden = !isChurchLeader;
    renderChildren();
    showGroupForm(false);
    showMemberForm(false);
    ["group-message", "meeting-message", "files-message", "members-message"].forEach((id) => say(id, ""));
    editMeeting(null);
    await Promise.all([loadMeetings(), loadFiles(), loadMembers()]);
  };

  const changeGroup = async () => {
    if (hasChanges() && !window.confirm("You have a meeting that is not saved. Leave it behind?")) {
      groupSelect.value = shown.id;
      return;
    }
    setBusy(true);
    try {
      await openGroup(groups.find((group) => group.id === groupSelect.value));
    } catch (error) {
      say("meeting-message", explain(error), true);
    }
    setBusy(false);
  };

  const init = async () => {
    if (!window.supabase || !config.supabaseUrl) {
      showStatus("Small groups are not available right now.");
      return;
    }
    sb = window.supabase.createClient(config.supabaseUrl.trim(), config.supabaseAnonKey.trim());
    const { data } = await sb.auth.getSession();
    if (!data || !data.session) {
      showStatus("Please sign in to see your small groups.", true);
      return;
    }
    userId = data.session.user.id;
    const profile = check(await sb.from("profiles").select("role, status").eq("id", userId).maybeSingle()) || {};
    if (profile.status !== "approved") {
      showStatus("Your account is waiting for approval.");
      return;
    }
    isAdmin = profile.role === "admin";
    isChurchLeader = isAdmin || profile.role === "leader";

    await loadGroups();
    if (!groups.length) {
      showStatus("You are not in a small group yet. Ask Pastor Paul or a leader to add you.");
      return;
    }
    const first = groups.find((group) => myIds.has(group.id)) || groups[0];
    groupSelect.value = first.id;
    await openGroup(first);
    status.hidden = true;
    page.hidden = false;

    groupSelect.addEventListener("change", changeGroup);
    byId("group-create").addEventListener("click", () => showGroupForm(true));
    byId("group-rename").addEventListener("click", () => showGroupForm(true, true));
    byId("group-delete").addEventListener("click", deleteGroup);
    byId("group-form").addEventListener("submit", saveGroup);
    byId("group-form-cancel").addEventListener("click", () => showGroupForm(false));
    byId("member-add").addEventListener("click", () => showMemberForm(true));
    byId("member-search").addEventListener("input", renderChoices);
    byId("member-form").addEventListener("submit", addMembers);
    byId("member-cancel").addEventListener("click", () => showMemberForm(false));
    form.addEventListener("submit", saveMeeting);
    byId("meeting-ai").addEventListener("click", fillMeetings);
    byId("meeting-cancel").addEventListener("click", () => editMeeting(null));
    form.elements.repeat.addEventListener("change", () => {
      form.elements.count.disabled = form.elements.repeat.value === "0";
    });
    byId("group-upload").accept = files.accept;
    byId("group-upload").addEventListener("change", uploadFiles);
    byId("group-link-form").addEventListener("submit", addLink);
    window.addEventListener("beforeunload", (event) => {
      if (busy || hasChanges()) event.preventDefault();
    });
  };

  init().catch((error) => showStatus(`Small groups could not be loaded. ${explain(error)}`));
})();
