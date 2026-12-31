const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

// Vincula um evento com segurança: se o elemento não existir (ex.: HTML em cache
// antigo), não lança erro nem interrompe o restante do script.
function on(selector, event, handler, options) {
  const element = $(selector);
  if (element) element.addEventListener(event, handler, options);
  return element;
}

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(toast.timeout);
  toast.timeout = setTimeout(() => element.classList.remove("show"), 3500);
}

function escapeHtml(value) {
  const element = document.createElement("div");
  element.textContent = String(value);
  return element.innerHTML;
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, "&quot;");
}

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const BRL2 = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: 2 });

let adminRegistrations = [];
let ratePerPerson = 25;
let expenses = [];
let sponsors = [];
let foodItems = [];
let foodPersonApartments = new Map();
let foodApartmentPeople = new Map();
let editingRegistrationId = null;

async function adminApi(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    credentials: "same-origin",
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Não foi possível concluir a operação.");
  return data;
}

function showLogin(configured = true) {
  $("#admin-login-section").hidden = false;
  $("#admin-dashboard").hidden = true;
  $("#admin-setup-note").hidden = configured;
  $("#admin-login-submit").disabled = !configured;
}

function registrationCard(row) {
  const names = row.companions.length
    ? `<ul class="admin-companions">${row.companions.map(name => `<li>${escapeHtml(name)}</li>`).join("")}</ul>`
    : '<p class="form-note">Nenhum nome de acompanhante informado.</p>';
  return `
    <article class="admin-registration">
      <div class="card-heading">
        <div>
          <strong>${escapeHtml(row.name)}</strong>
          <span>${escapeHtml(row.apartment)} · ${row.counted} ${row.counted === 1 ? "pessoa" : "pessoas"}</span>
        </div>
        <span class="admin-status">${row.status === "confirmed" ? "Confirmada" : "Lista de espera"}</span>
      </div>
      <div class="admin-companion-section">
        <strong>Acompanhantes (${row.companionCount})</strong>
        ${names}
      </div>
      <div class="row-actions admin-registration-actions">
        <button class="icon-button" type="button" data-admin-edit="${row.id}">Editar</button>
        <button class="icon-button" type="button" data-admin-cancel="${row.id}">Desinscrever</button>
      </div>
    </article>`;
}

async function loadAdminData() {
  const [registrationData, foodData, expenseData, sponsorData] = await Promise.all([
    adminApi("/api/admin/registrations"),
    adminApi("/api/admin/food"),
    adminApi("/api/admin/expenses"),
    adminApi("/api/admin/sponsors"),
  ]);
  adminRegistrations = registrationData.registrations;
  ratePerPerson = registrationData.ratePerPerson || ratePerPerson;
  $("#summary-registrations").textContent = adminRegistrations.length;
  $("#summary-apartments").textContent = new Set(adminRegistrations.map(row => row.apartment.trim().toLowerCase())).size;
  $("#summary-people").textContent = adminRegistrations.reduce((sum, row) => sum + row.counted, 0);
  populateFoodFormOptions();
  $("#admin-registrations").innerHTML = registrationData.registrations.length
    ? registrationData.registrations.map(registrationCard).join("")
    : '<p class="empty">Nenhuma inscrição ativa.</p>';
  sponsors = sponsorData.sponsors;
  renderSponsors();
  renderRateio();
  expenses = expenseData.expenses;
  renderExpenses();
  foodItems = foodData.items;
  refreshAdminFoodAvailability();
  const foodGroups = groupFoodByPerson(foodData.items);
  $("#admin-food-list").innerHTML = foodGroups.length
    ? foodGroups.map(group => `<tr>
        <td>${escapeHtml(group.name)}</td>
        <td>${escapeHtml(group.apartment)}</td>
        <td><div class="food-tags">${group.items.map((item, index) =>
          `<span class="food-tag">${escapeHtml(item)}<button class="food-tag-remove" type="button" data-admin-food-delete="${group.ids[index]}" aria-label="Remover ${escapeAttr(item)}">&times;</button></span>`
        ).join("")}</div></td>
        <td>${group.people}</td>
      </tr>`).join("")
    : '<tr><td colspan="4" class="empty">Nenhum item cadastrado.</td></tr>';
  $$("[data-admin-cancel]").forEach(button => button.addEventListener("click", () => cancelRegistration(Number(button.dataset.adminCancel))));
  $$("[data-admin-edit]").forEach(button => button.addEventListener("click", () => openEditDialog(Number(button.dataset.adminEdit))));
  $$("[data-admin-food-delete]").forEach(button => button.addEventListener("click", () => deleteFoodItem(Number(button.dataset.adminFoodDelete))));
}

