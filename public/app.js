const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

const state = { registrationOpen: false };
const localTokens = {
  registrations: JSON.parse(localStorage.getItem("breeze-registration-tokens") || "{}"),
  food: JSON.parse(localStorage.getItem("breeze-food-tokens") || "{}"),
};

function saveTokens() {
  localStorage.setItem("breeze-registration-tokens", JSON.stringify(localTokens.registrations));
  localStorage.setItem("breeze-food-tokens", JSON.stringify(localTokens.food));
}

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(toast.timeout);
  toast.timeout = setTimeout(() => element.classList.remove("show"), 3500);
}

async function api(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Nao foi possivel concluir a operacao.");
  return data;
}

function escapeHtml(value) {
  const element = document.createElement("div");
  element.textContent = String(value);
  return element.innerHTML;
}

function activateTab(name) {
  $$(".tab-panel").forEach(panel => panel.classList.toggle("active", panel.id === name));
  $$(".nav-button").forEach(button => button.classList.toggle("active", button.dataset.tab === name));
  history.replaceState(null, "", `#${name}`);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

$$("[data-tab]").forEach(button => button.addEventListener("click", event => {
  event.preventDefault();
  activateTab(button.dataset.tab);
}));

async function loadStatus() {
  try {
    const data = await api("/api/status");
    state.registrationOpen = data.registrationOpen;
    $("#occupied-count").textContent = data.occupied;
    $("#available-count").textContent = data.available;
    $("#confirmed-total").textContent = data.confirmed.length;
    $("#waitlist-total").textContent = data.waitlist.length;
    $("#registration-state").textContent = data.registrationOpen ? "Inscricoes abertas" : "Inscricoes encerradas";
    $("#registration-submit").disabled = !data.registrationOpen;
    $("#registration-submit").textContent = data.registrationOpen ? "Cadastrar participacao" : "Aguardar abertura";

    $("#confirmed-list").innerHTML = data.confirmed.length ? data.confirmed.map(row => `
      <div class="person-row">
        <div><strong>${escapeHtml(row.name)}</strong><br><span>${escapeHtml(row.apartment)}</span></div>
        <div class="person-count"><strong>${row.counted}</strong><br><span>${row.counted === 1 ? "vaga" : "vagas"}</span></div>
        ${localTokens.registrations[row.id] ? `<button class="cancel-button" data-cancel="${row.id}" type="button">Cancelar</button>` : ""}
      </div>`).join("") : '<p class="empty">Ainda nao ha participantes confirmados.</p>';
    $("#waitlist-list").innerHTML = data.waitlist.length ? data.waitlist.map((row, index) => `
      <div class="person-row">
        <div><strong>${index + 1}. ${escapeHtml(row.name)}</strong><br><span>${escapeHtml(row.apartment)}</span></div>
        <div class="person-count"><strong>${row.counted}</strong><br><span>${row.counted === 1 ? "vaga" : "vagas"}</span></div>
        ${localTokens.registrations[row.id] ? `<button class="cancel-button" data-cancel="${row.id}" type="button">Cancelar</button>` : ""}
      </div>`).join("") : '<p class="empty">A lista de espera esta vazia.</p>';

    $$(".cancel-button").forEach(button => button.addEventListener("click", () => cancelRegistration(Number(button.dataset.cancel))));
  } catch (error) {
    toast(error.message);
  }
}

$("#registration-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const submit = $("#registration-submit");
  submit.disabled = true;
  try {
    const data = await api("/api/registrations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: form.get("name"),
        apartment: form.get("apartment"),
        adults: Number(form.get("adults")),
        childrenUnder5: Number(form.get("childrenUnder5")),
        children5Plus: Number(form.get("children5Plus")),
      }),
    });
    localTokens.registrations[data.id] = data.editToken;
    saveTokens();
    event.currentTarget.reset();
    event.currentTarget.elements.adults.value = 1;
    toast(data.status === "confirmed" ? "Inscricao confirmada!" : "Cadastro incluido na lista de espera.");
    await loadStatus();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = !state.registrationOpen;
  }
});

