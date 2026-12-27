function initCustomSelects() {
  document.querySelectorAll('.csel').forEach(shell => buildCustomSelect(shell));
}

function buildCustomSelect(shell) {
  const select = shell.querySelector('select');
  if (!select) return;

  // Settings can refresh while the page is open. Reuse the trigger, focus
  // and listeners instead of attaching more document handlers each time.
  if (shell._rebuildCustomSelect) {
    shell._rebuildCustomSelect();
    return;
  }

  // Trigger button
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'csel-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.innerHTML =
    '<span class="csel-val"></span>' +
    '<span class="csel-chevron-sep"></span>' +
    '<svg class="csel-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg>';

  // Panel
  const panel = document.createElement('div');
  panel.className = 'csel-panel';
  panel.setAttribute('role', 'listbox');
  panel.hidden = true;
  panel.id = select.id + "-list";
  trigger.setAttribute("aria-controls", panel.id);
  trigger.setAttribute("role", "combobox");
  const label = select.labels?.[0];
  if (label) {
    label.id ||= select.id + "-label";
    trigger.setAttribute("aria-labelledby", label.id);
    panel.setAttribute("aria-labelledby", label.id);
    label.addEventListener("click", () => trigger.focus());
  }

  shell.insertBefore(trigger, select);
  shell.insertBefore(panel, select);

  function buildOptions() {
    panel.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const child of select.children) {
      if (child.tagName === 'OPTGROUP') {
        const grp = document.createElement('div');
        grp.className = 'csel-group';
        grp.textContent = child.label;
        frag.appendChild(grp);
        for (const opt of child.children) frag.appendChild(makeItem(opt));
      } else if (child.tagName === 'OPTION') {
        frag.appendChild(makeItem(child));
      }
    }
    panel.appendChild(frag);
  }

  function makeItem(opt) {
    const item = document.createElement('div');
    item.className = 'csel-item';
    item.id = select.id + '-option-' + opt.index;
    item.dataset.value = opt.value;
    if (opt.title) item.title = opt.title;
    item.setAttribute('role', 'option');
    if (opt.dataset.icon) {
      const img = document.createElement('img');
      img.className = 'csel-icon';
      img.src = opt.dataset.icon;
      img.alt = '';
      img.setAttribute('aria-hidden', 'true');
      const sep = document.createElement('span');
      sep.className = 'csel-sep';
      const txt = document.createElement('span');
      txt.textContent = opt.textContent;
      item.appendChild(img);
      item.appendChild(sep);
      item.appendChild(txt);
    } else {
      item.textContent = opt.textContent;
    }
    item.addEventListener('click', () => {
      select.value = opt.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      syncSelected();
      close();
    });
    return item;
  }

  function syncSelected() {
    const val = select.value;
    const selOpt = select.options[select.selectedIndex];
    trigger.title = selOpt?.title || '';
    trigger.querySelector('.csel-val').textContent = selOpt ? selOpt.textContent : '';
    // Update icon + sep in trigger
    trigger.querySelectorAll('.csel-icon, .csel-sep').forEach(el => el.remove());
    if (selOpt && selOpt.dataset.icon) {
      const sep = document.createElement('span');
      sep.className = 'csel-sep';
      const img = document.createElement('img');
      img.className = 'csel-icon';
      img.src = selOpt.dataset.icon;
      img.alt = '';
      img.setAttribute('aria-hidden', 'true');
      trigger.prepend(sep);
      trigger.prepend(img);
    }
    panel.querySelectorAll('.csel-item').forEach(item => {
      const active = item.dataset.value === val;
      item.classList.toggle('is-selected', active);
      item.setAttribute('aria-selected', String(active));
    });
  }

  function open() {
    if (select.disabled) return;
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    shell.classList.add('is-open');
    // Flip the panel above the trigger when it would otherwise overflow the
    // bottom of the popup (which forces a scrollbar).
    shell.classList.remove('csel--up');
    const rect = trigger.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const above = spaceBelow < Math.min(panel.scrollHeight, 220) + 10 && rect.top > spaceBelow;
    shell.classList.toggle("csel--up", above);
    panel.style.maxHeight = Math.min(220, Math.max(60, (above ? rect.top : spaceBelow) - 10)) + "px";
    highlight(Math.max(0, select.selectedIndex));
  }

  let cursor = -1;
  function highlight(index) {
    const items = panel.querySelectorAll(".csel-item");
    if (!items.length) return;
    cursor = Math.max(0, Math.min(items.length - 1, index));
    items.forEach((item, i) => item.classList.toggle("is-current", i === cursor));
    trigger.setAttribute("aria-activedescendant", items[cursor].id);
    items[cursor].scrollIntoView({ block: "nearest" });
  }

  trigger.addEventListener("keydown", (event) => {
    if (event.key === "Tab") return close();
    if (panel.hidden && !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    if (!["ArrowUp", "ArrowDown", "Home", "End", "Escape", "Enter", " "].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (panel.hidden) open();
    if (event.key === "Escape") return close();
    if (event.key === "Enter" || event.key === " ") {
      panel.querySelector(".is-current")?.click();
      return;
    }
    if (event.key === "Home") highlight(0);
    else if (event.key === "End") highlight(select.options.length - 1);
    else highlight(cursor + (event.key === "ArrowDown" ? 1 : -1));
  });

  function close() {
    panel.hidden = true;
    trigger.removeAttribute("aria-activedescendant");
    trigger.setAttribute('aria-expanded', 'false');
    shell.classList.remove('is-open', 'csel--up');
  }

  // Mirror the native <select>'s disabled state onto the custom UI.
  function syncDisabled() {
    const disabled = !!select.disabled;
    trigger.disabled = disabled;
    shell.classList.toggle('csel--disabled', disabled);
    if (disabled) close();
  }

  trigger.addEventListener('click', () => {
    panel.hidden ? open() : close();
  });

  panel.addEventListener("mousedown", (event) => event.preventDefault());
  trigger.addEventListener("blur", close);
  document.addEventListener('click', e => {
    if (!shell.contains(e.target)) close();
  });

  buildOptions();
  syncSelected();
  syncDisabled();

  // The provider catalogue and custom presets can change after startup.
  shell._rebuildCustomSelect = () => {
    close();
    buildOptions();
    syncSelected();
    syncDisabled();
  };
  shell._syncCustomSelectDisabled = syncDisabled;
}