async function initialize() {
  try {
    const session = await adminApi("/api/admin/session");
    if (!session.configured) {
      showLogin(false);
    } else if (session.authenticated) {
      $("#admin-login-section").hidden = true;
      $("#admin-dashboard").hidden = false;
      $("#admin-account-label").textContent = session.email;
      await loadAdminData();
    } else {
      showLogin(true);
    }
  } catch (error) {
    showLogin(false);
    toast(error.message);
  }
}

on("#admin-login-form", "submit", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const submit = $("#admin-login-submit");
  submit.disabled = true;
  try {
    const session = await adminApi("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({
        email: form.get("email"),
        password: form.get("password"),
      }),
    });
    formElement.reset();
    $("#admin-account-label").textContent = session.email;
    $("#admin-login-section").hidden = true;
    $("#admin-dashboard").hidden = false;
    await loadAdminData();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = false;
  }
});

async function cancelRegistration(id) {
  if (!await siteConfirm({
    title: "Desinscrever cadastro?",
    message: "A inscrição será cancelada e a lista de espera será reavaliada automaticamente.",
    confirmLabel: "Desinscrever",
    danger: true,
  })) return;
  try {
    await adminApi(`/api/admin/registrations/${id}/cancel`, { method: "POST" });
    toast("Inscrição cancelada.");
    await loadAdminData();
  } catch (error) {
    toast(error.message);
  }
}

function groupFoodByPerson(items) {
  const groups = new Map();
  items.forEach(row => {
    const key = `${(row.name || "").trim().toLowerCase()}||${(row.apartment || "").trim().toLowerCase()}`;
    if (!groups.has(key)) {
      groups.set(key, { name: row.name, apartment: row.apartment, people: row.people, items: [], ids: [] });
    }
    const group = groups.get(key);
    group.items.push(row.item);
    group.ids.push(row.id);
    group.people = Math.max(group.people, row.people);
  });
  return [...groups.values()];
}

async function deleteFoodItem(id) {
  if (!id) return;
  if (!await siteConfirm({
    title: "Excluir item?",
    message: "Este item de comida ou bebida será removido.",
    confirmLabel: "Excluir",
    danger: true,
  })) return;
  try {
    await adminApi(`/api/admin/food/${id}`, { method: "DELETE" });
    toast("Item excluído.");
    await loadAdminData();
  } catch (error) {
    toast(error.message);
  }
}

on("#clear-registrations", "click", async () => {
  if (!await siteConfirm({
    title: "Limpar todas as inscrições?",
    message: "Esta ação apaga permanentemente todas as inscrições e as comidas/bebidas vinculadas. Não pode ser desfeita.",
    confirmLabel: "Apagar tudo",
    danger: true,
    requireText: "LIMPAR INSCRIÇÕES",
  })) return;
  try {
    await adminApi("/api/admin/registrations/clear", { method: "POST" });
    toast("Inscrições removidas.");
    await loadAdminData();
  } catch (error) {
    toast(error.message);
  }
});

on("#admin-logout", "click", async () => {
  try {
    await adminApi("/api/admin/logout", { method: "POST" });
    showLogin(true);
    toast("Sessão encerrada.");
  } catch (error) {
    toast(error.message);
  }
});

function renderRateio() {
  document.querySelectorAll(".rateio-per-person").forEach(el => { el.textContent = String(ratePerPerson); });
  const amountOf = row => row.counted * ratePerPerson;
  const sponsorsTotal = sponsors.reduce((sum, row) => sum + row.amount, 0);
  // Patrocinios entram tanto no previsto quanto no arrecadado.
  const totalExpected = adminRegistrations.reduce((sum, row) => sum + amountOf(row), 0) + sponsorsTotal;
  const totalPaid = adminRegistrations.reduce((sum, row) => sum + (row.rateioPaid ? amountOf(row) : 0), 0) + sponsorsTotal;
  $("#rateio-total-expected").textContent = BRL.format(totalExpected);
  $("#rateio-total-paid").textContent = BRL.format(totalPaid);
  $("#rateio-total-pending").textContent = BRL.format(totalExpected - totalPaid);

  const query = ($("#rateio-search").value || "").trim().toLowerCase();
  const rows = query
    ? adminRegistrations.filter(row => row.name.toLowerCase().includes(query))
    : adminRegistrations;
  $("#rateio-list").innerHTML = rows.length
    ? rows.map(row => `<tr class="${row.rateioPaid ? "rateio-row-paid" : ""}">
        <td><input type="checkbox" class="rateio-check" data-rateio-id="${row.id}" ${row.rateioPaid ? "checked" : ""} aria-label="Marcar rateio como pago"></td>
        <td>${escapeHtml(row.name)}${row.companionCount ? `<span class="rateio-companions"> +${row.companionCount} acomp.</span>` : ""}</td>
        <td>${escapeHtml(row.apartment)}</td>
        <td>${row.counted}</td>
        <td>${BRL.format(amountOf(row))}</td>
        <td><span class="rateio-tag ${row.rateioPaid ? "paid" : "pending"}">${row.rateioPaid ? "Pago" : "Pendente"}</span>${row.status === "waitlist" ? ' <span class="admin-status">(espera)</span>' : ""}</td>
      </tr>`).join("")
    : '<tr><td colspan="6" class="empty">Nenhum cadastro encontrado.</td></tr>';
  $$("[data-rateio-id]").forEach(box => box.addEventListener("change", () => toggleRateio(Number(box.dataset.rateioId), box.checked)));
}

