// Dropdown customizado por aprimoramento progressivo de <select>.
// O <select> nativo continua sendo a fonte de verdade (valor, form, eventos).
(function () {
  let uid = 0;
  let openInstance = null;

  function enhance(select) {
    if (select.dataset.ddEnhanced) return;
    select.dataset.ddEnhanced = "true";
    if (select.required) {
      select.required = false;
      select.dataset.ddRequired = "true";
    }

    const wrapper = document.createElement("div");
    wrapper.className = "dd";

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "dd-trigger";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    const label = document.createElement("span");
    label.className = "dd-label";
    trigger.append(label);

    const popup = document.createElement("div");
    popup.className = "dd-popup";
    popup.setAttribute("role", "listbox");
    popup.hidden = true;

    select.after(wrapper);
    wrapper.append(select, trigger, popup);
    select.classList.add("dd-native");

    let optionEls = [];
    let activeIndex = -1;
    let typeBuffer = "";
    let typeTimer = null;

    function selectedOption() {
      return select.options[select.selectedIndex] || null;
    }
    function syncLabel() {
      const opt = selectedOption();
      label.textContent = opt ? opt.text : "Selecione...";
      label.classList.toggle("dd-placeholder", !opt || opt.value === "");
    }
    function updateDisabled() {
      trigger.disabled = select.disabled;
      wrapper.classList.toggle("dd-disabled", select.disabled);
    }

    function buildPopup() {
      popup.replaceChildren();
      optionEls = [];
      Array.from(select.children).forEach(child => {
        if (child.tagName === "OPTGROUP") {
          const group = document.createElement("div");
          group.className = "dd-group";
          group.textContent = child.label;
          popup.append(group);
          Array.from(child.children).forEach(addOption);
        } else if (child.tagName === "OPTION") {
          addOption(child);
        }
      });
      markSelected();
    }

    function addOption(opt) {
      const el = document.createElement("div");
      el.className = "dd-option";
      el.id = `dd-opt-${++uid}`;
      el.setAttribute("role", "option");
      el.textContent = opt.text;
      el.dataset.value = opt.value;
      if (opt.value === "") el.classList.add("dd-option-placeholder");
      if (opt.disabled) el.classList.add("dd-option-disabled");
      el.addEventListener("click", () => {
        if (opt.disabled) { select.dispatchEvent(new CustomEvent("dd:blocked", { detail: { value: opt.value } })); return; }
        choose(opt.value);
      });
      popup.append(el);
      optionEls.push({ value: opt.value, text: opt.text, el, disabled: Boolean(opt.disabled) });
    }

    function markSelected() {
      optionEls.forEach(option => option.el.setAttribute("aria-selected", String(option.value === select.value)));
    }

    function choose(value) {
      if (select.value !== value) {
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
      syncLabel();
      markSelected();
      close();
      trigger.focus();
    }

    function setActive(index) {
      if (!optionEls.length) return;
      activeIndex = Math.max(0, Math.min(index, optionEls.length - 1));
      optionEls.forEach((option, i) => option.el.classList.toggle("dd-active", i === activeIndex));
      const active = optionEls[activeIndex].el;
      trigger.setAttribute("aria-activedescendant", active.id);
      active.scrollIntoView({ block: "nearest" });
    }

    function open() {
      if (select.disabled) return;
      if (openInstance && openInstance !== instance) openInstance.close();
      openInstance = instance;
      buildPopup();
      popup.classList.remove("dd-up");
      popup.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      wrapper.classList.add("dd-open");
      // Abre para cima quando nao ha espaco suficiente abaixo (evita barra na pagina).
      const rect = trigger.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      if (spaceBelow < popup.offsetHeight + 12 && rect.top > spaceBelow) popup.classList.add("dd-up");
      const selected = optionEls.findIndex(option => option.value === select.value);
      setActive(selected >= 0 ? selected : 0);
      document.addEventListener("click", onDocClick, true);
    }
    function close() {
      if (popup.hidden) return;
      popup.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      trigger.removeAttribute("aria-activedescendant");
      wrapper.classList.remove("dd-open");
      if (openInstance === instance) openInstance = null;
      document.removeEventListener("click", onDocClick, true);
    }
    function onDocClick(event) { if (!wrapper.contains(event.target)) close(); }

    function typeahead(key) {
      clearTimeout(typeTimer);
      typeBuffer += key.toLowerCase();
      typeTimer = setTimeout(() => { typeBuffer = ""; }, 600);
      const match = optionEls.findIndex(option => !option.disabled && option.text.toLowerCase().startsWith(typeBuffer));
      if (match >= 0) setActive(match);
    }

    trigger.addEventListener("click", () => { popup.hidden ? open() : close(); });
    trigger.addEventListener("keydown", event => {
      if (select.disabled) return;
      if (popup.hidden) {
        if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) { event.preventDefault(); open(); }
        return;
      }
      switch (event.key) {
        case "ArrowDown": event.preventDefault(); setActive(activeIndex + 1); break;
        case "ArrowUp": event.preventDefault(); setActive(activeIndex - 1); break;
        case "Home": event.preventDefault(); setActive(0); break;
        case "End": event.preventDefault(); setActive(optionEls.length - 1); break;
        case "Enter":
        case " ":
          event.preventDefault();
          if (optionEls[activeIndex]) {
            if (optionEls[activeIndex].disabled) select.dispatchEvent(new CustomEvent("dd:blocked", { detail: { value: optionEls[activeIndex].value } }));
            else choose(optionEls[activeIndex].value);
          }
          break;
        case "Escape": event.preventDefault(); close(); break;
        case "Tab": close(); break;
        default: if (event.key.length === 1) { event.preventDefault(); typeahead(event.key); }
      }
    });

    select.addEventListener("change", () => { syncLabel(); markSelected(); });
    const observer = new MutationObserver(() => {
      updateDisabled();
      if (!popup.hidden) buildPopup();
      syncLabel();
    });
    observer.observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });

    const instance = { open, close };
    syncLabel();
    updateDisabled();
  }

  function enhanceAll(root = document) {
    root.querySelectorAll("select:not([data-dd-enhanced])").forEach(enhance);
  }

  window.enhanceSelects = enhanceAll;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => enhanceAll());
  } else {
    enhanceAll();
  }
})();
