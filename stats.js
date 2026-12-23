/* ==========================================================================
   Living Way — Usage statistics (stats.html), for Pastors / Admins only
   Reads `get_usage_stats` (supabase/007_usage_stats.sql). The database refuses
   to answer anyone who is not an approved Pastor / Admin.
   ========================================================================== */

(() => {
  "use strict";

  const config = window.LIVING_WAY_AUTH_CONFIG || {};
  const byId = (id) => document.getElementById(id);
  const status = byId("stats-status");
  const report = byId("stats-report");
  const period = byId("stats-period");
  if (!status || !report) return;

  const PAGE_NAMES = {
    web: {
      home: "Home", about: "About Us", "our-pastor": "Our Pastor", "our-ministries": "Our Ministries",
      "join-us": "Join Us", events: "Events", event: "Event details", contact: "Contact", members: "Members / Sign In", sunday: "Sunday Planner", praise: "Praise Team", "my-groups": "My Small Groups",
      sermons: "Sermons", "worship-media": "Worship & Media", "small-groups": "Small Groups", cya: "CYA",
      "generations-together": "Generations Together", "reaching-out": "Reaching Out",
      fellowship: "Fellowship", "care-prayer": "Care & Prayer", other: "Other",
    },
    ios: { home: "Home", fellowship: "Fellowship sign-ups", sermons: "Sermons", events: "Events", groups: "Groups", other: "Other" },
  };

  let sb = null;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const number = (value) => Number(value || 0).toLocaleString("en-US");
  const showDate = (value) =>
    value
      ? new Date(value).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" })
      : "Not yet";

  const showStatus = (message, withSignIn) => {
    status.textContent = message;
    if (withSignIn) {
      const link = el("a", "text-link", "Sign in");
      link.href = "members.html";
      status.append(" ", link);
    }
    status.hidden = false;
    report.hidden = true;
  };

  const fillTable = (id, rows, empty) => {
    const body = byId(id);
    if (!rows.length) {
      const cell = el("td", "stats-empty", empty);
      cell.colSpan = body.parentNode.querySelectorAll("thead th").length;
      const row = el("tr");
      row.appendChild(cell);
      body.replaceChildren(row);
      return;
    }
    body.replaceChildren(
      ...rows.map((cells) => {
        const row = el("tr");
        cells.forEach((cell, i) => row.appendChild(el("td", i ? "stats-number" : "", cell)));
        return row;
      })
    );
  };

  const render = (data) => {
    byId("stat-web-visits").textContent = number(data.visits.web);
    byId("stat-ios-visits").textContent = number(data.visits.ios);
    byId("stat-views").textContent = number(Number(data.views.web || 0) + Number(data.views.ios || 0));
    byId("stat-logins").textContent = number(Number(data.logins.web || 0) + Number(data.logins.ios || 0));
    byId("stats-since").textContent = data.first_day
      ? `Counting started ${showDate(`${data.first_day}T12:00:00Z`)}.`
      : "Nothing has been counted yet.";

    ["web", "ios"].forEach((platform) => {
      fillTable(
        `stats-${platform}-pages`,
        data.pages
          .filter((row) => row.platform === platform)
          .map((row) => [PAGE_NAMES[platform][row.page] || row.page, number(row.views)]),
        platform === "web" ? "No page views in this period." : "No app use in this period."
      );
    });

    const members = byId("stats-members");
    fillTable(
      "stats-members",
      data.members.map((m) => [
        m.name || m.email, number(m.logins), number(m.visits_web), number(m.visits_ios), showDate(m.last_visit),
      ]),
      "No members yet."
    );
    data.members.forEach((m, i) => {
      if (m.name) members.rows[i].cells[0].appendChild(el("span", "stats-email", m.email));
    });

    status.hidden = true;
    report.hidden = false;
  };

  const load = async () => {
    const days = period.value === "all" ? null : Number(period.value);
    const { data, error } = await sb.rpc("get_usage_stats", { p_days: days });
    if (error) {
      if (error.code === "42501") showStatus("Usage statistics are available to Pastors / Admins only.");
      else if (error.code === "PGRST202") showStatus("supabase/007_usage_stats.sql needs to be run in Supabase first.");
      else showStatus(`Statistics could not be loaded: ${error.message}`);
      return;
    }
    render(data);
  };

  const init = async () => {
    if (!window.supabase || !config.supabaseUrl) {
      showStatus("Statistics are not available right now.");
      return;
    }
    sb = window.supabase.createClient(config.supabaseUrl.trim(), config.supabaseAnonKey.trim());
    const { data } = await sb.auth.getSession();
    if (!data || !data.session) {
      showStatus("Please sign in as a Pastor / Admin to see usage statistics.", true);
      return;
    }
    period.addEventListener("change", load);
    await load();
  };

  init().catch((error) => showStatus(`Statistics could not be loaded: ${error.message}`));
})();