async function toggleRateio(id, paid) {
  try {
    await adminApi(`/api/admin/registrations/${id}/rateio`, {
      method: "POST",
      body: JSON.stringify({ paid }),
    });
    const registration = adminRegistrations.find(row => row.id === id);
    if (registration) registration.rateioPaid = paid;
    renderRateio();
    toast(paid ? "Rateio marcado como pago." : "Rateio marcado como pendente.");
  } catch (error) {
    toast(error.message);
    renderRateio();
  }
}

$$(".admin-tabs .nav-button").forEach(button => button.addEventListener("click", () => {
  const tab = button.dataset.tab;
  $$(".admin-tabs .nav-button").forEach(other => other.classList.toggle("active", other === button));
  $$(".admin-tab-panel").forEach(panel => panel.classList.toggle("active", panel.id === `tab-${tab}`));
}));

on("#rateio-search", "input", renderRateio);

function renderExpenses() {
  const totalAmount = expenses.reduce((sum, item) => sum + item.amount, 0);
  const totalAdvance = expenses.reduce((sum, item) => sum + item.advance, 0);
  const totalRemaining = expenses.reduce((sum, item) => sum + item.remaining, 0);
  $("#expense-total").textContent = BRL2.format(totalAmount);
  $("#expense-advance").textContent = BRL2.format(totalAdvance);
  $("#expense-remaining").textContent = BRL2.format(totalRemaining);

  // Saldo = arrecadado (rateios pagos + patrocinios) - total das despesas.
  const arrecadado = adminRegistrations.reduce((sum, row) => sum + (row.rateioPaid ? row.counted * ratePerPerson : 0), 0)
    + sponsors.reduce((sum, item) => sum + item.amount, 0);
  const balance = arrecadado - totalAmount;
  const balanceEl = $("#expense-balance");
  const balanceCard = $("#balance-card");
  if (balanceEl) balanceEl.textContent = `${balance < 0 ? "− " : ""}${BRL2.format(Math.abs(balance))}`;
  if (balanceCard) {
    balanceCard.classList.toggle("balance-negative", balance < 0);
    balanceCard.classList.toggle("balance-positive", balance >= 0);
  }
  $("#expense-list").innerHTML = expenses.length
    ? expenses.map(item => `<tr>
        <td>${escapeHtml(item.name)}</td>
        <td>${BRL2.format(item.amount)}</td>
        <td>${item.hasAdvance
          ? `<span class="rateio-tag paid">Sim</span> ${BRL2.format(item.advance)}`
          : '<span class="rateio-tag pending">Não</span>'}</td>
        <td>${BRL2.format(item.remaining)}</td>
        <td><div class="row-actions">
          <button class="icon-button" type="button" data-expense-edit="${item.id}">Editar</button>
          <button class="icon-button" type="button" data-expense-delete="${item.id}">Excluir</button>
        </div></td>
      </tr>`).join("")
    : '<tr><td colspan="5" class="empty">Nenhuma despesa cadastrada.</td></tr>';
  $$("[data-expense-edit]").forEach(button => button.addEventListener("click", () => startEditExpense(Number(button.dataset.expenseEdit))));
  $$("[data-expense-delete]").forEach(button => button.addEventListener("click", () => deleteExpense(Number(button.dataset.expenseDelete))));
}

function resetExpenseForm() {
  const form = $("#expense-form");
  form.reset();
  form.elements.id.value = "";
  $("#expense-submit").textContent = "Adicionar despesa";
  $("#expense-cancel-edit").hidden = true;
}

function startEditExpense(id) {
  const expense = expenses.find(item => item.id === id);
  if (!expense) return;
  const form = $("#expense-form");
  form.elements.id.value = expense.id;
  form.elements.name.value = expense.name;
  form.elements.amount.value = expense.amount;
  form.elements.advance.value = expense.advance;
  $("#expense-submit").textContent = "Salvar alterações";
  $("#expense-cancel-edit").hidden = false;
  form.elements.name.focus();
}

