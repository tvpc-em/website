/* ==========================================================================
   Living Way — Members Portal Logic (Supabase Auth + Role/Group RLS)
   Supports:
     - Sign in with Google + Email & Password (Sign In / Create Account)
     - Pre-approved allowlist + Pending Approval queue
     - Privilege Tiers: Member, Leader, Pastor / Admin
     - Small Group–scoped resources & shared Google Docs / Sheets / Drive links
   ========================================================================== */

(() => {
  "use strict";

  const config = window.LIVING_WAY_AUTH_CONFIG || {};
  const supabaseUrl = (config.supabaseUrl || "").trim();
  const supabaseAnonKey = (config.supabaseAnonKey || "").trim();

  const elLoading = document.getElementById("portal-loading");
  const elSetup = document.getElementById("portal-setup");
  const elAuth = document.getElementById("portal-auth");
  const elPending = document.getElementById("portal-pending");
  const elApp = document.getElementById("portal-app");

  const authMessage = document.getElementById("auth-message");
  const googleSignInBtn = document.getElementById("google-signin-btn");
  const authModeTabs = Array.from(document.querySelectorAll("[data-auth-mode]"));
  const emailAuthForm = document.getElementById("email-auth-form");
  const authNameField = document.getElementById("auth-name-field");
  const authNameInput = document.getElementById("auth-full-name");
  const authEmailInput = document.getElementById("auth-email");
  const authPasswordInput = document.getElementById("auth-password");
  const authSubmitBtn = document.getElementById("auth-submit-btn");
  let authMode = "signin";

  const pendingTitle = document.getElementById("pending-title");
  const pendingAlert = document.getElementById("pending-alert");
  const pendingNameForm = document.getElementById("pending-name-form");
  const pendingNameInput = document.getElementById("pending-full-name");
  const pendingRefreshBtn = document.getElementById("pending-refresh-btn");
  const pendingSignoutBtn = document.getElementById("pending-signout-btn");

  const portalGreeting = document.getElementById("portal-greeting");
  const portalRoleBadge = document.getElementById("portal-role-badge");
  const portalGroupPills = document.getElementById("portal-group-pills");
  const portalSignoutBtn = document.getElementById("portal-signout-btn");
  const portalToast = document.getElementById("portal-toast");

  const tabBtnLeaders = document.getElementById("tab-btn-leaders");
  const tabBtnAdmin = document.getElementById("tab-btn-admin");
  const pendingCountBadge = document.getElementById("pending-count-badge");
  const addMemberResourceBtn = document.getElementById("add-member-resource-btn");

  const membersFilterChips = document.getElementById("members-filter-chips");
  const membersResourcesList = document.getElementById("members-resources-list");
  const groupsContainer = document.getElementById("groups-container");
  const leadersResourcesList = document.getElementById("leaders-resources-list");

  const adminPendingList = document.getElementById("admin-pending-list");
  const adminMembersList = document.getElementById("admin-members-list");
  const adminPreapprovedList = document.getElementById("admin-preapproved-list");
  const adminGroupsList = document.getElementById("admin-groups-list");
  const preapproveForm = document.getElementById("preapprove-form");
  const createGroupForm = document.getElementById("create-group-form");

  // Resource Modal Elements
  const resourceModal = document.getElementById("resource-modal");
  const resourceModalTitle = document.getElementById("resource-modal-title");
  const resourceForm = document.getElementById("resource-form");
  const resIdInput = document.getElementById("res-id");
  const resTitleInput = document.getElementById("res-title");
  const resCategorySelect = document.getElementById("res-category");
  const resVisibilitySelect = document.getElementById("res-visibility");
  const resGroupField = document.getElementById("res-group-field");
  const resGroupSelect = document.getElementById("res-group-id");
  const resUrlInput = document.getElementById("res-url");
  const resDescInput = document.getElementById("res-description");
  const resPinnedInput = document.getElementById("res-pinned");
  const resourceFormError = document.getElementById("resource-form-error");

  // Member Groups Modal Elements
  const memberGroupsModal = document.getElementById("member-groups-modal");
  const memberGroupsSubtitle = document.getElementById("member-groups-subtitle");
  const assignUserIdInput = document.getElementById("assign-user-id");
  const assignGroupsCheckboxes = document.getElementById("assign-groups-checkboxes");
  const memberGroupsForm = document.getElementById("member-groups-form");

  const state = {
    sb: null,
    session: null,
    profile: null,
    groups: [],
    myGroupIds: new Set(),
    resources: [],
    allProfiles: [],
    allGroupMembers: [],
    preapproved: [],
    activeTab: "members",
    memberFilter: "all",
  };

  const ROLE_LABELS = {
    member: "Member",
    leader: "Leader",
    admin: "Pastor / Admin",
  };

  const CATEGORY_LABELS = {
    schedule: "Schedule",
    retreat: "Retreat Plan",
    doc: "Google Doc",
    sheet: "Google Sheet",
    drive: "Google Drive",
    announcement: "Announcement",
    other: "Resource",
  };

  const escapeHtml = (str) =>
    String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const isSafeUrl = (url) => {
    if (!url) return false;
    try {
      const parsed = new URL(url);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  };

  const getRedirectUrl = () => {
    const cleanPath = window.location.pathname.endsWith("/")
      ? `${window.location.pathname}members.html`
      : window.location.pathname;
    return `${window.location.origin}${cleanPath}`;
  };

  const showView = (viewName) => {
    elLoading.hidden = viewName !== "loading";
    elSetup.hidden = viewName !== "setup";
    elAuth.hidden = viewName !== "auth";
    elPending.hidden = viewName !== "pending";
    elApp.hidden = viewName !== "app";
  };

  const showAlert = (el, type, text) => {
    if (!el) return;
    el.className = `portal-alert portal-alert--${type}`;
    el.textContent = text;
    el.hidden = false;
  };

  const showToast = (type, text) => {
    showAlert(portalToast, type, text);
    window.clearTimeout(portalToast._timer);
    portalToast._timer = window.setTimeout(() => {
      portalToast.hidden = true;
    }, 5000);
  };

  const isLeaderOrAdmin = () =>
    state.profile && (state.profile.role === "leader" || state.profile.role === "admin");

  const isAdmin = () => state.profile && state.profile.role === "admin";

  /* ------------------------------------------------------------------------
     MODAL HELPERS
     ------------------------------------------------------------------------ */
  const closeModal = (modalEl) => {
    if (!modalEl) return;
    modalEl.hidden = true;
    document.body.classList.remove("no-scroll");
  };

  document.querySelectorAll("[data-portal-modal-close]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.getAttribute("data-portal-modal-close");
      closeModal(document.getElementById(id));
    });
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (resourceModal && !resourceModal.hidden) closeModal(resourceModal);
    if (memberGroupsModal && !memberGroupsModal.hidden) closeModal(memberGroupsModal);
  });

  /* ------------------------------------------------------------------------
     AUTHENTICATION HANDLERS
     ------------------------------------------------------------------------ */
  if (googleSignInBtn) {
    googleSignInBtn.addEventListener("click", async () => {
      if (!state.sb) return;
      authMessage.hidden = true;
      googleSignInBtn.disabled = true;
      const { error } = await state.sb.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: getRedirectUrl(),
          queryParams: {
            prompt: "select_account",
          },
        },
      });
      if (error) {
        showAlert(authMessage, "error", error.message);
        googleSignInBtn.disabled = false;
      }
    });
  }

  const setAuthMode = (mode) => {
    authMode = mode === "signup" ? "signup" : "signin";
    const isSignup = authMode === "signup";
    authMessage.hidden = true;

    authModeTabs.forEach((tab) => {
      const active = tab.dataset.authMode === authMode;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });

    if (authNameField) authNameField.hidden = !isSignup;
    if (authPasswordInput) {
      authPasswordInput.setAttribute("autocomplete", isSignup ? "new-password" : "current-password");
      authPasswordInput.placeholder = isSignup ? "Create a password (min. 6 characters)" : "Enter your password";
    }
    if (authSubmitBtn) {
      authSubmitBtn.textContent = isSignup ? "Create Account" : "Sign In";
    }
  };

  authModeTabs.forEach((tab) => {
    tab.addEventListener("click", () => setAuthMode(tab.dataset.authMode));
  });

  if (emailAuthForm) {
    emailAuthForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!state.sb) return;

      const fullName = (authNameInput ? authNameInput.value : "").trim();
      const email = (authEmailInput.value || "").trim().toLowerCase();
      const password = authPasswordInput.value || "";
      const isSignup = authMode === "signup";

      if (isSignup && !fullName) {
        showAlert(authMessage, "error", "Please enter your full name.");
        authNameInput.focus();
        return;
      }

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        showAlert(authMessage, "error", "Please enter a valid email address.");
        authEmailInput.focus();
        return;
      }

      if (password.length < 6) {
        showAlert(authMessage, "error", "Password must be at least 6 characters.");
        authPasswordInput.focus();
        return;
      }

      authSubmitBtn.disabled = true;
      authSubmitBtn.textContent = isSignup ? "Creating account..." : "Signing in...";
      authMessage.hidden = true;

      if (isSignup) {
        const { data, error } = await state.sb.auth.signUp({
          email,
          password,
          options: {
            data: { full_name: fullName },
            emailRedirectTo: getRedirectUrl(),
          },
        });

        authSubmitBtn.disabled = false;
        authSubmitBtn.textContent = "Create Account";

        if (error) {
          showAlert(authMessage, "error", error.message);
          return;
        }

        if (data && data.session) {
          state.session = data.session;
          emailAuthForm.reset();
          await loadPortalData();
        } else {
          showAlert(
            authMessage,
            "success",
            `Account created for ${email}. Check your inbox to confirm your email, or sign in with Google.`
          );
          emailAuthForm.reset();
        }
      } else {
        const { data, error } = await state.sb.auth.signInWithPassword({
          email,
          password,
        });

        authSubmitBtn.disabled = false;
        authSubmitBtn.textContent = "Sign In";

        if (error) {
          showAlert(authMessage, "error", error.message);
          return;
        }

        if (data && data.session) {
          state.session = data.session;
          emailAuthForm.reset();
          await loadPortalData();
        }
      }
    });
  }

  const handleSignOut = async () => {
    if (!state.sb) return;
    await state.sb.auth.signOut();
    state.session = null;
    state.profile = null;
    if (googleSignInBtn) googleSignInBtn.disabled = false;
    if (authMessage) authMessage.hidden = true;
    showView("auth");
  };

  if (portalSignoutBtn) portalSignoutBtn.addEventListener("click", handleSignOut);
  if (pendingSignoutBtn) pendingSignoutBtn.addEventListener("click", handleSignOut);

  if (pendingRefreshBtn) {
    pendingRefreshBtn.addEventListener("click", () => loadPortalData());
  }

  if (pendingNameForm) {
    pendingNameForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!state.sb || !state.profile) return;
      const fullName = (pendingNameInput.value || "").trim();
      if (!fullName) return;
      const { error } = await state.sb
        .from("profiles")
        .update({ full_name: fullName })
        .eq("id", state.profile.id);
      if (error) {
        showAlert(pendingAlert, "error", error.message);
      } else {
        state.profile.full_name = fullName;
        showAlert(
          pendingAlert,
          "success",
          `Name updated to "${fullName}". Once a Pastor or Admin approves your account, click "Check Approval Status" to enter.`
        );
      }
    });
  }

  /* ------------------------------------------------------------------------
     DATA LOADING
     ------------------------------------------------------------------------ */
  const loadPortalData = async () => {
    if (!state.sb || !state.session) {
      showView("auth");
      return;
    }

    // Counts this sign-in for the statistics page (usage.js); does nothing if already counted.
    if (window.LivingWay && window.LivingWay.recordLogin) window.LivingWay.recordLogin();

    const userId = state.session.user.id;
    const { data: profile, error: profileErr } = await state.sb
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .maybeSingle();

    if (profileErr || !profile) {
      showView("auth");
      showAlert(
        authMessage,
        "error",
        profileErr ? profileErr.message : "Could not load member profile. Please try signing in again."
      );
      return;
    }

    state.profile = profile;

    if (profile.status !== "approved") {
      renderPendingView();
      showView("pending");
      return;
    }

    // Fetch groups, memberships, and resources allowed by RLS
    const [groupsRes, myGroupsRes, resourcesRes] = await Promise.all([
      state.sb.from("groups").select("*").order("name", { ascending: true }),
      state.sb.from("group_members").select("*").eq("user_id", userId),
      state.sb
        .from("resources")
        .select("*")
        .order("pinned", { ascending: false })
        .order("created_at", { ascending: false }),
    ]);

    state.groups = (groupsRes.data || []).sort((a, b) =>
      groupLabel(a, groupsRes.data).localeCompare(groupLabel(b, groupsRes.data))
    );
    state.myGroupIds = new Set((myGroupsRes.data || []).map((row) => row.group_id));
    state.resources = resourcesRes.data || [];

    // Admins load management tables
    if (isAdmin()) {
      const [profilesRes, allGmRes, preRes] = await Promise.all([
        state.sb.from("profiles").select("*").order("created_at", { ascending: false }),
        state.sb.from("group_members").select("*"),
        state.sb.from("preapproved_emails").select("*").order("created_at", { ascending: false }),
      ]);
      state.allProfiles = profilesRes.data || [];
      state.allGroupMembers = allGmRes.data || [];
      state.preapproved = preRes.data || [];
    }

    renderApprovedPortal();
    showView("app");
    showPraiseTeamCard();
  };

  // Praise team members and leaders get a link to praise.html. Until
  // supabase/009_praise_team.sql has been run, the question fails and nobody does.
  const showPraiseTeamCard = async () => {
    const card = document.getElementById("praise-team-card");
    if (!card) return;
    const { data, error } = await state.sb.rpc("is_praise_team");
    card.hidden = Boolean(error) || data !== true;
  };

  /* ------------------------------------------------------------------------
     RENDERERS
     ------------------------------------------------------------------------ */
  const renderPendingView = () => {
    const { email, full_name: fullName, status } = state.profile;
    pendingNameInput.value = fullName || "";
    if (status === "suspended") {
      pendingTitle.textContent = "Access Suspended";
      showAlert(
        pendingAlert,
        "warning",
        `Your account (${email}) is currently suspended. Please contact Pastor Paul or church administration for help.`
      );
      pendingNameForm.hidden = true;
    } else {
      pendingTitle.textContent = "Waiting for Pastor Approval";
      showAlert(
        pendingAlert,
        "info",
        `Signed in as ${email}. Your request is in the approval queue—once a Pastor or Admin approves your account and assigns your groups, you'll be able to access Living Way schedules, retreat plans, and shared Google Docs.`
      );
      pendingNameForm.hidden = false;
    }
  };

  const renderApprovedPortal = () => {
    const displayName = state.profile.full_name || state.profile.email;
    portalGreeting.textContent = `Welcome, ${displayName}`;
    portalRoleBadge.textContent = ROLE_LABELS[state.profile.role] || "Member";
    portalRoleBadge.className = `role-badge role-badge--${state.profile.role}`;

    const myGroups = state.groups.filter((g) => state.myGroupIds.has(g.id));
    if (myGroups.length > 0) {
      portalGroupPills.innerHTML = myGroups
        .map((g) => `<span class="group-pill">${escapeHtml(g.name)}</span>`)
        .join("");
    } else {
      portalGroupPills.innerHTML = `<span class="group-pill">${escapeHtml(state.profile.email)}</span>`;
    }

    // Show role-gated controls & tabs
    const leaderCap = isLeaderOrAdmin();
    const adminCap = isAdmin();

    tabBtnLeaders.hidden = !leaderCap;
    tabBtnAdmin.hidden = !adminCap;
    addMemberResourceBtn.hidden = !leaderCap;

    if (adminCap) {
      const pendingCount = state.allProfiles.filter((p) => p.status === "pending").length;
      pendingCountBadge.textContent = String(pendingCount);
      pendingCountBadge.hidden = pendingCount === 0;
    }

    // Keep active tab valid
    if (state.activeTab === "leaders" && !leaderCap) state.activeTab = "members";
    if (state.activeTab === "admin" && !adminCap) state.activeTab = "members";

    renderTabs();
    renderMembersResources();
    renderSmallGroups();
    if (leaderCap) renderLeadersResources();
    if (adminCap) renderAdminPanel();
  };

  const renderTabs = () => {
    document.querySelectorAll(".portal-tab").forEach((btn) => {
      const active = btn.dataset.tab === state.activeTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".portal-panel").forEach((panel) => {
      panel.hidden = panel.id !== `panel-${state.activeTab}`;
    });
  };

  const canManageResource = (res) => {
    if (isAdmin()) return true;
    if (!isLeaderOrAdmin()) return false;
    if (res.visibility === "members" || res.visibility === "leaders") return true;
    return res.visibility === "group" && state.myGroupIds.has(res.group_id);
  };

  const renderResourceCards = (items, emptyTitle, emptySubtitle) => {
    if (!items.length) {
      return `
        <div class="empty-state">
          <h3>${escapeHtml(emptyTitle)}</h3>
          <p>${escapeHtml(emptySubtitle)}</p>
        </div>
      `;
    }

    return `<div class="resource-grid">${items
      .map((item) => {
        const catLabel = CATEGORY_LABELS[item.category] || "Resource";
        const hasLink = isSafeUrl(item.url);
        const manageable = canManageResource(item);
        return `
          <article class="resource-card ${item.pinned ? "resource-card--pinned" : ""}">
            <div class="resource-top">
              <div class="resource-badges">
                <span class="cat-badge cat-badge--${escapeHtml(item.category)}">${escapeHtml(catLabel)}</span>
                ${item.pinned ? '<span class="pinned-tag">Pinned</span>' : ""}
              </div>
            </div>
            <h3 class="resource-title">${escapeHtml(item.title)}</h3>
            ${item.description ? `<p class="resource-desc">${escapeHtml(item.description)}</p>` : '<p class="resource-desc"></p>'}
            <div class="resource-footer">
              ${
                hasLink
                  ? `<a href="${escapeHtml(item.url)}" class="text-link" target="_blank" rel="noopener noreferrer">Open Link <span class="link-arrow" aria-hidden="true">&rarr;</span></a>`
                  : `<span style="font-size: 0.825rem; color: var(--text-muted);">Announcement</span>`
              }
              ${
                manageable
                  ? `<div class="resource-manage">
                      <button type="button" class="btn-link-subtle" data-edit-resource="${escapeHtml(item.id)}">Edit</button>
                      <button type="button" class="btn-link-subtle btn-link-subtle--danger" data-delete-resource="${escapeHtml(item.id)}">Delete</button>
                    </div>`
                  : ""
              }
            </div>
          </article>
        `;
      })
      .join("")}</div>`;
  };

  const renderMembersResources = () => {
    let items = state.resources.filter((r) => r.visibility === "members");
    if (state.memberFilter === "google") {
      items = items.filter((r) => ["doc", "sheet", "drive"].includes(r.category));
    } else if (state.memberFilter !== "all") {
      items = items.filter((r) => r.category === state.memberFilter);
    }

    membersResourcesList.innerHTML = renderResourceCards(
      items,
      "No member resources yet",
      isLeaderOrAdmin()
        ? 'Click "+ Add Resource" above to share schedules, retreat plans, or Google Docs & Sheets.'
        : "Check back soon for shared church schedules, retreat plans, and documents."
    );
  };

  // "Small Groups › Dublin" for a group inside a ministry (migration 013).
  const groupLabel = (group, all = state.groups) => {
    const parent = group.parent_id && all.find((other) => other.id === group.parent_id);
    return parent ? `${parent.name} › ${group.name}` : group.name;
  };

  const renderSmallGroups = () => {
    const visibleGroups = isAdmin()
      ? state.groups
      : state.groups.filter((g) => state.myGroupIds.has(g.id));

    if (!visibleGroups.length) {
      groupsContainer.innerHTML = `
        <div class="empty-state">
          <h3>No Small Groups Assigned Yet</h3>
          <p>Ask Pastor Paul or a small group leader to add you to your Small Group or ministry team.</p>
        </div>
      `;
      return;
    }

    groupsContainer.innerHTML = visibleGroups
      .map((group) => {
        const groupItems = state.resources.filter(
          (r) => r.visibility === "group" && r.group_id === group.id
        );
        const canAdd = isAdmin() || (isLeaderOrAdmin() && state.myGroupIds.has(group.id));
        return `
          <section class="group-block">
            <div class="group-block-header">
              <div>
                <h3 class="group-block-title">${escapeHtml(groupLabel(group))}</h3>
                ${group.description ? `<p class="group-block-desc">${escapeHtml(group.description)}</p>` : ""}
              </div>
              ${
                canAdd
                  ? `<button type="button" class="btn btn-primary btn-sm" data-open-resource-modal="group" data-group-id="${escapeHtml(group.id)}">+ Add Group Resource</button>`
                  : ""
              }
            </div>
            ${renderResourceCards(
              groupItems,
              "No shared resources in this group yet",
              canAdd
                ? 'Add a Google Doc, Sheet, schedule, or note for this group.'
                : "Resources shared with your group will appear here."
            )}
          </section>
        `;
      })
      .join("");
  };

  const renderLeadersResources = () => {
    const items = state.resources.filter((r) => r.visibility === "leaders");
    leadersResourcesList.innerHTML = renderResourceCards(
      items,
      "No leader resources yet",
      'Click "+ Add Leader Resource" to share planning sheets, meeting agendas, or ministry documents.'
    );
  };

  const renderAdminPanel = () => {
    // 1. Pending Approvals
    const pendingUsers = state.allProfiles.filter((p) => p.status === "pending");
    if (!pendingUsers.length) {
      adminPendingList.innerHTML = `<p style="color: var(--text-muted); font-size: 0.925rem;">No pending requests right now.</p>`;
    } else {
      adminPendingList.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${pendingUsers
                .map(
                  (u) => `
                <tr>
                  <td><strong>${escapeHtml(u.full_name || "—")}</strong></td>
                  <td>${escapeHtml(u.email)}</td>
                  <td>
                    <div class="admin-actions-row">
                      <button type="button" class="btn btn-primary btn-sm" data-approve-user="${escapeHtml(u.id)}" data-approve-role="member">Approve as Member</button>
                      <button type="button" class="btn btn-outline-primary btn-sm" data-approve-user="${escapeHtml(u.id)}" data-approve-role="leader">Approve as Leader</button>
                      <button type="button" class="btn btn-sm btn-danger-outline" data-suspend-user="${escapeHtml(u.id)}">Deny</button>
                    </div>
                  </td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    // 2. Members Directory
    const nonPending = state.allProfiles.filter((p) => p.status !== "pending");
    if (!nonPending.length) {
      adminMembersList.innerHTML = `<p style="color: var(--text-muted); font-size: 0.925rem;">No approved members yet.</p>`;
    } else {
      adminMembersList.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Status</th>
                <th>Privilege Tier</th>
                <th>Small Groups</th>
                <th>Access</th>
              </tr>
            </thead>
            <tbody>
              ${nonPending
                .map((u) => {
                  const isSelf = u.id === state.profile.id;
                  const userGroupCount = state.allGroupMembers.filter((gm) => gm.user_id === u.id).length;
                  return `
                  <tr>
                    <td>
                      <strong>${escapeHtml(u.full_name || "—")}</strong><br />
                      <span style="font-size: 0.825rem; color: var(--text-muted);">${escapeHtml(u.email)}</span>
                    </td>
                    <td><span class="role-badge role-badge--${escapeHtml(u.status === "approved" ? u.role : "suspended")}">${escapeHtml(u.status)}</span></td>
                    <td>
                      <select class="admin-select" data-change-role="${escapeHtml(u.id)}" ${isSelf ? "disabled" : ""}>
                        <option value="member" ${u.role === "member" ? "selected" : ""}>Member</option>
                        <option value="leader" ${u.role === "leader" ? "selected" : ""}>Leader</option>
                        <option value="admin" ${u.role === "admin" ? "selected" : ""}>Pastor / Admin</option>
                      </select>
                    </td>
                    <td>
                      <button type="button" class="btn btn-outline-primary btn-sm" data-manage-groups="${escapeHtml(u.id)}">
                        Groups (${userGroupCount})
                      </button>
                    </td>
                    <td>
                      ${
                        isSelf
                          ? '<span style="font-size: 0.825rem; color: var(--text-muted);">You</span>'
                          : u.status === "approved"
                          ? `<button type="button" class="btn btn-sm btn-danger-outline" data-suspend-user="${escapeHtml(u.id)}">Suspend</button>`
                          : `<button type="button" class="btn btn-primary btn-sm" data-approve-user="${escapeHtml(u.id)}" data-approve-role="${escapeHtml(u.role)}">Reactivate</button>`
                      }
                    </td>
                  </tr>
                `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    // 3. Pre-Approved Emails
    if (!state.preapproved.length) {
      adminPreapprovedList.innerHTML = `<p style="color: var(--text-muted); font-size: 0.925rem;">No pre-approved emails added yet.</p>`;
    } else {
      adminPreapprovedList.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Email</th>
                <th>Assigned Tier</th>
                <th>Note</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${state.preapproved
                .map(
                  (row) => `
                <tr>
                  <td><strong>${escapeHtml(row.email)}</strong></td>
                  <td><span class="role-badge role-badge--${escapeHtml(row.role)}">${escapeHtml(ROLE_LABELS[row.role] || row.role)}</span></td>
                  <td>${escapeHtml(row.note || "—")}</td>
                  <td style="text-align: right;">
                    <button type="button" class="btn-link-subtle btn-link-subtle--danger" data-delete-preapproved="${escapeHtml(row.email)}">Remove</button>
                  </td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    // 4. Manage Small Groups
    document.getElementById("group-parent").innerHTML = `<option value="">Nothing (a new ministry)</option>${state.groups
      .filter((g) => !g.parent_id)
      .map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`)
      .join("")}`;
    if (!state.groups.length) {
      adminGroupsList.innerHTML = `<p style="color: var(--text-muted); font-size: 0.925rem;">No Small Groups created yet.</p>`;
    } else {
      adminGroupsList.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Group Name</th>
                <th>Description</th>
                <th>Members</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${state.groups
                .map((g) => {
                  const count = state.allGroupMembers.filter((gm) => gm.group_id === g.id).length;
                  return `
                  <tr>
                    <td><strong>${escapeHtml(groupLabel(g))}</strong></td>
                    <td>${escapeHtml(g.description || "—")}</td>
                    <td>${count}</td>
                    <td style="text-align: right;">
                      <button type="button" class="btn-link-subtle btn-link-subtle--danger" data-delete-group="${escapeHtml(g.id)}">Delete</button>
                    </td>
                  </tr>
                `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    }
  };

  /* ------------------------------------------------------------------------
     RESOURCE MODAL (ADD / EDIT)
     ------------------------------------------------------------------------ */
  const populateGroupSelect = () => {
    const availableGroups = isAdmin()
      ? state.groups
      : state.groups.filter((g) => state.myGroupIds.has(g.id));

    resGroupSelect.innerHTML = availableGroups.length
      ? availableGroups
          .map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(groupLabel(g))}</option>`)
          .join("")
      : `<option value="">No groups available</option>`;
  };

  const syncResourceGroupVisibility = () => {
    resGroupField.hidden = resVisibilitySelect.value !== "group";
  };

  if (resVisibilitySelect) {
    resVisibilitySelect.addEventListener("change", syncResourceGroupVisibility);
  }

  const openResourceModal = ({ visibility = "members", groupId = "", resource = null } = {}) => {
    populateGroupSelect();
    resourceFormError.hidden = true;

    if (resource) {
      resourceModalTitle.textContent = "Edit Resource";
      resIdInput.value = resource.id;
      resTitleInput.value = resource.title || "";
      resCategorySelect.value = resource.category || "doc";
      resVisibilitySelect.value = resource.visibility || "members";
      resGroupSelect.value = resource.group_id || "";
      resUrlInput.value = resource.url || "";
      resDescInput.value = resource.description || "";
      resPinnedInput.checked = Boolean(resource.pinned);
    } else {
      resourceModalTitle.textContent = "Add Resource";
      resourceForm.reset();
      resIdInput.value = "";
      resVisibilitySelect.value = visibility;
      if (groupId) resGroupSelect.value = groupId;
    }

    syncResourceGroupVisibility();
    resourceModal.hidden = false;
    document.body.classList.add("no-scroll");
    resTitleInput.focus();
  };

  if (resourceForm) {
    resourceForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!state.sb) return;
      resourceFormError.hidden = true;

      const id = resIdInput.value.trim();
      const title = resTitleInput.value.trim();
      const category = resCategorySelect.value;
      const visibility = resVisibilitySelect.value;
      const groupId = visibility === "group" ? resGroupSelect.value : null;
      const url = resUrlInput.value.trim();
      const description = resDescInput.value.trim();
      const pinned = resPinnedInput.checked;

      if (!title) {
        resourceFormError.textContent = "Please enter a title.";
        resourceFormError.hidden = false;
        return;
      }

      if (visibility === "group" && !groupId) {
        resourceFormError.textContent = "Please select a Small Group.";
        resourceFormError.hidden = false;
        return;
      }

      if (url && !isSafeUrl(url)) {
        resourceFormError.textContent = "URL must start with https:// or http://";
        resourceFormError.hidden = false;
        return;
      }

      const payload = {
        title,
        category,
        visibility,
        group_id: groupId,
        url,
        description,
        pinned,
      };

      let result;
      if (id) {
        result = await state.sb.from("resources").update(payload).eq("id", id);
      } else {
        payload.created_by = state.profile.id;
        result = await state.sb.from("resources").insert(payload);
      }

      if (result.error) {
        resourceFormError.textContent = result.error.message;
        resourceFormError.hidden = false;
        return;
      }

      closeModal(resourceModal);
      showToast("success", id ? "Resource updated." : "Resource added.");
      await loadPortalData();
    });
  }

  /* ------------------------------------------------------------------------
     ADMIN GROUP ASSIGNMENT MODAL
     ------------------------------------------------------------------------ */
  const openMemberGroupsModal = (userId) => {
    const member = state.allProfiles.find((p) => p.id === userId);
    if (!member) return;

    assignUserIdInput.value = userId;
    memberGroupsSubtitle.textContent = `${member.full_name || member.email} (${member.email})`;

    const currentIds = new Set(
      state.allGroupMembers.filter((gm) => gm.user_id === userId).map((gm) => gm.group_id)
    );

    if (!state.groups.length) {
      assignGroupsCheckboxes.innerHTML = `<p style="color: var(--text-muted);">Create a Small Group first in the Admin Panel.</p>`;
    } else {
      assignGroupsCheckboxes.innerHTML = state.groups
        .map(
          (g) => `
          <label class="checkbox-label">
            <input type="checkbox" name="group_ids" value="${escapeHtml(g.id)}" ${currentIds.has(g.id) ? "checked" : ""} />
            <span><strong>${escapeHtml(groupLabel(g))}</strong></span>
          </label>
        `
        )
        .join("");
    }

    memberGroupsModal.hidden = false;
    document.body.classList.add("no-scroll");
  };

  if (memberGroupsForm) {
    memberGroupsForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!state.sb || !isAdmin()) return;

      const userId = assignUserIdInput.value;
      const checked = Array.from(
        assignGroupsCheckboxes.querySelectorAll('input[name="group_ids"]:checked')
      ).map((input) => input.value);

      // Only what was changed here, so groups assigned elsewhere since this page loaded are kept.
      const before = state.allGroupMembers.filter((gm) => gm.user_id === userId).map((gm) => gm.group_id);
      const removed = before.filter((gid) => !checked.includes(gid));
      const added = checked.filter((gid) => !before.includes(gid));

      if (removed.length) {
        const { error: delErr } = await state.sb
          .from("group_members")
          .delete()
          .eq("user_id", userId)
          .in("group_id", removed);
        if (delErr) {
          showToast("error", delErr.message);
          return;
        }
      }

      if (added.length) {
        const rows = added.map((gid) => ({ group_id: gid, user_id: userId }));
        const { error: insErr } = await state.sb
          .from("group_members")
          .upsert(rows, { onConflict: "group_id,user_id", ignoreDuplicates: true });
        if (insErr) {
          showToast("error", insErr.message);
          return;
        }
      }

      closeModal(memberGroupsModal);
      showToast("success", "Group assignments updated.");
      await loadPortalData();
    });
  }

  /* ------------------------------------------------------------------------
     ADMIN FORMS (PRE-APPROVED EMAILS & SMALL GROUPS)
     ------------------------------------------------------------------------ */
  if (preapproveForm) {
    preapproveForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!state.sb || !isAdmin()) return;
      const email = document.getElementById("pre-email").value.trim().toLowerCase();
      const role = document.getElementById("pre-role").value;
      const note = document.getElementById("pre-note").value.trim();

      if (!email) return;

      const { error } = await state.sb
        .from("preapproved_emails")
        .upsert({ email, role, note }, { onConflict: "email" });

      if (error) {
        showToast("error", error.message);
      } else {
        preapproveForm.reset();
        showToast("success", `Pre-approved ${email} as ${ROLE_LABELS[role]}.`);
        await loadPortalData();
      }
    });
  }

  if (createGroupForm) {
    createGroupForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!state.sb || !isAdmin()) return;
      const name = document.getElementById("group-name").value.trim();
      const description = document.getElementById("group-desc").value.trim();
      if (!name) return;

      const parentId = document.getElementById("group-parent").value;
      const { error } = await state.sb
        .from("groups")
        .insert({ name, description, ...(parentId ? { parent_id: parentId } : {}) });
      if (error) {
        showToast("error", error.message);
      } else {
        createGroupForm.reset();
        showToast("success", `Created group "${name}".`);
        await loadPortalData();
      }
    });
  }

  /* ------------------------------------------------------------------------
     DELEGATED CLICK & CHANGE HANDLERS
     ------------------------------------------------------------------------ */
  document.querySelectorAll(".portal-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      renderTabs();
    });
  });

  if (membersFilterChips) {
    membersFilterChips.addEventListener("click", (event) => {
      const chip = event.target.closest("[data-filter]");
      if (!chip) return;
      state.memberFilter = chip.dataset.filter;
      membersFilterChips.querySelectorAll("[data-filter]").forEach((c) => {
        c.classList.toggle("is-active", c === chip);
      });
      renderMembersResources();
    });
  }

  elApp.addEventListener("click", async (event) => {
    const addBtn = event.target.closest("[data-open-resource-modal]");
    if (addBtn) {
      openResourceModal({
        visibility: addBtn.getAttribute("data-open-resource-modal"),
        groupId: addBtn.getAttribute("data-group-id") || "",
      });
      return;
    }

    const editBtn = event.target.closest("[data-edit-resource]");
    if (editBtn) {
      const res = state.resources.find((r) => r.id === editBtn.getAttribute("data-edit-resource"));
      if (res) openResourceModal({ resource: res });
      return;
    }

    const deleteResBtn = event.target.closest("[data-delete-resource]");
    if (deleteResBtn) {
      const id = deleteResBtn.getAttribute("data-delete-resource");
      if (!window.confirm("Delete this resource?")) return;
      const { error } = await state.sb.from("resources").delete().eq("id", id);
      if (error) showToast("error", error.message);
      else {
        showToast("success", "Resource deleted.");
        await loadPortalData();
      }
      return;
    }

    const approveBtn = event.target.closest("[data-approve-user]");
    if (approveBtn) {
      const userId = approveBtn.getAttribute("data-approve-user");
      const role = approveBtn.getAttribute("data-approve-role") || "member";
      const { error } = await state.sb
        .from("profiles")
        .update({ status: "approved", role })
        .eq("id", userId);
      if (error) showToast("error", error.message);
      else {
        showToast("success", `Member approved as ${ROLE_LABELS[role]}.`);
        await loadPortalData();
      }
      return;
    }

    const suspendBtn = event.target.closest("[data-suspend-user]");
    if (suspendBtn) {
      const userId = suspendBtn.getAttribute("data-suspend-user");
      if (!window.confirm("Suspend this account's portal access?")) return;
      const { error } = await state.sb
        .from("profiles")
        .update({ status: "suspended" })
        .eq("id", userId);
      if (error) showToast("error", error.message);
      else {
        showToast("success", "Account access suspended.");
        await loadPortalData();
      }
      return;
    }

    const groupsBtn = event.target.closest("[data-manage-groups]");
    if (groupsBtn) {
      openMemberGroupsModal(groupsBtn.getAttribute("data-manage-groups"));
      return;
    }

    const delPreBtn = event.target.closest("[data-delete-preapproved]");
    if (delPreBtn) {
      const email = delPreBtn.getAttribute("data-delete-preapproved");
      const { error } = await state.sb.from("preapproved_emails").delete().eq("email", email);
      if (error) showToast("error", error.message);
      else {
        showToast("success", `Removed ${email} from allowlist.`);
        await loadPortalData();
      }
      return;
    }

    const delGroupBtn = event.target.closest("[data-delete-group]");
    if (delGroupBtn) {
      const groupId = delGroupBtn.getAttribute("data-delete-group");
      const name = state.groups.find((g) => g.id === groupId)?.name || "this group";
      const holdsGroups = `${name} still has groups inside it. Delete those groups first.`;
      if (state.groups.some((g) => g.parent_id === groupId)) {
        showToast("error", holdsGroups);
        return;
      }
      if (!window.confirm(
        `Delete ${name}? Its member list, meetings, study materials and resources are deleted too. The people keep their accounts. This cannot be undone.`
      )) return;
      const { error } = await state.sb.from("groups").delete().eq("id", groupId);
      // 23503: a group was added inside it since this page loaded.
      if (error) showToast("error", error.code === "23503" ? holdsGroups : error.message);
      else {
        showToast("success", "Small Group deleted.");
        await loadPortalData();
      }
    }
  });

  elApp.addEventListener("change", async (event) => {
    const roleSelect = event.target.closest("[data-change-role]");
    if (!roleSelect) return;
    const userId = roleSelect.getAttribute("data-change-role");
    const role = roleSelect.value;
    const { error } = await state.sb.from("profiles").update({ role }).eq("id", userId);
    if (error) {
      showToast("error", error.message);
      await loadPortalData();
    } else {
      showToast("success", `Updated privilege tier to ${ROLE_LABELS[role]}.`);
      await loadPortalData();
    }
  });

  /* ------------------------------------------------------------------------
     INITIALIZE SUPABASE CLIENT
     ------------------------------------------------------------------------ */
  const init = async () => {
    if (!supabaseUrl || !supabaseAnonKey) {
      showView("setup");
      return;
    }

    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      showView("auth");
      showAlert(authMessage, "error", "Failed to load authentication library. Please refresh the page.");
      return;
    }

    state.sb = window.supabase.createClient(supabaseUrl, supabaseAnonKey);

    const { data, error } = await state.sb.auth.getSession();
    if (error) {
      showView("auth");
      showAlert(authMessage, "error", error.message);
      return;
    }

    state.session = data.session;
    if (state.session) {
      await loadPortalData();
    } else {
      showView("auth");
    }

    state.sb.auth.onAuthStateChange(async (event, session) => {
      state.session = session;
      if (window.LivingWay && window.LivingWay.refreshNavAuth) {
        window.setTimeout(window.LivingWay.refreshNavAuth, 0);
      }
      if (event === "SIGNED_IN" && session) {
        // Clean hash tokens from URL after OAuth / magic-link redirect
        if (window.location.hash && window.location.hash.includes("access_token")) {
          window.history.replaceState(null, "", window.location.pathname + window.location.search);
        }
        await loadPortalData();
      } else if (event === "SIGNED_OUT") {
        state.profile = null;
        showView("auth");
      }
    });
  };

  init();
})();
