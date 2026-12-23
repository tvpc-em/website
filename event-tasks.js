/* ==========================================================================
   Living Way — the task list on an event's page (event.html)
   Approved members see it. Leaders and Pastors add, edit and delete tasks; the
   people a task is assigned to can change its status and note. One of them leads it. The iPhone app
   edits the same rows (SupabaseService+Tasks.swift there). The table and rules
   are in supabase/012_event_tasks.sql; hiding buttons here is only a
   convenience. events.js calls mount() for signed-in members.
   ========================================================================== */

(() => {
  "use strict";

  const STATUSES = { tbd: "TBD", ongoing: "Ongoing", done: "Done" }; // same as the CHECK in the table

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (className, label, onClick) => {
    const node = el("button", className, label);
    node.type = "button";
    if (onClick) node.addEventListener("click", onClick);
    return node;
  };
  const explain = (error) => {
    if (["PGRST202", "PGRST205", "42P01"].includes(error.code)) {
      return "supabase/012_event_tasks.sql needs to be run in Supabase first.";
    }
    if (error.code === "42501" || /row-level security/i.test(error.message || "")) {
      return "You don't have permission to change this.";
    }
    return error.message || "Something went wrong. Please try again.";
  };
  const check = ({ data, error }) => {
    if (error) throw error;
    return data;
  };

  // options: { sb, eventId, userId, canManage, today }
  const mount = async (box, { sb, eventId, userId, canManage, today }) => {
    let tasks = [];
    let people = [];
    let busy = false;
    let openTask = null; // the task in the form, or null for a new one
    let formHasChanges = () => false;

    const heading = el("h2", "event-subheading", "Task list");
    const summary = el("p", "stats-note");
    const listBox = el("div");
    const formBox = el("div");
    const message = el("p", "sunday-message");
    message.setAttribute("role", "status");
    box.replaceChildren(heading, summary, listBox, formBox, message);

    const say = (text, isError) => {
      message.textContent = text;
      message.classList.toggle("is-error", Boolean(isError));
    };
    const nameOf = (person) => person.full_name || person.email;
    const nameIn = (assigned) => {
      const person = people.find((entry) => entry.id === assigned.member_id);
      return person ? nameOf(person) : assigned.person_name;
    };
    const isMine = (task) => task.people.some((assigned) => assigned.member_id === userId);
    // The lead first, one person to a line.
    const assignedList = (task) => {
      if (!task.people.length) return "Not assigned";
      const box = el("div");
      task.people.forEach((assigned) => {
        const line = el("div", assigned.is_lead ? "task-lead" : "", nameIn(assigned));
        if (assigned.is_lead) line.append(" (lead)");
        box.append(line);
      });
      return box;
    };
    const dueText = (day) =>
      new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
        timeZone: "UTC", month: "short", day: "numeric", year: "numeric",
      });

    const run = async (action) => {
      if (busy) return;
      busy = true;
      const paused = Array.from(box.querySelectorAll("button:enabled, input:enabled, select:enabled, textarea:enabled"));
      paused.forEach((node) => (node.disabled = true));
      try {
        say(await action());
      } catch (error) {
        say(explain(error), true);
      }
      paused.forEach((node) => (node.disabled = false));
      busy = false;
    };

    const load = async () => {
      tasks = check(
        await sb.from("event_tasks").select("*, people:event_task_people(*)").eq("event_id", eventId).order("task_number")
      );
      tasks.forEach((task) => task.people.sort((a, b) => b.is_lead - a.is_lead || a.sort_order - b.sort_order));
      renderList();
    };

    const renderList = () => {
      const done = tasks.filter((task) => task.status === "done").length;
      summary.textContent = tasks.length ? `${done} of ${tasks.length} done. Only church members see this list.` : "Only church members see this list.";
      if (!tasks.length) {
        listBox.replaceChildren(el("p", "stats-empty", "No tasks yet."));
        return;
      }
      const table = el("table", "task-table");
      const head = el("tr");
      const canChangeAny = canManage || tasks.some(isMine);
      ["#", "Task", "Assigned to", "Due", "Status", "Note", ...(canChangeAny ? [""] : [])].forEach((label) => {
        const cell = el("th", "", label || undefined);
        cell.scope = "col";
        if (!label) cell.setAttribute("aria-label", "Change");
        head.append(cell);
      });
      const thead = el("thead");
      thead.append(head);
      const tbody = el("tbody");
      tasks.forEach((task) => {
        const row = el("tr");
        // data-label is what small screens show in front of each value.
        const cell = (label, ...content) => {
          const node = el("td");
          node.dataset.label = label;
          node.append(...content);
          row.append(node);
          return node;
        };
        cell("#", String(task.task_number));
        cell("Task", el("span", "praise-notes", task.description));
        cell("Assigned to", assignedList(task));
        const isLate = task.due_date && task.due_date < today && task.status !== "done";
        cell("Due", task.due_date ? `${dueText(task.due_date)}` : "–", ...(isLate ? [el("span", "task-late", "Overdue")] : []));
        cell("Status", el("span", `task-status task-status--${task.status}`, STATUSES[task.status]));
        cell("Note", task.note ? el("span", "praise-notes", task.note) : "–");
        if (canChangeAny) {
          const tools = [];
          if (canManage) {
            tools.push(
              button("btn-link-subtle", "Edit", () => openForm(task)),
              button("btn-link-subtle", "Delete", () => remove(task))
            );
          } else if (isMine(task)) {
            tools.push(button("btn-link-subtle", "Update", () => openForm(task)));
          }
          tools.forEach((tool) => tool.setAttribute("aria-label", `${tool.textContent} task ${task.task_number}`));
          cell("", ...tools).className = "task-tools";
        }
        tbody.append(row);
      });
      table.append(thead, tbody);
      listBox.replaceChildren(table);
    };

    /* ---------- The form ---------- */

    const field = (label, input, id) => {
      const wrap = el("div", "form-field");
      const text = el("label", "", label);
      input.id = `task-${id}`;
      text.htmlFor = input.id;
      wrap.append(text, input);
      return wrap;
    };
    const option = (value, label) => {
      const node = el("option", "", label);
      node.value = value;
      return node;
    };
    const pair = (...fields) => {
      const row = el("div", "form-row");
      row.append(...fields);
      return row;
    };

    const closeForm = () => {
      openTask = null;
      formHasChanges = () => false;
      formBox.replaceChildren(
        ...(canManage ? [button("btn btn-outline-primary btn-sm", "+ Add Task", () => openForm(null))] : [])
      );
    };

    const openForm = (task) => {
      if (formHasChanges()) {
        const name = openTask ? `Task ${openTask.task_number}` : "The new task";
        if (!window.confirm(`${name} has changes that are not saved. Leave them behind?`)) return;
      }
      openTask = task;
      say("");
      const form = el("form", "praise-form task-form");
      form.noValidate = true;
      form.append(el("h3", "sunday-subheading", task ? `Task ${task.task_number}` : "New task"));

      const description = el("input");
      description.type = "text";
      description.maxLength = 500;
      description.value = task ? task.description : "";

      // Who it is assigned to. `lead` is always one of them, unless there is nobody.
      const assigned = task
        ? task.people.map((entry) => ({ memberId: entry.member_id, name: nameIn(entry) }))
        : [];
      let lead = assigned[0] || null; // the list is sorted with the lead first
      const peopleBox = el("div", "form-field");
      const renderPeople = () => {
        const rows = assigned.map((entry, i) => {
          const row = el("div", "task-person");
          const person = el("select");
          person.setAttribute("aria-label", `Person ${i + 1}`);
          const taken = new Set(assigned.filter((other) => other !== entry).map((other) => other.memberId));
          person.append(
            ...people.filter((other) => !taken.has(other.id)).map((other) => option(other.id, nameOf(other))),
            option("", "Someone without an account")
          );
          // Someone whose account is suspended is not in the list, but stays on the task.
          if (entry.memberId && !people.some((other) => other.id === entry.memberId)) {
            person.prepend(option(entry.memberId, `${entry.name} (account not active)`));
          }
          person.value = entry.memberId || "";
          person.addEventListener("change", () => {
            const chosen = people.find((other) => other.id === person.value);
            entry.memberId = chosen ? chosen.id : null;
            entry.name = chosen ? nameOf(chosen) : "";
            renderPeople();
          });
          row.append(person);
          if (!entry.memberId) {
            const name = el("input");
            name.type = "text";
            name.maxLength = 100;
            name.value = entry.name;
            name.placeholder = "Name";
            name.setAttribute("aria-label", `Name of person ${i + 1}`);
            name.addEventListener("input", () => (entry.name = name.value));
            row.append(name);
          }
          const leads = el("label", "checkbox-label");
          const radio = el("input");
          radio.type = "radio";
          radio.name = "lead";
          radio.checked = entry === lead;
          radio.addEventListener("change", () => (lead = entry));
          leads.append(radio, "Lead");
          const drop = button("btn-link-subtle", "Remove", () => {
            assigned.splice(i, 1);
            if (entry === lead) lead = assigned[0] || null;
            renderPeople();
          });
          drop.setAttribute("aria-label", `Remove person ${i + 1}`);
          row.append(leads, drop);
          return row;
        });
        peopleBox.replaceChildren(
          el("span", "task-people-label", "Assigned to"),
          ...(rows.length ? rows : [el("p", "stats-note", "Nobody yet.")]),
          button("btn btn-outline-primary btn-sm", "+ Add Person", () => {
            const taken = new Set(assigned.map((entry) => entry.memberId));
            const next = people.find((person) => !taken.has(person.id));
            const entry = next ? { memberId: next.id, name: nameOf(next) } : { memberId: null, name: "" };
            assigned.push(entry);
            lead = lead || entry;
            renderPeople();
          })
        );
      };
      renderPeople();

      const due = el("input");
      due.type = "date";
      due.value = (task && task.due_date) || "";
      const status = el("select");
      status.append(...Object.entries(STATUSES).map(([value, label]) => option(value, label)));
      status.value = task ? task.status : "tbd";
      const note = el("textarea");
      note.rows = 3;
      note.maxLength = 2000;
      note.value = task ? task.note : "";

      if (canManage) {
        form.append(field("Task", description, "description"), peopleBox);
        form.append(pair(field("Due date", due, "due"), field("Status", status, "status")));
      } else {
        form.append(el("p", "praise-notes", task.description), field("Status", status, "status"));
      }
      form.append(field("Note: where it stands, or anything in the way", note, "note"));
      const save = el("button", "btn btn-primary btn-sm", task ? "Save" : "Add");
      save.type = "submit";
      const buttons = el("div", "praise-form-buttons");
      buttons.append(save, button("btn btn-outline-primary btn-sm", "Cancel", closeForm));
      form.append(buttons);

      const typed = () =>
        JSON.stringify([
          description.value, due.value, status.value, note.value,
          assigned.map((entry) => [entry.memberId, entry.name, entry === lead]),
        ]);
      const asOpened = typed();
      formHasChanges = () => typed() !== asOpened;

      // Someone may have updated the status or note since this form was opened. What was not
      // changed here takes the newer value; what both changed is only replaced on a second Save.
      // The app does the same (EventTask.takeNewer).
      const inputs = { status, note };
      const known = task && { status: task.status, note: task.note };
      const takeNewer = async () => {
        const [latest] = check(await sb.from("event_tasks").select("status, note").eq("id", task.id));
        if (!latest) throw new Error("This task has been deleted, so it can't be saved.");
        let clash = false;
        Object.entries(inputs).forEach(([name, input]) => {
          const mine = input.value.trim();
          if (mine === known[name].trim()) input.value = latest[name];
          else if (latest[name] !== known[name] && latest[name].trim() !== mine) clash = true;
          known[name] = latest[name];
        });
        if (clash) {
          const theirNote = latest.note ? `the note "${latest.note}"` : "no note";
          throw new Error(
            `Someone else updated this task while you had it open. It now has the status ${STATUSES[latest.status]} and ${theirNote}. Press Save again to replace that with what is in the form.`
          );
        }
      };

      form.addEventListener("submit", (event) => {
        event.preventDefault();
        run(async () => {
          if (task) await takeNewer();
          if (canManage) {
            const values = {
              id: task ? task.id : crypto.randomUUID(),
              event_id: eventId,
              description: description.value.trim(),
              due_date: due.value || null,
              status: status.value,
              note: note.value.trim(),
            };
            if (!values.description) throw new Error("Please type the task.");
            if (assigned.some((entry) => !entry.name.trim())) throw new Error("Please type each person's name, or remove the row.");
            check(
              await sb.rpc("save_event_task", {
                p_task: values,
                p_people: assigned.map((entry) => ({
                  member_id: entry.memberId, person_name: entry.name.trim().slice(0, 100), is_lead: entry === lead,
                })),
              })
            );
          } else {
            const changed = check(
              await sb.rpc("update_event_task_progress", { p_task_id: task.id, p_status: status.value, p_note: note.value })
            );
            if (changed !== 1) throw { code: "42501" };
          }
          closeForm();
          await load();
          return task ? "Saved." : "Task added.";
        });
      });
      formBox.replaceChildren(form);
      (canManage ? description : status).focus();
    };

    const remove = (task) => {
      if (busy || !window.confirm(`Delete task ${task.task_number}, "${task.description}"?`)) return;
      run(async () => {
        if (!check(await sb.from("event_tasks").delete().eq("id", task.id).select("id")).length) throw { code: "42501" };
        if (openTask && openTask.id === task.id) closeForm(); // a form open for another task stays
        await load();
        return "Deleted.";
      });
    };

    try {
      people = check(await sb.from("profiles").select("id, full_name, email").eq("status", "approved"))
        .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
      await load();
      closeForm();
    } catch (error) {
      listBox.replaceChildren();
      say(explain(error), true);
    }
  };

  window.LivingWayEventTasks = { mount };
})();