async function deleteExpense(id) {
  if (!await siteConfirm({
    title: "Excluir despesa?",
    message: "Esta despesa será removida da lista do rateio.",
    confirmLabel: "Excluir",
    danger: true,
  })) return;
  try {
    await adminApi(`/api/admin/expenses/${id}`, { method: "DELETE" });
    if ($("#expense-form").elements.id.value === String(id)) resetExpenseForm();
    toast("Despesa excluída.");
    await loadAdminData();
  } catch (error) {
    toast(error.message);
  }
}

on("#expense-cancel-edit", "click", resetExpenseForm);

on("#expense-form", "submit", async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const id = form.get("id");
  const payload = {
    name: form.get("name"),
    amount: form.get("amount"),
    advance: form.get("advance") || 0,
  };
  const submit = $("#expense-submit");
  submit.disabled = true;
  try {
    if (id) await adminApi(`/api/admin/expenses/${id}`, { method: "PUT", body: JSON.stringify(payload) });
    else await adminApi("/api/admin/expenses", { method: "POST", body: JSON.stringify(payload) });
    resetExpenseForm();
    toast(id ? "Despesa atualizada." : "Despesa adicionada.");
    await loadAdminData();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = false;
  }
});

function renderSponsors() {
  const total = sponsors.reduce((sum, item) => sum + item.amount, 0);
  $("#sponsor-total").textContent = BRL2.format(total);
  $("#sponsor-list").innerHTML = sponsors.length
    ? sponsors.map(item => `<tr>
        <td>${escapeHtml(item.name)}</td>
        <td>${BRL2.format(item.amount)}</td>
        <td><div class="row-actions">
          <button class="icon-button" type="button" data-sponsor-edit="${item.id}">Editar</button>
          <button class="icon-button" type="button" data-sponsor-delete="${item.id}">Excluir</button>
        </div></td>
      </tr>`).join("")
    : '<tr><td colspan="3" class="empty">Nenhum patrocínio cadastrado.</td></tr>';
  $$("[data-sponsor-edit]").forEach(button => button.addEventListener("click", () => startEditSponsor(Number(button.dataset.sponsorEdit))));
  $$("[data-sponsor-delete]").forEach(button => button.addEventListener("click", () => deleteSponsor(Number(button.dataset.sponsorDelete))));
}

function resetSponsorForm() {
  const form = $("#sponsor-form");
  form.reset();
  form.elements.id.value = "";
  $("#sponsor-submit").textContent = "Adicionar patrocínio";
  $("#sponsor-cancel-edit").hidden = true;
}

function startEditSponsor(id) {
  const sponsor = sponsors.find(item => item.id === id);
  if (!sponsor) return;
  const form = $("#sponsor-form");
  form.elements.id.value = sponsor.id;
  form.elements.name.value = sponsor.name;
  form.elements.amount.value = sponsor.amount;
  $("#sponsor-submit").textContent = "Salvar alterações";
  $("#sponsor-cancel-edit").hidden = false;
  form.elements.name.focus();
}

async function deleteSponsor(id) {
  if (!await siteConfirm({
    title: "Excluir patrocínio?",
    message: "Este patrocínio será removido do previsto e do arrecadado.",
    confirmLabel: "Excluir",
    danger: true,
  })) return;
  try {
    await adminApi(`/api/admin/sponsors/${id}`, { method: "DELETE" });
    if ($("#sponsor-form").elements.id.value === String(id)) resetSponsorForm();
    toast("Patrocínio excluído.");
    await loadAdminData();
  } catch (error) {
    toast(error.message);
  }
}

on("#sponsor-cancel-edit", "click", resetSponsorForm);

on("#sponsor-form", "submit", async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const id = form.get("id");
  const payload = { name: form.get("name"), amount: form.get("amount") };
  const submit = $("#sponsor-submit");
  submit.disabled = true;
  try {
    if (id) await adminApi(`/api/admin/sponsors/${id}`, { method: "PUT", body: JSON.stringify(payload) });
    else await adminApi("/api/admin/sponsors", { method: "POST", body: JSON.stringify(payload) });
    resetSponsorForm();
    toast(id ? "Patrocínio atualizado." : "Patrocínio adicionado.");
    await loadAdminData();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = false;
  }
});

function populateEditDialog(id) {
  const registration = adminRegistrations.find(row => row.id === id);
  if (!registration) return false;
  const form = $("#admin-edit-form");
  form.elements.name.value = registration.name;
  form.elements.apartment.value = registration.apartment;
  form.elements.companions.value = (registration.companions || []).join("\n");

  const personSelect = $("#admin-move-person");
  personSelect.innerHTML = (registration.companions || []).length
    ? registration.companions.map((name, index) => `<option value="${index}">${escapeHtml(name)}</option>`).join("")
    : '<option value="">Sem acompanhantes</option>';

  const targets = adminRegistrations.filter(row => row.id !== id);
  const targetSelect = $("#admin-move-target");
  targetSelect.innerHTML = targets.length
    ? targets.map(row => `<option value="${row.id}">${escapeHtml(row.name)} — ${escapeHtml(row.apartment)}</option>`).join("")
    : '<option value="">Nenhum outro grupo</option>';

  const canMove = (registration.companions || []).length > 0 && targets.length > 0;
  $("#admin-move-person").disabled = !canMove;
  $("#admin-move-target").disabled = !canMove;
  $("#admin-move-button").disabled = !canMove;
  return true;
}

