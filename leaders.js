/* ==========================================================================
   Living Way — About Us page: "Our Leaders" lists
   - Everyone sees the lists in `public.leader_lists` and the people in
     `public.leader_people` (supabase/005_leader_lists.sql).
   - Approved Leaders and Pastors / Admins (signed in through members.html)
     can add, rename, reorder and delete lists, and add, edit, reorder and
     remove people. Access is enforced by Row-Level Security in Supabase;
     hiding the buttons here is only a convenience.
   - The names written in about.html are a fallback, shown only if the lists
     cannot be loaded.
   ========================================================================== */

(() => {
  "use strict";

  const config = window.LIVING_WAY_AUTH_CONFIG || {};
  const supabaseUrl = (config.supabaseUrl || "").trim().replace(/\/+$/, "");
  const supabaseAnonKey = (config.supabaseAnonKey || "").trim();
  const byId = (id) => document.getElementById(id);

  const container = byId("leaders-groups");
  const personModal = byId("person-modal");
  const listModal = byId("list-modal");
  if (!supabaseUrl || !supabaseAnonKey || !container || !personModal || !listModal) return;

  const SUPABASE_JS = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
  const DEFAULT_EMAIL = "tvpcem@gmail.com";
  const NOT_ALLOWED = "you may not have permission.";

  const notice = byId("leaders-notice");
  const addListBtn = byId("leaders-add-list");

  const personForm = byId("person-form");
  const personModalTitle = byId("person-modal-title");
  const personId = byId("person-id");
  const personList = byId("person-list");
  const personName = byId("person-name");
  const personRole = byId("person-role");
  const personEmail = byId("person-email");
  const personError = byId("person-form-error");
  const personSubmit = byId("person-submit-btn");

  const listForm = byId("list-form");
  const listModalTitle = byId("list-modal-title");
  const listId = byId("list-id");
  const listTitle = byId("list-title");
  const listError = byId("list-form-error");
  const listSubmit = byId("list-submit-btn");

  // lists: [{ id, title, sort_order, people: [{ id, full_name, role_label, email, sort_order }] }]
  const state = { sb: null, lists: [], canManage: false, busy: false, lastFocus: null };

  /* ---------- Helpers ---------- */

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const isValidEmail = (email) => /^[^\s@?&]+@[^\s@?&]+\.[^\s@?&]+$/.test(email);
  const tidy = (text) => text.trim().replace(/\s+/g, " ");
  const nextOrder = (rows) => rows.reduce((max, row) => Math.max(max, row.sort_order || 0), 0) + 1;

  const initials = (name) => {
    const words = String(name || "").trim().split(/\s+/).filter(Boolean);
    const first = words[0] ? Array.from(words[0])[0] : "";
    const last = words.length > 1 ? Array.from(words[words.length - 1])[0] : "";
    return (first + last).toUpperCase();
  };

  let noticeTimer = null;
  const showNotice = (message, isError) => {
    notice.textContent = message;
    notice.classList.toggle("sermons-notice--error", Boolean(isError));
    notice.hidden = false;
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => {
      notice.hidden = true;
    }, isError ? 8000 : 4000);
  };

  const MAIL_ICON =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>';
  const ARROWS = {
    up: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 15 12 9 18 15"/></svg>',
    down: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
  };

  const textButton = (label, ariaLabel, onClick, danger) => {
    const button = el("button", `btn-link-subtle${danger ? " btn-link-subtle--danger" : ""}`, label);
    button.type = "button";
    button.setAttribute("aria-label", ariaLabel);
    button.addEventListener("click", onClick);
    return button;
  };

  // The pair of up / down arrows for one row of `rows`.
  const moveButtons = (rows, index, name, rpc) =>
    ["up", "down"].map((direction) => {
      const target = direction === "up" ? index - 1 : index + 1;
      const button = el("button", "leader-move-btn");
      button.type = "button";
      button.innerHTML = ARROWS[direction];
      button.dataset.move = `${rows[index].id}:${direction}`;
      button.title = `Move ${direction}`;
      button.setAttribute("aria-label", `Move ${name} ${direction}`);
      button.disabled = target < 0 || target >= rows.length;
      button.addEventListener("click", () => move(rows, index, target, direction, name, rpc));
      return button;
    });

  /* ---------- Rendering ---------- */

  const renderPerson = (list, person, index) => {
    const row = el("li", "leader-row");

    const info = el("div", "leader-info");
    const avatar = el("span", "leader-avatar", initials(person.full_name));
    avatar.setAttribute("aria-hidden", "true");
    info.appendChild(avatar);
    const text = el("div", "leader-text");
    text.appendChild(el("span", "leader-name", person.full_name));
    if (person.role_label) text.appendChild(el("span", "leader-role", person.role_label));
    info.appendChild(text);
    row.appendChild(info);

    const side = el("div", "leader-side");
    if (isValidEmail(person.email || "")) {
      const link = el("a", "leader-email-link");
      link.href = `mailto:${person.email}`;
      link.title = person.email;
      link.setAttribute("aria-label", `Email ${person.full_name} at ${person.email}`);
      link.innerHTML = MAIL_ICON;
      link.appendChild(el("span", "", "Email"));
      side.appendChild(link);
    }
    if (state.canManage) {
      side.append(
        ...moveButtons(list.people, index, person.full_name, "reorder_leader_people"),
        textButton("Edit", `Edit ${person.full_name}`, () => openPersonModal(list, person)),
        textButton("Remove", `Remove ${person.full_name}`, () => removePerson(list, person), true)
      );
    }
    row.appendChild(side);
    return row;
  };

  const renderList = (list, index) => {
    const group = el("div", "leaders-group");
    const header = el("div", "leaders-group-header");
    header.appendChild(el("h3", "leaders-group-title", list.title));
    if (state.canManage) {
      const addBtn = el("button", "btn btn-primary btn-sm leader-add-btn", "+ Add");
      addBtn.type = "button";
      addBtn.setAttribute("aria-label", `Add a person to ${list.title}`);
      addBtn.addEventListener("click", () => openPersonModal(list, null));
      const tools = el("div", "leader-side");
      tools.append(
        ...moveButtons(state.lists, index, `the ${list.title} list`, "reorder_leader_lists"),
        textButton("Rename", `Rename the ${list.title} list`, () => openListModal(list)),
        textButton("Delete", `Delete the ${list.title} list`, () => removeList(list), true),
        addBtn
      );
      header.appendChild(tools);
    }
    group.appendChild(header);

    const items = el("ul", "leaders-list");
    items.append(...list.people.map((person, i) => renderPerson(list, person, i)));
    if (list.people.length === 0) {
      items.appendChild(el("li", "leader-row leader-row--empty", "No one is listed yet. Visitors do not see an empty list."));
    }
    group.appendChild(items);
    return group;
  };

  const render = () => {
    const visible = state.canManage ? state.lists : state.lists.filter((list) => list.people.length > 0);
    container.classList.toggle("leaders-groups--manage", state.canManage);
    container.replaceChildren(...visible.map(renderList));
    addListBtn.hidden = !state.canManage;
  };

  /* ---------- Data ---------- */

  const loadLists = async () => {
    const read = async (path) => {
      const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
        headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${supabaseAnonKey}` },
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    };
    const order = "order=sort_order.asc,created_at.asc,id.asc";
    const [lists, people] = await Promise.all([
      read(`leader_lists?select=id,title,sort_order&${order}`),
      read(`leader_people?select=id,list_id,full_name,role_label,email,sort_order&${order}`),
    ]);
    state.lists = lists.map((list) => ({ ...list, people: people.filter((person) => person.list_id === list.id) }));
    render();
  };

  const reload = async () => {
    try {
      await loadLists();
    } catch {
      showNotice("The lists could not be refreshed. Please reload the page.", true);
    }
  };

  const failure = ({ data, error }) => {
    if (error) return error.message;
    const changed = Array.isArray(data) ? data.length : data;
    return changed ? null : NOT_ALLOWED;
  };

  const move = async (rows, index, target, direction, name, rpc) => {
    if (!state.canManage || state.busy) return;
    state.busy = true;
    // Show the new order at once, then save it.
    const [row] = rows.splice(index, 1);
    rows.splice(target, 0, row);
    render();
    // Stay on the same arrow so it can be pressed again; at the end of the list, use the other one.
    const same = container.querySelector(`[data-move="${row.id}:${direction}"]`);
    const other = container.querySelector(`[data-move="${row.id}:${direction === "up" ? "down" : "up"}"]`);
    const focusTarget = same && !same.disabled ? same : other;
    if (focusTarget) focusTarget.focus();

    let problem;
    try {
      problem = failure(await state.sb.rpc(rpc, { ordered_ids: rows.map((item) => item.id) }));
    } catch (error) {
      problem = error.message;
    }
    if (problem) {
      showNotice(`Could not move ${name}: ${problem}`, true);
      await reload();
    } else {
      rows.forEach((item, i) => {
        item.sort_order = i + 1;
      });
    }
    state.busy = false;
  };

  const remove = async (table, id, name) => {
    const problem = failure(await state.sb.from(table).delete().eq("id", id).select("id"));
    if (problem) {
      showNotice(`Could not remove ${name}: ${problem}`, true);
      return;
    }
    showNotice(`${name} was removed.`);
    await reload();
  };

  const removePerson = async (list, person) => {
    if (!state.canManage || !window.confirm(`Remove ${person.full_name} from ${list.title}?`)) return;
    await remove("leader_people", person.id, person.full_name);
  };

  const removeList = async (list) => {
    const count = list.people.length;
    const detail = count ? ` and the ${count === 1 ? "1 person" : `${count} people`} in it` : "";
    if (!state.canManage || !window.confirm(`Delete the ${list.title} list${detail}?\n\nThis cannot be undone.`)) return;
    await remove("leader_lists", list.id, `The ${list.title} list`);
  };

  /* ---------- Add / Edit windows ---------- */

  const setError = (node, message) => {
    node.textContent = message || "";
    node.hidden = !message;
  };

  const openModal = (modal, focusNode) => {
    state.lastFocus = document.activeElement;
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    focusNode.focus();
  };

  const closeModals = () => {
    personModal.hidden = true;
    listModal.hidden = true;
    document.body.style.overflow = "";
    if (state.lastFocus && state.lastFocus.isConnected) state.lastFocus.focus();
  };

  const openPersonModal = (list, person) => {
    if (!state.canManage) return;
    setError(personError, "");
    personModalTitle.textContent = person ? "Edit Person" : "Add Person";
    personList.replaceChildren(
      ...state.lists.map((item) => {
        const option = el("option", "", item.title);
        option.value = item.id;
        return option;
      })
    );
    personId.value = person ? person.id : "";
    personList.value = list.id;
    personName.value = person ? person.full_name : "";
    personRole.value = person ? person.role_label || "" : "";
    personEmail.value = person ? person.email || "" : DEFAULT_EMAIL;
    openModal(personModal, personName);
  };

  const openListModal = (list) => {
    if (!state.canManage) return;
    setError(listError, "");
    listModalTitle.textContent = list ? "Rename List" : "Add List";
    listId.value = list ? list.id : "";
    listTitle.value = list ? list.title : "";
    openModal(listModal, listTitle);
  };

  const save = async (table, id, payload, button, errorNode, done) => {
    setError(errorNode, "");
    button.disabled = true;
    let problem;
    try {
      const query = state.sb.from(table);
      problem = failure(
        await (id ? query.update(payload).eq("id", id).select("id") : query.insert(payload).select("id"))
      );
    } catch (error) {
      problem = error.message;
    }
    button.disabled = false;
    if (problem) {
      setError(errorNode, `Could not save: ${problem}`);
      return;
    }
    closeModals();
    showNotice(done);
    await reload();
  };

  personForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.canManage || personSubmit.disabled) return;
    const id = personId.value;
    const payload = {
      list_id: personList.value,
      full_name: tidy(personName.value),
      role_label: tidy(personRole.value),
      email: personEmail.value.trim(),
    };
    if (!payload.full_name) {
      setError(personError, "Please enter the person's name.");
      personName.focus();
      return;
    }
    if (payload.email && !isValidEmail(payload.email)) {
      setError(personError, "Please enter a valid email address, or leave it blank.");
      personEmail.focus();
      return;
    }
    // New to this list (added, or moved from another one): goes to the bottom.
    const list = state.lists.find((item) => item.id === payload.list_id);
    if (list && !list.people.some((person) => person.id === id)) payload.sort_order = nextOrder(list.people);
    await save("leader_people", id, payload, personSubmit, personError, `${payload.full_name} was ${id ? "updated" : "added"}.`);
  });

  listForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.canManage || listSubmit.disabled) return;
    const id = listId.value;
    const payload = { title: tidy(listTitle.value) };
    if (!payload.title) {
      setError(listError, "Please enter a title for the list.");
      listTitle.focus();
      return;
    }
    if (!id) payload.sort_order = nextOrder(state.lists);
    await save(
      "leader_lists", id, payload, listSubmit, listError,
      id ? "The list was renamed." : `The ${payload.title} list was added. Use “+ Add” to add people to it.`
    );
  });

  addListBtn.addEventListener("click", () => openListModal(null));
  document.querySelectorAll("[data-leader-modal-close]").forEach((node) => node.addEventListener("click", closeModals));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && (!personModal.hidden || !listModal.hidden)) closeModals();
  });

  /* ---------- Start ---------- */

  const hasMemberSession = () => {
    try {
      return Object.keys(window.localStorage).some((key) => /^sb-.+-auth-token$/.test(key));
    } catch {
      return false;
    }
  };

  const loadSupabaseJs = () =>
    new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = SUPABASE_JS;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Could not load the sign-in library."));
      document.head.appendChild(script);
    });

  const init = async () => {
    try {
      await loadLists();
    } catch (error) {
      // Typically: supabase/005_leader_lists.sql has not been run yet.
      console.info("The leaders lists are using the names in the page:", error.message);
      return;
    }
    if (!hasMemberSession()) return;
    try {
      await loadSupabaseJs();
      state.sb = window.supabase.createClient(supabaseUrl, supabaseAnonKey);
      const { data } = await state.sb.auth.getSession();
      const user = data && data.session ? data.session.user : null;
      if (!user) return;
      const profile = await state.sb.from("profiles").select("role,status").eq("id", user.id).maybeSingle();
      const row = profile.data;
      state.canManage = Boolean(
        row && row.status === "approved" && (row.role === "leader" || row.role === "admin")
      );
      if (state.canManage) render();
    } catch (error) {
      console.error("Leader controls unavailable:", error.message);
    }
  };

  init();
})();
