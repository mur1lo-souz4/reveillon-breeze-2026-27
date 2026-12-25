const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

const state = { registrationOpen: false, ownRegistration: null, storageReady: false };
let foodItems = [];

function getDeviceId() {
  let id = localStorage.getItem("breeze-device-id");
  if (!/^[a-f0-9]{64}$/i.test(id || "")) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    id = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
    localStorage.setItem("breeze-device-id", id);
  }
  return id;
}

const DEVICE_ID = getDeviceId();

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(toast.timeout);
  toast.timeout = setTimeout(() => element.classList.remove("show"), 3500);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...options.headers, "X-Device-Id": DEVICE_ID },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Nao foi possivel concluir a operacao.");
  return data;
}

function escapeHtml(value) {
  const element = document.createElement("div");
  element.textContent = String(value);
  return element.innerHTML;
}

function activateTab(name, updateLocation = true) {
  const panel = document.getElementById(name);
  if (!panel) return;
  $$(".tab-panel").forEach(item => {
    const active = item === panel;
    item.classList.toggle("active", active);
    item.hidden = !active;
  });
  $$("[role='tab']").forEach(tab => {
    const selected = tab.dataset.tab === name;
    tab.setAttribute("aria-selected", String(selected));
    tab.classList.toggle("active", selected);
    tab.tabIndex = selected ? 0 : -1;
  });
  if (updateLocation) {
    history.replaceState(null, "", `#${name}`);
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function participantEntry(row, label) {
  const registrationName = label ? `${label} ${row.name}` : row.name;
  const companionPanelId = `companions-${row.id}`;
  return `
    <div class="participant-entry">
      <div class="person-row">
        <button class="companion-toggle" type="button" data-registration-id="${row.id}" aria-expanded="false" aria-controls="${companionPanelId}" ${row.companionsCount ? "" : "disabled"}>
          <span class="person-details"><strong>${escapeHtml(registrationName)}</strong><span>${escapeHtml(row.apartment)}</span></span>
          <span class="person-count"><strong>${row.counted}</strong><span>${row.counted === 1 ? "vaga" : "vagas"}</span></span>
        </button>
        ${row.canManage ? `<span class="participant-actions"><button class="edit-participant-button" data-registration-id="${row.id}" type="button">Editar</button><button class="cancel-button" data-cancel="${row.id}" type="button">Desinscrever</button></span>` : ""}
      </div>
      <div id="${companionPanelId}" class="companion-details" hidden></div>
    </div>`;
}

async function toggleCompanions(button) {
  const panel = document.getElementById(button.getAttribute("aria-controls"));
  if (!panel) return;
  if (button.getAttribute("aria-expanded") === "true") {
    button.setAttribute("aria-expanded", "false");
    panel.hidden = true;
    return;
  }

  button.setAttribute("aria-expanded", "true");
  panel.hidden = false;
  if (button.dataset.companionsLoaded) return;
  button.disabled = true;
  panel.textContent = "Carregando acompanhantes...";
  try {
    const data = await api(`/api/registrations/${button.dataset.registrationId}/companions`);
    if (!button.isConnected || button.getAttribute("aria-expanded") !== "true") return;
    panel.replaceChildren();
    if (data.companions.length) {
      const list = document.createElement("ul");
      data.companions.forEach(name => {
        const item = document.createElement("li");
        item.textContent = name;
        list.append(item);
      });
      panel.append(list);
    } else {
      const message = document.createElement("p");
      message.textContent = "Nenhum acompanhante informado.";
      panel.append(message);
    }
    button.dataset.companionsLoaded = "true";
  } catch (error) {
    button.setAttribute("aria-expanded", "false");
    panel.hidden = true;
    toast(error.message);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

async function openRegistrationEditor(button) {
  const registration = state.ownRegistration;
  if (!registration || (button.dataset.registrationId && String(registration.id) !== button.dataset.registrationId)) return;
  button.disabled = true;
  try {
    const data = await api(`/api/registrations/${registration.id}/companions`);
    $("#registration-edit-name").value = registration.name;
    $("#registration-edit-apartment").value = registration.apartment;
    $("#registration-edit-companions").value = data.companions.join("\n");
    $("#registration-edit-dialog").showModal();
    $("#registration-edit-name").focus();
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}

["#confirmed-list", "#waitlist-list"].forEach(selector => {
  $(selector).addEventListener("click", event => {
    const editButton = event.target.closest(".edit-participant-button");
    if (editButton) {
      openRegistrationEditor(editButton);
      return;
    }
    const button = event.target.closest(".companion-toggle");
    if (button) toggleCompanions(button);
  });
});

$$("[data-tab]").forEach(tab => tab.addEventListener("click", event => {
  event.preventDefault();
  activateTab(tab.dataset.tab);
}));

$("[role='tablist']").addEventListener("keydown", event => {
  const tabs = $$("[role='tab']");
  const currentIndex = tabs.indexOf(document.activeElement);
  if (currentIndex < 0) return;
  let nextIndex = currentIndex;
  if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
  else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
  else if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = tabs.length - 1;
  else return;
  event.preventDefault();
  tabs[nextIndex].focus();
  activateTab(tabs[nextIndex].dataset.tab);
});

async function loadStatus() {
  try {
    const data = await api("/api/status");
    state.registrationOpen = data.registrationOpen && data.storageReady;
    state.storageReady = data.storageReady;
    const ownRegistration = [...data.confirmed, ...data.waitlist].find(row => row.canManage);
    state.ownRegistration = ownRegistration || null;
    const hasOwnRegistration = Boolean(ownRegistration);
    $("#tab-inscricoes").textContent = hasOwnRegistration ? "Minha inscrição" : "Fazer inscrição";
    $("#inscricoes-title").textContent = hasOwnRegistration ? "Minha inscrição" : "Fazer inscrição";
    $("#registration-form").hidden = hasOwnRegistration;
    $("#registration-active-message").hidden = !hasOwnRegistration;
    $("#own-registration-actions").hidden = !hasOwnRegistration;
    if (ownRegistration) {
      $("#registration-active-message").textContent = ownRegistration.status === "confirmed"
        ? "Sua inscrição está confirmada. Você pode editar os dados ou cancelar a inscrição abaixo."
        : "Sua inscrição está na lista de espera. Você pode editar os dados ou cancelar a inscrição abaixo.";
    }
    $("#occupied-count").textContent = data.storageReady ? data.occupied : "—";
    $("#available-count").textContent = data.storageReady ? data.available : "—";
    $("#confirmed-total").textContent = data.storageReady ? data.confirmed.length : "—";
    $("#waitlist-total").textContent = data.storageReady ? data.waitlist.length : "—";
    $("#registration-state").textContent = !data.storageReady
      ? "Banco persistente pendente"
      : data.registrationOpen ? "Inscricoes abertas" : "Inscricoes encerradas";
    $("#storage-warning").hidden = data.storageReady;
    $("#registration-submit").disabled = !state.registrationOpen;
    $("#registration-submit").textContent = !data.storageReady
      ? "Aguardar configuração do banco"
      : data.registrationOpen ? "Cadastrar participacao" : "Aguardar abertura";

    $("#confirmed-list").innerHTML = !data.storageReady
      ? '<p class="empty">Lista indisponível até configurar o banco persistente.</p>'
      : data.confirmed.length
      ? data.confirmed.map(row => participantEntry(row, "")).join("")
      : '<p class="empty">Ainda nao ha participantes confirmados.</p>';
    $("#waitlist-list").innerHTML = !data.storageReady
      ? '<p class="empty">Lista indisponível até configurar o banco persistente.</p>'
      : data.waitlist.length
      ? data.waitlist.map((row, index) => participantEntry(row, `${index + 1}.`)).join("")
      : '<p class="empty">A lista de espera esta vazia.</p>';

    $$("#confirmed-list .cancel-button, #waitlist-list .cancel-button").forEach(button => button.addEventListener("click", () => cancelRegistration(Number(button.dataset.cancel))));
    renderFoodOwnArea();
  } catch (error) {
    toast(error.message);
  }
}

function renderFoodOwnArea() {
  const registration = state.ownRegistration;
  const canAdd = Boolean(registration) && state.storageReady;
  $("#food-form-wrap").hidden = !canAdd;
  $("#food-no-registration").hidden = canAdd;
  if (canAdd) {
    $("#food-identity").innerHTML = `Em nome de <strong>${escapeHtml(registration.name)}</strong> · ${escapeHtml(registration.apartment)}`;
  }
}

function renderFoodList(storageReady) {
  $("#food-total").textContent = storageReady ? foodItems.length : "—";
  $("#food-list").innerHTML = !storageReady
    ? '<p class="empty">Lista indisponível até configurar o banco persistente.</p>'
    : foodItems.length
      ? foodItems.map(row => `<div class="food-entry">
          <div class="food-entry-main">
            <strong>${escapeHtml(row.item)}</strong>
            <span class="food-meta">${escapeHtml(row.name)} · ${escapeHtml(row.apartment)}</span>
          </div>
          ${row.canManage ? `<button class="cancel-button" type="button" data-food-delete="${row.id}">Remover</button>` : ""}
        </div>`).join("")
      : '<p class="empty">Nenhuma comida ou bebida cadastrada ainda.</p>';
  $$("[data-food-delete]").forEach(button => button.addEventListener("click", () => deleteOwnFood(Number(button.dataset.foodDelete))));
}

async function loadFood() {
  try {
    const data = await api("/api/food");
    foodItems = data.items || [];
    renderFoodList(data.storageReady);
    renderFoodOwnArea();
    refreshFoodAvailability();
  } catch (error) {
    toast(error.message);
  }
}

async function deleteOwnFood(id) {
  if (!await siteConfirm({
    title: "Remover item?",
    message: "Este item será removido da lista de comidas e bebidas.",
    confirmLabel: "Remover",
    cancelLabel: "Voltar",
    danger: true,
  })) return;
  try {
    await api(`/api/food/${id}`, { method: "DELETE", headers: { "Content-Type": "application/json" } });
    toast("Item removido.");
    await loadFood();
  } catch (error) {
    toast(error.message);
  }
}

const FOOD_ITEM_LIMIT = 2;
const normalizeItem = value => String(value || "").trim().toLowerCase();

function foodItemCount(name) {
  const key = normalizeItem(name);
  if (!key) return 0;
  return foodItems.filter(row => normalizeItem(row.item) === key).length;
}
function foodItemIsFull(name) {
  return foodItemCount(name) >= FOOD_ITEM_LIMIT;
}

function refreshSelectAvailability(selectId, buildHtml) {
  const select = $(selectId);
  if (!select) return;
  const previous = select.value;
  select.innerHTML = buildHtml();
  [...select.options].forEach(option => {
    if (!option.value || option.value === "__other__") return;
    if (foodItemIsFull(option.value)) {
      option.disabled = true;
      option.textContent = `${option.textContent} — esgotado (${FOOD_ITEM_LIMIT}/${FOOD_ITEM_LIMIT})`;
    }
  });
  const stillValid = [...select.options].some(option => option.value === previous && !option.disabled);
  select.value = stillValid ? previous : "";
  select.dispatchEvent(new Event("change"));
}

// Categorias de comida (entrada e sobremesa opcionais; comida obrigatoria).
const FOOD_CATEGORIES = [
  { select: "#entrada-item-select", field: "#entrada-item-other-field", input: "#entrada-item-other", build: () => window.entradaPresetOptionsHtml() },
  { select: "#food-item-select", field: "#food-item-other-field", input: "#food-item-other", build: () => window.comidaPresetOptionsHtml() },
  { select: "#sobremesa-item-select", field: "#sobremesa-item-other-field", input: "#sobremesa-item-other", build: () => window.sobremesaPresetOptionsHtml() },
];

function refreshFoodAvailability() {
  FOOD_CATEGORIES.forEach(category => refreshSelectAvailability(category.select, category.build));
  refreshSelectAvailability("#drink-item-select", window.drinkPresetOptionsHtml);
}

refreshFoodAvailability();

function warnItemFull() {
  toast(`Esse item já foi escolhido por ${FOOD_ITEM_LIMIT} inscritos. Escolha outro.`);
}

function updateOtherField(selectId, fieldId, inputId) {
  const other = $(selectId).value === "__other__";
  $(fieldId).hidden = !other;
  $(inputId).required = other;
  if (!other) $(inputId).value = "";
}
function updateDrinkOtherField() {
  const drink = $("#drink-item-select").value;
  const field = $("#drink-item-other-field");
  const input = $("#drink-item-other");
  const show = Boolean(drink);
  field.hidden = !show;
  input.required = show;
  if (!show) { input.value = ""; return; }
  input.placeholder = drink === "Suco" ? "Ex: Laranja 1L" : "Ex: Coca-Cola 2L";
}

function resolveItem(selectId, otherInputId) {
  const selected = $(selectId).value;
  if (!selected) return "";
  return (selected === "__other__" ? $(otherInputId).value : selected).trim();
}

// Bebida = tipo + sabor/quantidade (ex: "Refrigerante — Coca-Cola 2L").
function resolveDrink() {
  const drink = $("#drink-item-select").value;
  if (!drink) return "";
  const detail = $("#drink-item-other").value.trim();
  return detail ? `${drink} — ${detail}` : drink;
}

FOOD_CATEGORIES.forEach(category => {
  $(category.select).addEventListener("change", () => updateOtherField(category.select, category.field, category.input));
  $(category.select).addEventListener("dd:blocked", warnItemFull);
});
$("#drink-item-select").addEventListener("change", updateDrinkOtherField);
$("#drink-item-select").addEventListener("dd:blocked", warnItemFull);

function refreshAllOtherFields() {
  FOOD_CATEGORIES.forEach(category => updateOtherField(category.select, category.field, category.input));
  updateDrinkOtherField();
}

$("#food-form").addEventListener("submit", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const submit = $("#food-submit");

  const comida = resolveItem("#food-item-select", "#food-item-other");
  if (!comida) {
    toast("Escolha uma comida.");
    return;
  }
  if (!$("#drink-item-select").value) {
    toast("Escolha uma bebida.");
    return;
  }
  if (!$("#drink-item-other").value.trim()) {
    toast("Informe o sabor e a quantidade da bebida.");
    return;
  }

  // Entrada/sobremesa sao opcionais, mas se escolher "Outro" precisa especificar.
  const entrada = resolveItem("#entrada-item-select", "#entrada-item-other");
  if ($("#entrada-item-select").value && !entrada) {
    toast("Especifique a entrada ou deixe o campo em branco.");
    return;
  }
  const sobremesa = resolveItem("#sobremesa-item-select", "#sobremesa-item-other");
  if ($("#sobremesa-item-select").value && !sobremesa) {
    toast("Especifique a sobremesa ou deixe o campo em branco.");
    return;
  }

  const foods = [entrada, comida, sobremesa].filter(Boolean);
  const full = foods.find(foodItemIsFull);
  if (full) {
    toast(`"${full}" já foi escolhido por ${FOOD_ITEM_LIMIT} inscritos. Escolha outro.`);
    return;
  }

  const payloads = [
    ...foods.map(item => ({ item, kind: "food" })),
    { item: resolveDrink(), kind: "drink" },
  ];
  submit.disabled = true;
  try {
    for (const payload of payloads) {
      await api("/api/food", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    }
    formElement.reset();
    FOOD_CATEGORIES.forEach(category => $(category.select).dispatchEvent(new Event("change")));
    $("#drink-item-select").dispatchEvent(new Event("change"));
    refreshAllOtherFields();
    toast("Itens adicionados à lista!");
    await loadFood();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = false;
  }
});

$("#edit-registration").addEventListener("click", event => openRegistrationEditor(event.currentTarget));
$("#cancel-own-registration").addEventListener("click", () => {
  if (state.ownRegistration) cancelRegistration(state.ownRegistration.id);
});

$("#registration-edit-form").addEventListener("submit", async event => {
  event.preventDefault();
  const registration = state.ownRegistration;
  if (!registration) return;
  const form = new FormData(event.currentTarget);
  const submit = $("#registration-edit-submit");
  submit.disabled = true;
  try {
    await api(`/api/registrations/${registration.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: form.get("name"),
        apartment: form.get("apartment"),
        companions: form.get("companions"),
      }),
    });
    $("#registration-edit-dialog").close();
    toast("Participação atualizada.");
    await loadStatus();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = false;
  }
});

$("#registration-edit-cancel").addEventListener("click", () => $("#registration-edit-dialog").close());

$("#registration-form").addEventListener("submit", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const submit = $("#registration-submit");
  submit.disabled = true;
  try {
    const data = await api("/api/registrations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: form.get("name"),
        apartment: form.get("apartment"),
        companions: form.get("companions"),
      }),
    });
    formElement.reset();
    const statusMessage = data.status === "confirmed" ? "Inscricao confirmada!" : "Cadastro incluido na lista de espera.";
    toast(statusMessage);
    await loadStatus();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = !state.registrationOpen;
  }
});

async function cancelRegistration(id) {
  if (!await siteConfirm({
    title: "Cancelar inscrição?",
    message: "Sua vaga será liberada e a lista de espera será reavaliada.",
    confirmLabel: "Cancelar inscrição",
    cancelLabel: "Voltar",
    danger: true,
  })) return;
  try {
    await api(`/api/registrations/${id}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    toast("Inscrição cancelada. A fila foi atualizada.");
    await loadStatus();
  } catch (error) {
    toast(error.message);
  }
}

const initialTab = location.hash.slice(1);
const validTabs = ["inscricoes", "participantes", "comidas"];
activateTab(validTabs.includes(initialTab) ? initialTab : "inscricoes", false);
loadStatus();
loadFood();

let refreshPending = false;
async function refreshLists() {
  if (document.visibilityState !== "visible" || refreshPending) return;
  refreshPending = true;
  try {
    await loadStatus();
    await loadFood();
  } finally {
    refreshPending = false;
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshLists();
});
setInterval(refreshLists, 15000);
