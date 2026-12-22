/* ==========================================================================
   Living Way — Usage counting (loaded on every page by script.js)
   Tells the database that a page was opened, whether it starts a new visit, and
   (for signed-in members) that they are here, so sign-ins can be counted. See
   supabase/007_usage_stats.sql for exactly what is kept. The results are shown
   to Pastors / Admins on stats.html. The iPhone app reports the same way
   (SupabaseService.trackScreen).
   Nothing is counted when the site is run locally for testing. Any failure is
   ignored: counting must never get in a visitor's way.
   ========================================================================== */

(() => {
  "use strict";

  const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|)$/.test(window.location.hostname);
  if (LOCAL && !window.LW_TEST_USAGE) return;
  if (navigator.webdriver && !window.LW_TEST_USAGE) return; // automated browsers

  const VISIT_GAP = 30 * 60 * 1000;
  const LAST_ACTIVE = "lw-usage-active";
  const LAST_SESSION = "lw-usage-session";
  const SUPABASE_JS = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";

  const loadScript = (src) =>
    new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });

  const store = {
    get(key) {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        /* Not available: every page then counts as a new visit. */
      }
    },
  };

  const savedSession = () => {
    try {
      const key = Object.keys(window.localStorage).find((name) => /^sb-.+-auth-token$/.test(name));
      return key ? JSON.parse(window.localStorage.getItem(key)) : null;
    } catch {
      return null;
    }
  };

  const sessionId = (token) => {
    try {
      const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(atob(part)).session_id || null;
    } catch {
      return null;
    }
  };

  const getConfig = async () => {
    if (!window.LIVING_WAY_AUTH_CONFIG) await loadScript("supabase-config.js");
    const config = window.LIVING_WAY_AUTH_CONFIG;
    return { url: config.supabaseUrl.trim().replace(/\/+$/, ""), key: config.supabaseAnonKey.trim() };
  };

  // The member's access pass, renewed first if it has expired; null when not signed in.
  const memberToken = async ({ url, key }) => {
    const session = savedSession();
    if (!session || !session.access_token) return null;
    if (session.expires_at * 1000 > Date.now() + 10000) return session.access_token;
    if (!window.supabase) await loadScript(SUPABASE_JS);
    const { data } = await window.supabase.createClient(url, key).auth.getSession();
    return data && data.session ? data.session.access_token : null;
  };

  const send = async (page, newVisit) => {
    const config = await getConfig();
    let token = null;
    try {
      token = await memberToken(config);
    } catch {
      /* Count the page anyway, without the member. */
    }
    const response = await fetch(`${config.url}/rest/v1/rpc/track_usage`, {
      method: "POST",
      headers: {
        apikey: config.key,
        Authorization: `Bearer ${token || config.key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_platform: "web", p_page: page, p_new_visit: newVisit }),
      keepalive: true, // still sent if the visitor moves to another page straight away
    });
    if (response.ok && token) store.set(LAST_SESSION, sessionId(token) || "");
  };

  // members.js calls this once someone is signed in, since that happens without a new page.
  const recordLogin = async () => {
    try {
      const session = savedSession();
      const id = session ? sessionId(session.access_token || "") : null;
      if (id && id !== store.get(LAST_SESSION)) await send(null, false);
    } catch {
      /* ignore */
    }
  };
  window.LivingWay = Object.assign(window.LivingWay || {}, { recordLogin });

  const countPage = async () => {
    const page = window.location.pathname.split("/").pop().replace(/\.html$/, "") || "index";
    if (page === "stats") return;
    const now = Date.now();
    const newVisit = now - Number(store.get(LAST_ACTIVE) || 0) > VISIT_GAP;
    store.set(LAST_ACTIVE, String(now));
    try {
      await send(page === "index" ? "home" : page, newVisit);
    } catch {
      /* ignore */
    }
  };

  countPage();
})();