async function cancelRegistration(id) {
  if (!confirm("Deseja cancelar este cadastro? A vaga sera reavaliada para a lista de espera.")) return;
  try {
    await api(`/api/registrations/${id}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ editToken: localTokens.registrations[id] }),
    });
    delete localTokens.registrations[id];
    saveTokens();
    toast("Cadastro cancelado. A fila foi atualizada.");
    await loadStatus();
  } catch (error) {
    toast(error.message);
  }
}

async function loadFood() {
  try {
    const data = await api("/api/food");
    $("#food-list").innerHTML = data.items.length ? data.items.map(row => {
      const owns = localTokens.food[row.id];
      return `<tr>
        <td>${escapeHtml(row.name)}</td>
        <td>${escapeHtml(row.apartment)}</td>
        <td>${escapeHtml(row.item)}</td>
        <td>${row.people}</td>
        <td>${owns ? `<div class="row-actions"><button class="icon-button" type="button" data-food-edit="${row.id}" title="Editar">Editar</button><button class="icon-button" type="button" data-food-delete="${row.id}" title="Excluir">Excluir</button></div>` : ""}</td>
      </tr>`;
    }).join("") : '<tr><td colspan="5" class="empty">Nenhum prato ou bebida cadastrado.</td></tr>';
    $$("[data-food-edit]").forEach(button => button.addEventListener("click", () => startFoodEdit(Number(button.dataset.foodEdit))));
    $$("[data-food-delete]").forEach(button => button.addEventListener("click", () => deleteFood(Number(button.dataset.foodDelete))));
  } catch (error) {
    toast(error.message);
  }
}

$("#food-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const id = form.get("id");
  const payload = { name: form.get("name"), apartment: form.get("apartment"), item: form.get("item"), people: Number(form.get("people")) };
  try {
    if (id) {
      await api(`/api/food/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, editToken: localTokens.food[id] }),
      });
      toast("Registro atualizado.");
      resetFoodForm();
    } else {
      const data = await api("/api/food", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      localTokens.food[data.id] = data.editToken;
      saveTokens();
      toast("Alimento ou bebida adicionado.");
      event.currentTarget.reset();
      event.currentTarget.elements.people.value = 1;
    }
    await loadFood();
  } catch (error) {
    toast(error.message);
  }
});

async function startFoodEdit(id) {
  const data = await api("/api/food");
  const row = data.items.find(item => item.id === id);
  if (!row) return;
  const form = $("#food-form");
  form.elements.id.value = id;
  form.elements.name.value = row.name;
  form.elements.apartment.value = row.apartment;
  form.elements.item.value = row.item;
  form.elements.people.value = row.people;
  $("#food-submit").textContent = "Salvar alteracoes";
  $("#food-cancel").hidden = false;
  form.scrollIntoView({ behavior: "smooth", block: "center" });
}

function resetFoodForm() {
  const form = $("#food-form");
  form.reset();
  form.elements.id.value = "";
  form.elements.people.value = 1;
  $("#food-submit").textContent = "Adicionar à lista";
  $("#food-cancel").hidden = true;
}
$("#food-cancel").addEventListener("click", resetFoodForm);

async function deleteFood(id) {
  if (!confirm("Deseja excluir este registro?")) return;
  try {
    await api(`/api/food/${id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ editToken: localTokens.food[id] }),
    });
    delete localTokens.food[id];
    saveTokens();
    toast("Registro excluido.");
    await loadFood();
  } catch (error) {
    toast(error.message);
  }
}

const initialTab = location.hash.replace("#", "");
activateTab(["inscricoes", "comidas"].includes(initialTab) ? initialTab : "inscricoes");
loadStatus();
loadFood();

try {
  const events = new EventSource("/api/events");
  events.addEventListener("registrations", loadStatus);
  events.addEventListener("food", loadFood);
} catch {}
