const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

const state = { registrationOpen: false };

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

function showManagementKey(key) {
  $("#management-key").value = key;
  const notice = $("#management-key-notice");
  notice.hidden = false;
  notice.scrollIntoView({ behavior: "smooth", block: "center" });
}

$("#copy-management-key").addEventListener("click", async () => {
  const field = $("#management-key");
  try {
    await navigator.clipboard.writeText(field.value);
    toast("Chave copiada. Guarde-a em local seguro.");
  } catch {
    field.focus();
    field.select();
    toast("Selecione e copie a chave para guardá-la em local seguro.");
  }
});

$("#dismiss-management-key").addEventListener("click", () => {
  $("#management-key-notice").hidden = true;
  $("#management-key").value = "";
});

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
    tab.tabIndex = selected ? 0 : -1;
  });
  if (updateLocation) {
    history.replaceState(null, "", `#${name}`);
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function participantEntry(row, label) {
  const registrationName = label ? `${label} ${row.name}` : row.name;
  return `
    <div class="person-row">
      <div><strong>${escapeHtml(registrationName)}</strong><br><span>${escapeHtml(row.apartment)}</span></div>
      <div class="person-count">
        <button class="count-toggle" data-companion-toggle="${row.id}" type="button" aria-expanded="false" aria-controls="companions-${row.id}" aria-label="Mostrar acompanhantes de ${escapeHtml(row.name)}">
          <strong>${row.counted}</strong><br><span>${row.counted === 1 ? "vaga" : "vagas"}</span>
        </button>
      </div>
      ${row.canManage ? `<button class="cancel-button" data-cancel="${row.id}" type="button">Desinscrever</button>` : ""}
      <div class="companion-details" id="companions-${row.id}" data-companion-details="${row.id}" aria-live="polite" hidden></div>
    </div>`;
}

async function toggleCompanions(button) {
  const id = button.dataset.companionToggle;
  const details = document.getElementById(`companions-${id}`);
  const expanded = button.getAttribute("aria-expanded") === "true";
  if (expanded) {
    button.setAttribute("aria-expanded", "false");
    details.hidden = true;
    return;
  }

  button.setAttribute("aria-expanded", "true");
  details.hidden = false;
  if (details.dataset.loaded === "true") return;
  details.textContent = "Carregando acompanhantes...";
  button.disabled = true;
  try {
    const data = await api(`/api/registrations/${id}/companions`);
    if (data.companions.length) {
      details.innerHTML = `<strong>Acompanhantes</strong><ul>${data.companions.map(name => `<li>${escapeHtml(name)}</li>`).join("")}</ul>`;
      if (data.companions.length < data.companionCount) {
        details.innerHTML += "<p>Os nomes de alguns acompanhantes não foram informados neste cadastro.</p>";
      }
    } else {
      details.textContent = data.companionCount
        ? "Os nomes dos acompanhantes não foram informados neste cadastro."
        : "Nenhum acompanhante cadastrado.";
    }
    details.dataset.loaded = "true";
  } catch (error) {
    details.textContent = "Não foi possível carregar os acompanhantes.";
    button.setAttribute("aria-expanded", "false");
    details.hidden = true;
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}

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
    const ownRegistration = [...data.confirmed, ...data.waitlist].find(row => row.canManage);
    const hasOwnRegistration = Boolean(ownRegistration);
    $("#tab-inscricoes").textContent = hasOwnRegistration ? "Minha inscrição" : "Fazer inscrição";
    $("#inscricoes-title").textContent = hasOwnRegistration ? "Minha inscrição" : "Fazer inscrição";
    $("#registration-form").hidden = hasOwnRegistration;
    $("#registration-active-message").hidden = !hasOwnRegistration;
    if (ownRegistration) {
      $("#registration-active-message").textContent = ownRegistration.status === "confirmed"
        ? "Sua inscrição está confirmada. Para se desinscrever, use a ação na lista ou em Participantes."
        : "Sua inscrição está na lista de espera. Para se desinscrever, use a ação na lista ou em Participantes.";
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

    $$("[data-companion-toggle]").forEach(button => button.addEventListener("click", () => toggleCompanions(button)));
    $$(".cancel-button").forEach(button => button.addEventListener("click", () => cancelRegistration(Number(button.dataset.cancel))));
  } catch (error) {
    toast(error.message);
  }
}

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
        foodItems: form.get("foodItems"),
      }),
    });
    showManagementKey(data.editToken);
    formElement.reset();
    const statusMessage = data.status === "confirmed" ? "Inscricao confirmada!" : "Cadastro incluido na lista de espera.";
    toast(data.foodItemIds && data.foodItemIds.length
      ? `${statusMessage} Comidas/bebidas cadastradas.`
      : statusMessage);
    await loadStatus();
    await loadFood();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = !state.registrationOpen;
  }
});

