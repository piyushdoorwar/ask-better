// Opt in to the hidden-until-revealed styling only now that this script is
// running. If it never loads, the CSS leaves the content visible.
document.documentElement.classList.add("js-reveal");

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

// ── Mobile nav ────────────────────────────────────────────────────────────
(function () {
  const topbar = document.querySelector(".topbar");
  const toggle = topbar && topbar.querySelector(".nav-toggle");
  if (!toggle) return;

  const setOpen = (open) => {
    topbar.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  };

  toggle.addEventListener("click", () => setOpen(!topbar.classList.contains("open")));
  topbar.querySelectorAll(".nav a").forEach((link) => link.addEventListener("click", () => setOpen(false)));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && topbar.classList.contains("open")) {
      setOpen(false);
      toggle.focus();
    }
  });
})();

// ── Scroll reveal ─────────────────────────────────────────────────────────
(function () {
  const targets = document.querySelectorAll("[data-reveal]");
  const revealAll = () => targets.forEach((el) => el.classList.add("revealed"));

  if (!("IntersectionObserver" in window) || reducedMotion.matches) {
    revealAll();
    return;
  }

  const obs = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("revealed");
          obs.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12 }
  );
  targets.forEach((el) => obs.observe(el));
})();

// The HTML starts at the preview so the example also works without JS.
// Keep one pending step. Offscreen demos and background tabs use no timers.
(function () {
  const mock = document.getElementById("mock");
  if (!mock || !("IntersectionObserver" in window)) return;

  const prompt = mock.querySelector("#mockPrompt");
  const preview = mock.querySelector(".preview-text");
  const refinement = mock.querySelector(".preview-refine span");
  const request = refinement.textContent;
  const control = mock.querySelector("#demoControl");
  const original = prompt.textContent;
  const rewrite = preview.textContent;
  const short = "Write a Q2 stakeholder email covering milestones, blockers and next steps.";

  function* demo() {
    while (true) {
      yield 2600;
      mock.classList.add("refining");
      yield 550;
      preview.textContent = short;
      refinement.textContent = "Describe a change…";
      mock.classList.remove("refining");
      mock.classList.add("refined");
      yield 2300;
      mock.classList.add("accepting");
      yield 350;
      prompt.textContent = short;
      mock.classList.remove("accepting", "previewing");
      yield 2700;
      mock.classList.remove("refined");
      preview.textContent = rewrite;
      refinement.textContent = request;
      prompt.classList.add("typing");
      for (let i = 1; i <= original.length; i++) {
        prompt.textContent = original.slice(0, i);
        yield 34;
      }
      prompt.classList.remove("typing");
      yield 550;
      mock.classList.add("optimizing");
      yield 400;
      mock.classList.remove("optimizing");
      mock.classList.add("previewing");
    }
  }

  let steps = demo();
  let visible = false;
  let paused = false;
  let timer;
  let due;
  let remaining = 0;

  function advance() {
    remaining = steps.next().value;
    due = performance.now() + remaining;
    timer = setTimeout(advance, remaining);
  }

  function syncPlayback() {
    const play = visible && !document.hidden && !paused && !reducedMotion.matches;
    mock.classList.toggle("playing", play);
    control.hidden = reducedMotion.matches;
    control.textContent = paused ? "Play demo" : "Pause demo";
    if (!play && timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
      remaining = Math.max(0, due - performance.now());
    } else if (play && timer === undefined) {
      due = performance.now() + remaining;
      timer = setTimeout(advance, remaining);
    }
  }

  control.addEventListener("click", () => {
    paused = !paused;
    syncPlayback();
  });
  reducedMotion.addEventListener("change", () => {
    syncPlayback();
    if (reducedMotion.matches) {
      steps = demo();
      remaining = 0;
      mock.classList.remove("optimizing", "refining", "refined", "accepting");
      mock.classList.add("previewing");
      prompt.classList.remove("typing");
      prompt.textContent = original;
      preview.textContent = rewrite;
      refinement.textContent = request;
    }
  });
  document.addEventListener("visibilitychange", syncPlayback);
  const observer = new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].isIntersecting;
    syncPlayback();
  });
  observer.observe(mock);
})();

// ── Support modal ─────────────────────────────────────────────────────────
(function () {
  const openBtn = document.getElementById("footerSupportBtn");
  const modal = document.getElementById("supportModal");
  const closeBtn = document.getElementById("closeSupportModal");
  if (!openBtn || !modal) return;

  const close = () => {
    modal.hidden = true;
    document.body.style.overflow = "";
    openBtn.focus();
  };

  openBtn.addEventListener("click", () => {
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    if (closeBtn) closeBtn.focus();
  });
  if (closeBtn) closeBtn.addEventListener("click", close);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.hidden) close();
  });
})();