function openEditDialog(id) {
  editingRegistrationId = id;
  if (!populateEditDialog(id)) return;
  const dialog = $("#admin-edit-dialog");
  if (!dialog.open) dialog.showModal();
}

function populateFoodFormOptions() {
  const nameSelect = $("#admin-food-name");
  const apartmentSelect = $("#admin-food-apartment");
  if (!nameSelect || !apartmentSelect) return;

  const peopleSeen = new Set();
  const people = [];
  const apartmentsByKey = new Map();
  foodPersonApartments = new Map();
  foodApartmentPeople = new Map();

  adminRegistrations.forEach(registration => {
    const apartment = (registration.apartment || "").trim();
    const apartmentKey = apartment.toLowerCase();
    if (apartment && !apartmentsByKey.has(apartmentKey)) apartmentsByKey.set(apartmentKey, apartment);
    if (apartment) foodApartmentPeople.set(apartmentKey, (foodApartmentPeople.get(apartmentKey) || 0) + (registration.counted || 0));
    const addPerson = name => {
      const clean = (name || "").trim();
      if (!clean) return;
      const key = `${clean.toLowerCase()}||${apartmentKey}`;
      if (peopleSeen.has(key)) return;
      peopleSeen.add(key);
      people.push({ name: clean, apartment });
      if (!foodPersonApartments.has(clean)) foodPersonApartments.set(clean, apartment);
    };
    // Apenas o titular (quem fez o cadastro), sem os acompanhantes.
    addPerson(registration.name);
  });

  people.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  const apartments = [...apartmentsByKey.values()].sort((a, b) => a.localeCompare(b, "pt-BR", { numeric: true }));

  const previousName = nameSelect.value;
  const previousApartment = apartmentSelect.value;
  nameSelect.innerHTML = '<option value="">Selecione um inscrito...</option>'
    + people.map(person => `<option value="${escapeAttr(person.name)}">${escapeHtml(person.name)}</option>`).join("");
  apartmentSelect.innerHTML = '<option value="">Selecione um apartamento...</option>'
    + apartments.map(apartment => `<option value="${escapeAttr(apartment)}">${escapeHtml(apartment)}</option>`).join("");
  if ([...nameSelect.options].some(option => option.value === previousName)) nameSelect.value = previousName;
  if ([...apartmentSelect.options].some(option => option.value === previousApartment)) apartmentSelect.value = previousApartment;
}

on("#admin-food-name", "change", () => {
  const apartment = foodPersonApartments.get($("#admin-food-name").value);
  if (apartment) {
    $("#admin-food-apartment").value = apartment;
    $("#admin-food-apartment").dispatchEvent(new Event("change"));
  }
});

function fillPeopleFromApartment() {
  const apartmentKey = ($("#admin-food-apartment").value || "").trim().toLowerCase();
  const total = foodApartmentPeople.get(apartmentKey);
  if (total) $("#admin-food-form").elements.people.value = total;
}
on("#admin-food-apartment", "change", fillPeopleFromApartment);

function refreshSelectAvailability(selectId, buildHtml) {
  const select = $(selectId);
  if (!select) return;
  const previous = select.value;
  select.innerHTML = buildHtml();
  const stillValid = [...select.options].some(option => option.value === previous);
  select.value = stillValid ? previous : "";
  select.dispatchEvent(new Event("change"));
}

const ADMIN_FOOD_CATEGORIES = [
  { select: "#admin-entrada-item", field: "#admin-entrada-item-other-field", input: "#admin-entrada-item-other", build: () => window.entradaPresetOptionsHtml() },
  { select: "#admin-food-item", field: "#admin-food-item-other-field", input: "#admin-food-item-other", build: () => window.comidaPresetOptionsHtml() },
  { select: "#admin-sobremesa-item", field: "#admin-sobremesa-item-other-field", input: "#admin-sobremesa-item-other", build: () => window.sobremesaPresetOptionsHtml() },
];

function refreshAdminFoodAvailability() {
  ADMIN_FOOD_CATEGORIES.forEach(category => refreshSelectAvailability(category.select, category.build));
  refreshSelectAvailability("#admin-drink-item", window.drinkPresetOptionsHtml);
}

refreshAdminFoodAvailability();