async function cancelRegistration(id) {
  if (!confirm("Deseja se desinscrever? A vaga sera reavaliada para a lista de espera.")) return;
  const editToken = prompt("Informe a chave de gerenciamento desta inscrição:");
  if (!editToken) return;
  try {
    await api(`/api/registrations/${id}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ editToken }),
    });
    toast("Inscrição cancelada. A fila foi atualizada.");
    await loadStatus();
    await loadFood();
  } catch (error) {
    toast(error.message);
  }
}

async function loadFood() {
  try {
    const data = await api("/api/food");
    if (!data.storageReady) {
      $("#food-list").innerHTML = '<tr><td colspan="5" class="empty">Lista indisponível até configurar o banco persistente.</td></tr>';
      return;
    }
    $("#food-list").innerHTML = data.items.length ? data.items.map(row => {
      const owns = row.canManage;
      const unregisterButton = row.registrationId
        ? `<button class="icon-button" type="button" data-unregister="${row.registrationId}">Desinscrever</button>`
        : `<button class="icon-button" type="button" data-food-delete="${row.id}" title="Excluir item">Excluir</button>`;
      return `<tr>
        <td>${escapeHtml(row.name)}</td>
        <td>${escapeHtml(row.apartment)}</td>
        <td>${escapeHtml(row.item)}</td>
        <td>${row.people}</td>
        <td>${owns ? `<div class="row-actions"><button class="icon-button" type="button" data-food-edit="${row.id}" title="Editar">Editar</button>${unregisterButton}</div>` : ""}</td>
      </tr>`;
    }).join("") : '<tr><td colspan="5" class="empty">Nenhum prato ou bebida cadastrado.</td></tr>';
    $$("[data-food-edit]").forEach(button => button.addEventListener("click", () => startFoodEdit(Number(button.dataset.foodEdit))));
    $$("[data-food-delete]").forEach(button => button.addEventListener("click", () => deleteFood(Number(button.dataset.foodDelete))));
    $$("[data-unregister]").forEach(button => button.addEventListener("click", () => cancelRegistration(Number(button.dataset.unregister))));
  } catch (error) {
    toast(error.message);
  }
}

async function startFoodEdit(id) {
  try {
    const data = await api("/api/food");
    const row = data.items.find(item => item.id === id);
    if (!row || !row.canManage) {
      toast("Este registro não está disponível para edição neste dispositivo.");
      await loadFood();
      return;
    }
    editingFood = row;
    $("#food-edit-item").value = row.item;
    $("#food-edit-token").value = "";
    $("#food-edit-dialog").showModal();
    $("#food-edit-item").focus();
  } catch (error) {
    toast(error.message);
  }
}

let editingFood = null;

$("#food-edit-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!editingFood) return;
  const form = new FormData(event.currentTarget);
  const item = String(form.get("item") || "").trim();
  const editToken = String(form.get("editToken") || "");
  if (!item) {
    const itemField = $("#food-edit-item");
    itemField.setCustomValidity("Informe a comida ou bebida.");
    itemField.reportValidity();
    return;
  }
  const row = editingFood;
  const submit = $("#food-edit-submit");
  submit.disabled = true;
  try {
    await api(`/api/food/${row.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: row.name, apartment: row.apartment, item, people: row.people, editToken }),
    });
    $("#food-edit-dialog").close();
    toast("Registro atualizado.");
    await loadFood();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = false;
  }
});

$("#food-edit-item").addEventListener("input", event => event.currentTarget.setCustomValidity(""));
$("#food-edit-cancel").addEventListener("click", () => $("#food-edit-dialog").close());
$("#food-edit-dialog").addEventListener("click", event => {
  if (event.target === event.currentTarget) event.currentTarget.close();
});
$("#food-edit-dialog").addEventListener("close", () => {
  editingFood = null;
  $("#food-edit-item").value = "";
  $("#food-edit-token").value = "";
});

async function deleteFood(id) {
  if (!confirm("Deseja excluir este registro?")) return;
  const editToken = prompt("Informe a chave de gerenciamento deste registro:");
  if (!editToken) return;
  try {
    await api(`/api/food/${id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ editToken }),
    });
    toast("Registro excluido.");
    await loadFood();
  } catch (error) {
    toast(error.message);
  }
}

const initialTab = location.hash.slice(1);
activateTab(initialTab === "participantes" ? "participantes" : "inscricoes", false);
loadStatus();
loadFood();

let refreshPending = false;
async function refreshLists() {
  if (document.visibilityState !== "visible" || refreshPending) return;
  refreshPending = true;
  try {
    await Promise.all([loadStatus(), loadFood()]);
  } finally {
    refreshPending = false;
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshLists();
});
setInterval(refreshLists, 15000);
