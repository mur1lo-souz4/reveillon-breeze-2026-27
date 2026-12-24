// Itens pré-definidos de comida e bebida, usados no site público e na administração.
window.FOOD_PRESETS = {
  "Pratos": [
    "Lasanha",
    "Salpicão",
    "Pernil ou Lombo com arroz e farofa",
    "Camusquim",
    "Fricassê de frango com arroz",
    "Vatapá com arroz",
    "Strogonoff com arroz",
    "Pirarucu de casaca",
  ],
  "Sobremesas": [
    "Taça da Felicidade",
    "Nega Maluca",
  ],
};

window.DRINK_PRESETS = {
  "Bebidas": [
    "Refrigerante",
    "Cerveja",
    "Suco",
    "Espumante / Champagne",
    "Vinho",
    "Drinks / Caipirinha",
  ],
};

function presetOptionsHtml(presets, placeholder) {
  const esc = value => {
    const element = document.createElement("div");
    element.textContent = String(value);
    return element.innerHTML;
  };
  const attr = value => esc(value).replace(/"/g, "&quot;");
  let html = `<option value="">${esc(placeholder)}</option>`;
  for (const [group, items] of Object.entries(presets)) {
    html += `<optgroup label="${attr(group)}">`
      + items.map(item => `<option value="${attr(item)}">${esc(item)}</option>`).join("")
      + "</optgroup>";
  }
  html += '<option value="__other__">Outro (especificar)...</option>';
  return html;
}

window.foodPresetOptionsHtml = function foodPresetOptionsHtml() {
  return presetOptionsHtml(window.FOOD_PRESETS, "Selecione uma comida...");
};

window.drinkPresetOptionsHtml = function drinkPresetOptionsHtml() {
  return presetOptionsHtml(window.DRINK_PRESETS, "Selecione uma bebida...");
};
