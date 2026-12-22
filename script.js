/* ==========================================================================
   TVPC English Ministry — Vanilla JavaScript Interactions
   Zero dependencies · Ready for Cloudflare Pages
   ========================================================================== */

(() => {
  "use strict";

  const header = document.getElementById("site-header");
  const menuToggle = document.getElementById("menu-toggle");
  const mobileDrawer = document.getElementById("mobile-drawer");
  const drawerBackdrop = document.getElementById("drawer-backdrop");
  const drawerCloseBtn = document.getElementById("drawer-close");

  const visitModal = document.getElementById("visit-modal");
  const visitModalTitle = document.getElementById("visit-modal-title");
  const visitModalSubtitle = document.getElementById("visit-modal-subtitle");
  const visitTabButtons = Array.from(document.querySelectorAll("[data-modal-tab]"));
  const visitForm = document.getElementById("visit-form");
  const contactForm = document.getElementById("contact-form");
  const visitError = document.getElementById("visit-error");
  const contactError = document.getElementById("contact-error");
  const visitSuccess = document.getElementById("visit-success");
  const successTitle = document.getElementById("success-title");
  const successText = document.getElementById("success-text");

  const yearEl = document.getElementById("current-year");
  let lastFocusedElement = null;

  /* ------------------------------------------------------------------------
     1. HEADER SCROLL STATE (Transparent on Home Hero -> Solid White)
     ------------------------------------------------------------------------ */
  const updateHeaderState = () => {
    if (!header || header.classList.contains("site-header--solid")) return;
    header.classList.toggle("is-scrolled", window.scrollY > 36);
  };

  let scrollTicking = false;
  window.addEventListener(
    "scroll",
    () => {
      if (!scrollTicking) {
        window.requestAnimationFrame(() => {
          updateHeaderState();
          scrollTicking = false;
        });
        scrollTicking = true;
      }
    },
    { passive: true }
  );

  updateHeaderState();

  /* ------------------------------------------------------------------------
     2. MOBILE HAMBURGER DRAWER
     ------------------------------------------------------------------------ */
  const openDrawer = () => {
    if (!mobileDrawer || !drawerBackdrop || !menuToggle) return;
    lastFocusedElement = document.activeElement;
    drawerBackdrop.hidden = false;
    mobileDrawer.setAttribute("aria-hidden", "false");
    menuToggle.setAttribute("aria-expanded", "true");
    document.body.classList.add("no-scroll");

    requestAnimationFrame(() => {
      drawerBackdrop.classList.add("is-open");
      mobileDrawer.classList.add("is-open");
      if (drawerCloseBtn) drawerCloseBtn.focus();
    });
  };

  const closeDrawer = (restoreFocus = true) => {
    if (!mobileDrawer || !drawerBackdrop || !menuToggle) return;
    drawerBackdrop.classList.remove("is-open");
    mobileDrawer.classList.remove("is-open");
    mobileDrawer.setAttribute("aria-hidden", "true");
    menuToggle.setAttribute("aria-expanded", "false");

    if (!visitModal || visitModal.hidden) {
      document.body.classList.remove("no-scroll");
    }

    window.setTimeout(() => {
      if (!mobileDrawer.classList.contains("is-open")) {
        drawerBackdrop.hidden = true;
      }
    }, 280);

    if (restoreFocus && lastFocusedElement instanceof HTMLElement) {
      lastFocusedElement.focus();
    }
  };

  if (menuToggle) {
    menuToggle.addEventListener("click", openDrawer);
  }
  if (drawerCloseBtn) {
    drawerCloseBtn.addEventListener("click", () => closeDrawer(true));
  }
  if (drawerBackdrop) {
    drawerBackdrop.addEventListener("click", () => closeDrawer(true));
  }

  document.querySelectorAll("[data-drawer-close]").forEach((el) => {
    el.addEventListener("click", () => {
      const opensModal = el.hasAttribute("data-open-visit-modal");
      closeDrawer(!opensModal);
    });
  });

  /* ------------------------------------------------------------------------
     3. PLAN A VISIT / CONTACT MODAL (Home Page)
     ------------------------------------------------------------------------ */
  const closeVisitModal = (restoreFocus = true) => {
    if (!visitModal) return;
    visitModal.hidden = true;
    if (!mobileDrawer || !mobileDrawer.classList.contains("is-open")) {
      document.body.classList.remove("no-scroll");
    }
    if (restoreFocus && lastFocusedElement instanceof HTMLElement) {
      lastFocusedElement.focus();
      lastFocusedElement = null;
    }
  };

  const setVisitModalMode = (mode) => {
    if (!visitForm || !contactForm || !visitSuccess) return;
    const isContact = mode === "contact";

    visitSuccess.hidden = true;
    if (visitError) visitError.hidden = true;
    if (contactError) contactError.hidden = true;

    visitForm.hidden = isContact;
    contactForm.hidden = !isContact;

    if (visitModalTitle) {
      visitModalTitle.textContent = isContact ? "Contact Us" : "Plan A Visit";
    }
    if (visitModalSubtitle) {
      visitModalSubtitle.textContent = isContact
        ? "Send us a message and our team will get back to you soon."
        : "Let us know you're coming and we'll be glad to welcome you.";
    }

    visitTabButtons.forEach((btn) => {
      const active = btn.dataset.modalTab === (isContact ? "contact" : "visit");
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
  };

  const openVisitModal = (mode = "visit") => {
    if (!visitModal) return;
    lastFocusedElement = document.activeElement;
    setVisitModalMode(mode);
    visitModal.hidden = false;
    document.body.classList.add("no-scroll");

    const firstInput =
      mode === "contact"
        ? document.getElementById("contact-name")
        : document.getElementById("visit-name");
    if (firstInput) {
      window.setTimeout(() => firstInput.focus(), 40);
    }
  };

  document.querySelectorAll("[data-open-visit-modal]").forEach((trigger) => {
    trigger.addEventListener("click", () => {
      const mode = trigger.getAttribute("data-open-visit-modal") || "visit";
      openVisitModal(mode);
    });
  });

  document.querySelectorAll("[data-modal-close]").forEach((el) => {
    el.addEventListener("click", () => closeVisitModal(true));
  });

  visitTabButtons.forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      setVisitModalMode(tabBtn.dataset.modalTab || "visit");
    });
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (visitModal && !visitModal.hidden) {
      closeVisitModal(true);
    } else if (mobileDrawer && mobileDrawer.classList.contains("is-open")) {
      closeDrawer(true);
    }
  });

  const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

  if (visitForm) {
    visitForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const formData = new FormData(visitForm);
      const name = String(formData.get("name") || "").trim();
      const email = String(formData.get("email") || "").trim();
      const guests = String(formData.get("guests") || "");

      if (!name) {
        visitError.textContent = "Please enter your name.";
        visitError.hidden = false;
        document.getElementById("visit-name").focus();
        return;
      }

      if (!isValidEmail(email)) {
        visitError.textContent = "Please enter a valid email address.";
        visitError.hidden = false;
        document.getElementById("visit-email").focus();
        return;
      }

      visitError.hidden = true;
      visitForm.hidden = true;
      successTitle.textContent = `See You Soon, ${name.split(" ")[0]}!`;
      successText.textContent = `We look forward to welcoming ${guests.toLowerCase()}. A confirmation note has been prepared for ${email}.`;
      visitSuccess.hidden = false;
      visitForm.reset();
    });
  }

  if (contactForm) {
    contactForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const formData = new FormData(contactForm);
      const name = String(formData.get("name") || "").trim();
      const email = String(formData.get("email") || "").trim();
      const message = String(formData.get("message") || "").trim();

      if (!name) {
        contactError.textContent = "Please enter your name.";
        contactError.hidden = false;
        document.getElementById("contact-name").focus();
        return;
      }

      if (!isValidEmail(email)) {
        contactError.textContent = "Please enter a valid email address.";
        contactError.hidden = false;
        document.getElementById("contact-email").focus();
        return;
      }

      if (message.length < 4) {
        contactError.textContent = "Please enter a brief message.";
        contactError.hidden = false;
        document.getElementById("contact-message").focus();
        return;
      }

      contactError.hidden = true;
      contactForm.hidden = true;
      successTitle.textContent = "Message Sent!";
      successText.textContent = `Thank you, ${name.split(" ")[0]}. We received your message and will reply to ${email}.`;
      visitSuccess.hidden = false;
      contactForm.reset();
    });
  }

  /* ------------------------------------------------------------------------
     4. DYNAMIC FOOTER YEAR
     ------------------------------------------------------------------------ */
  if (yearEl) {
    yearEl.textContent = String(new Date().getFullYear());
  }

  /* ------------------------------------------------------------------------
     5. SIGN IN / MEMBERS BUTTON
     Shows "Members" on every page while a member is signed in, and "Sign In"
     otherwise. Supabase keeps the signed-in session in this browser's
     localStorage under "sb-<project>-auth-token"; reading it here means the
     public pages do not need to load the Supabase library.
     ------------------------------------------------------------------------ */
  const hasMemberSession = () => {
    try {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i) || "";
        if (!/^sb-.+-auth-token$/.test(key)) continue;
        const session = JSON.parse(window.localStorage.getItem(key) || "null");
        if (session && (session.access_token || session.refresh_token)) return true;
      }
    } catch {
      /* Storage unavailable or unreadable: treat as signed out. */
    }
    return false;
  };

  const refreshNavAuth = () => {
    const signedIn = hasMemberSession();
    document.querySelectorAll(".nav-signin-btn").forEach((link) => {
      link.textContent = signedIn ? "Members" : "Sign In";
    });
    document.querySelectorAll(".drawer-signin-wrap a").forEach((link) => {
      link.textContent = signedIn ? "Members Portal" : "Member Sign In";
    });
  };

  refreshNavAuth();
  // Signing in or out in another tab, or returning to this page with Back.
  window.addEventListener("storage", refreshNavAuth);
  window.addEventListener("pageshow", refreshNavAuth);
  // members.js and sermons.js call this when the session changes on their page.
  window.LivingWay = Object.assign(window.LivingWay || {}, { refreshNavAuth });

  /* ------------------------------------------------------------------------
     6. DIRECTIONS BUTTON (Join Us page)
     Shows or hides the map under the Sunday time. The map is only loaded
     from Google the first time it is opened.
     ------------------------------------------------------------------------ */
  const directionsToggle = document.getElementById("directions-toggle");
  const directionsPanel = document.getElementById("directions-panel");
  const directionsHint = document.getElementById("directions-hint");

  if (directionsToggle && directionsPanel) {
    directionsToggle.addEventListener("click", () => {
      const opening = directionsPanel.hidden;
      if (opening) {
        const frame = directionsPanel.querySelector("iframe[data-src]");
        if (frame && !frame.getAttribute("src")) frame.setAttribute("src", frame.dataset.src);
      }
      directionsPanel.hidden = !opening;
      directionsToggle.setAttribute("aria-expanded", String(opening));
      if (directionsHint) directionsHint.textContent = opening ? "Hide map" : "Show map";
      if (opening) directionsPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  /* ------------------------------------------------------------------------
     7. USAGE COUNTING
     usage.js counts page views for the statistics page (stats.html). Loaded
     last so it never slows down the page.
     ------------------------------------------------------------------------ */
  window.addEventListener("load", () => {
    const usage = document.createElement("script");
    usage.src = "usage.js";
    document.head.appendChild(usage);
  });
})();