function updateAdminOtherField(selectId, fieldId, inputId) {
  const other = $(selectId).value === "__other__";
  $(fieldId).hidden = !other;
  $(inputId).required = other;
  if (!other) $(inputId).value = "";
}
function updateAdminDrinkOtherField() {
  const drink = $("#admin-drink-item").value;
  const field = $("#admin-drink-item-other-field");
  const input = $("#admin-drink-item-other");
  const show = Boolean(drink);
  field.hidden = !show;
  input.required = show;
  if (!show) { input.value = ""; return; }
  input.placeholder = drink === "Suco" ? "Ex: Laranja 1L" : "Ex: Coca-Cola 2L";
}

function resolveAdminItem(selectId, otherInputId) {
  const selected = $(selectId).value;
  if (!selected) return "";
  return (selected === "__other__" ? $(otherInputId).value : selected).trim();
}

// Bebida = tipo + sabor/quantidade (ex: "Refrigerante — Coca-Cola 2L").
function resolveAdminDrink() {
  const drink = $("#admin-drink-item").value;
  if (!drink) return "";
  const detail = $("#admin-drink-item-other").value.trim();
  return detail ? `${drink} — ${detail}` : drink;
}

function refreshAdminOtherFields() {
  ADMIN_FOOD_CATEGORIES.forEach(category => updateAdminOtherField(category.select, category.field, category.input));
  updateAdminDrinkOtherField();
}

ADMIN_FOOD_CATEGORIES.forEach(category => {
  on(category.select, "change", () => updateAdminOtherField(category.select, category.field, category.input));
});
on("#admin-drink-item", "change", updateAdminDrinkOtherField);

on("#admin-food-form", "submit", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const submit = $("#admin-food-submit");
  if ($("#admin-drink-item").value && !$("#admin-drink-item-other").value.trim()) {
    toast("Informe o sabor e a quantidade da bebida.");
    return;
  }
  const foods = ADMIN_FOOD_CATEGORIES
    .map(category => resolveAdminItem(category.select, category.input))
    .filter(Boolean);
  const payloads = foods.map(item => ({ item, kind: "food" }));
  const drink = resolveAdminDrink();
  if (drink) payloads.push({ item: drink, kind: "drink" });
  if (!String(form.get("name") || "").trim()) {
    toast("Selecione o nome do inscrito.");
    return;
  }
  if (!String(form.get("apartment") || "").trim()) {
    toast("Selecione o apartamento.");
    return;
  }
  if (!payloads.length) {
    toast("Escolha pelo menos uma comida ou bebida.");
    return;
  }
  submit.disabled = true;
  try {
    for (const payload of payloads) {
      await adminApi("/api/admin/food", {
        method: "POST",
        body: JSON.stringify({
          name: form.get("name"),
          apartment: form.get("apartment"),
          item: payload.item,
          kind: payload.kind,
          people: Number(form.get("people")),
        }),
      });
    }
    formElement.reset();
    formElement.elements.people.value = "1";
    ADMIN_FOOD_CATEGORIES.forEach(category => $(category.select).dispatchEvent(new Event("change")));
    $("#admin-drink-item").dispatchEvent(new Event("change"));
    $("#admin-food-name").dispatchEvent(new Event("change"));
    $("#admin-food-apartment").dispatchEvent(new Event("change"));
    refreshAdminOtherFields();
    toast(payloads.length > 1 ? "Itens adicionados." : "Item adicionado.");
    await loadAdminData();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = false;
  }
});

function generateReport() {
  const generatedAt = new Date().toLocaleString("pt-BR");
  const confirmed = adminRegistrations.filter(row => row.status === "confirmed");
  const waitlist = adminRegistrations.filter(row => row.status === "waitlist");
  const totalPeople = adminRegistrations.reduce((sum, row) => sum + row.counted, 0);
  const apartments = new Set(adminRegistrations.map(row => row.apartment.trim().toLowerCase())).size;

  const peopleRows = adminRegistrations.length
    ? adminRegistrations.map(row => `<tr>
        <td><strong>${escapeHtml(row.name)}</strong></td>
        <td>${escapeHtml(row.apartment)}</td>
        <td><span class="status ${row.status === "confirmed" ? "ok" : "wait"}">${row.status === "confirmed" ? "Confirmada" : "Lista de espera"}</span></td>
        <td class="num">${row.counted}</td>
        <td class="muted">${row.companions && row.companions.length ? escapeHtml(row.companions.join(", ")) : "—"}</td>
      </tr>`).join("")
    : '<tr><td colspan="5" class="empty">Nenhuma inscrição.</td></tr>';

  const foodGroups = groupFoodByPerson(foodItems);
  const foodRows = foodGroups.length
    ? foodGroups.map(group => `<tr>
        <td>${escapeHtml(group.name)}</td>
        <td>${escapeHtml(group.apartment)}</td>
        <td>${escapeHtml(group.items.join(", "))}</td>
        <td class="num">${group.people}</td>
      </tr>`).join("")
    : '<tr><td colspan="4" class="empty">Nenhum item cadastrado.</td></tr>';

  const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Relatório — Réveillon Breeze Residence 2027</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body {
    font-family: Inter, "Segoe UI", Arial, sans-serif;
    color: #1f2a24;
    background: #ffffff;
    padding: 40px 24px 56px;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .sheet { max-width: 920px; margin: 0 auto; }
  .toolbar { margin-bottom: 20px; }
  .toolbar button {
    padding: 11px 20px; border: 1px solid #b08d3f; border-radius: 999px;
    background: transparent; color: #8a6d2a; font-weight: 700; letter-spacing: .3px; cursor: pointer;
  }
  .hero {
    position: relative; overflow: hidden; display: flex; align-items: center; gap: 22px;
    border: 1px solid #e4e0d4; border-radius: 16px;
    background: #faf8f2;
    padding: 32px; margin-bottom: 26px;
  }
  .hero::before { content: ""; position: absolute; top: 0; left: 0; right: 0; height: 3px; background: linear-gradient(90deg, transparent, #cbb277, transparent); }
  .mark {
    flex: 0 0 auto; width: 64px; height: 64px; display: grid; place-items: center;
    border: 1px solid #b08d3f; border-radius: 50%; color: #8a6d2a;
    font-family: Georgia, "Times New Roman", serif; font-weight: 700; letter-spacing: 2px; font-size: 18px;
  }
  .eyebrow { margin: 0 0 6px; color: #a07e33; font-size: 12px; font-weight: 800; letter-spacing: 2.4px; text-transform: uppercase; }
  .hero h1 { margin: 0; font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: 34px; line-height: 1.05; color: #1a2420; }
  .hero .sub { margin: 10px 0 0; color: #5c6760; font-size: 13px; }
  .hero .sub b { color: #1a2420; font-weight: 700; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 12px; margin-bottom: 28px; }
  .card { border: 1px solid #e4e0d4; border-radius: 12px; padding: 16px 14px; background: #faf8f2; }
  .card span { display: block; color: #5c6760; font-size: 11px; text-transform: uppercase; letter-spacing: .6px; }
  .card strong { display: block; margin-top: 6px; font-family: Georgia, "Times New Roman", serif; font-size: 28px; color: #1a2420; }
  .section-title { display: flex; align-items: baseline; gap: 12px; margin: 30px 0 12px; }
  .section-title h2 { margin: 0; font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: 22px; color: #1a2420; }
  .section-title .rule { flex: 1; height: 1px; background: #e4e0d4; }
  .count-pill { border: 1px solid #b08d3f; color: #8a6d2a; border-radius: 999px; padding: 2px 11px; font-size: 12px; font-weight: 700; }
  .panel { border: 1px solid #e4e0d4; border-radius: 12px; overflow: hidden; background: #ffffff; }
  .table-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; min-width: 520px; }
  th, td { text-align: left; padding: 11px 14px; border-bottom: 1px solid #ecece3; vertical-align: top; overflow-wrap: anywhere; }
  thead th { background: #f4eede; color: #6b551f; text-transform: uppercase; font-size: 11px; letter-spacing: .5px; }
  tbody tr:last-child td { border-bottom: 0; }
  tbody tr:nth-child(even) td { background: #faf9f5; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  .status { font-weight: 700; font-size: 12px; }
  .status.ok { color: #1f8a5b; }
  .status.wait { color: #b5881f; }
  .muted { color: #5c6760; }
  .empty { text-align: center; color: #5c6760; padding: 22px; }
  .foot { margin-top: 30px; text-align: center; color: #8a938c; font-size: 11px; letter-spacing: .4px; }
  @media print { .toolbar { display: none; } body { padding: 0; } .sheet { max-width: none; } }
  @media (max-width: 760px) {
    body { padding: 20px 14px 40px; }
    .hero { flex-direction: column; text-align: center; padding: 24px 18px; }
    .hero h1 { font-size: 26px; }
  }
</style>
</head>
<body>
  <div class="sheet">
    <div class="toolbar"><button type="button" onclick="window.print()">Imprimir / Salvar PDF</button></div>

    <header class="hero">
      <div class="mark">BR</div>
      <div>
        <p class="eyebrow">Área restrita · Relatório</p>
        <h1>Réveillon Breeze Residence 2027</h1>
        <p class="sub">Pessoas e alimentos · gerado em <b>${generatedAt}</b></p>
      </div>
    </header>

    <div class="cards">
      <div class="card"><span>Inscrições</span><strong>${adminRegistrations.length}</strong></div>
      <div class="card"><span>Apartamentos</span><strong>${apartments}</strong></div>
      <div class="card"><span>Pessoas</span><strong>${totalPeople}</strong></div>
      <div class="card"><span>Confirmadas</span><strong>${confirmed.length}</strong></div>
      <div class="card"><span>Espera</span><strong>${waitlist.length}</strong></div>
      <div class="card"><span>Itens</span><strong>${foodItems.length}</strong></div>
    </div>

    <div class="section-title"><h2>Pessoas inscritas</h2><span class="rule"></span><span class="count-pill">${adminRegistrations.length}</span></div>
    <div class="panel"><div class="table-scroll">
      <table>
        <thead><tr><th>Titular</th><th>Apto/Torre</th><th>Status</th><th class="num">Pessoas</th><th>Acompanhantes</th></tr></thead>
        <tbody>${peopleRows}</tbody>
      </table>
    </div></div>

    <div class="section-title"><h2>Comidas e bebidas</h2><span class="rule"></span><span class="count-pill">${foodItems.length}</span></div>
    <div class="panel"><div class="table-scroll">
      <table>
        <thead><tr><th>Nome</th><th>Apto/Torre</th><th>Comida/Bebida</th><th class="num">Pessoas</th></tr></thead>
        <tbody>${foodRows}</tbody>
      </table>
    </div></div>

    <p class="foot">Réveillon Breeze Residence 2027 · documento interno</p>
  </div>
</body>
</html>`;

  openReport(html);
}

// Abre o relatório da forma que funcionar no ambiente atual:
// 1) nova aba (navegador comum); 2) camada em tela cheia dentro da própria
// página (WebView de app, onde window.open é bloqueado); 3) download do arquivo.
function openReport(html) {
  if (typeof window.open === "function") {
    try {
      const win = window.open("", "_blank");
      if (win && win.document) {
        win.document.open();
        win.document.write(html);
        win.document.close();
        return;
      }
    } catch (error) {
      console.warn("window.open falhou, usando camada interna:", error);
    }
  }
  if (showReportOverlay(html)) return;
  // Último recurso: baixa o relatório como arquivo.
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "relatorio-reveillon.html";
  document.body.appendChild(link);
  link.click();
  link.remove();
  toast("Relatório baixado.");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function showReportOverlay(html) {
  try {
    const previous = document.getElementById("report-overlay");
    if (previous) previous.remove();

    const overlay = document.createElement("div");
    overlay.id = "report-overlay";
    overlay.className = "report-overlay";

    const bar = document.createElement("div");
    bar.className = "report-overlay-bar";

    const printBtn = document.createElement("button");
    printBtn.type = "button";
    printBtn.className = "report-overlay-print";
    printBtn.textContent = "Imprimir / Salvar PDF";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "report-overlay-close";
    closeBtn.textContent = "Fechar";

    const frame = document.createElement("iframe");
    frame.className = "report-overlay-frame";
    frame.setAttribute("title", "Relatório");

    printBtn.addEventListener("click", () => {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch (error) {
        window.print();
      }
    });
    closeBtn.addEventListener("click", () => overlay.remove());

    bar.append(printBtn, closeBtn);
    overlay.append(bar, frame);
    document.body.appendChild(overlay);

    if ("srcdoc" in frame) {
      frame.srcdoc = html;
    } else {
      const doc = frame.contentWindow.document;
      doc.open();
      doc.write(html);
      doc.close();
    }
    return true;
  } catch (error) {
    console.warn("Camada interna falhou, usando download:", error);
    return false;
  }
}

on("#admin-report", "click", () => {
  try {
    generateReport();
  } catch (error) {
    console.error("Falha ao gerar relatório:", error);
    toast("Não foi possível gerar o relatório.");
  }
});

on("#admin-edit-cancel", "click", () => $("#admin-edit-dialog").close());

on("#admin-edit-form", "submit", async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    await adminApi(`/api/admin/registrations/${editingRegistrationId}`, {
      method: "PUT",
      body: JSON.stringify({
        name: form.get("name"),
        apartment: form.get("apartment"),
        companions: form.get("companions"),
      }),
    });
    $("#admin-edit-dialog").close();
    toast("Inscrição atualizada.");
    await loadAdminData();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = false;
  }
});

on("#admin-move-button", "click", async () => {
  const companionIndex = $("#admin-move-person").value;
  const targetId = $("#admin-move-target").value;
  if (companionIndex === "" || targetId === "") return;
  const button = $("#admin-move-button");
  button.disabled = true;
  try {
    const result = await adminApi(`/api/admin/registrations/${editingRegistrationId}/move`, {
      method: "POST",
      body: JSON.stringify({ companionIndex: Number(companionIndex), targetId: Number(targetId) }),
    });
    toast(`${result.movedName} movido(a) de grupo.`);
    await loadAdminData();
    populateEditDialog(editingRegistrationId);
  } catch (error) {
    toast(error.message);
    button.disabled = false;
  }
});

initialize();
