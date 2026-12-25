// Itens pré-definidos de comida e bebida, usados no site público e na administração.
window.FOOD_PRESETS = {
  "Entradas": [
    "Salgadinhos",
    "Tortas salgadas",
    "Empadão",
  ],
  "Comidas": [
    "Lasanha",
    "Salpicão",
    "Pernil ou Lombo com arroz e farofa",
    "Camusquim",
    "Fricassê de frango com arroz",
    "Strogonoff com arroz",
    "Pirarucu de casaca",
  ],
  "Sobremesas": [
    "Taça da Felicidade",
    "Nega Maluca",
    "Pavê",
    "Pudim de leite",
    "Mousse",
  ],
};

window.DRINK_PRESETS = {
  "Bebidas": [
    "Refrigerante",
    "Suco",
  ],
};

function optionsHtml(items, placeholder, includeOther) {
  const esc = value => {
    const element = document.createElement("div");
    element.textContent = String(value);
    return element.innerHTML;
  };
  const attr = value => esc(value).replace(/"/g, "&quot;");
  let html = `<option value="">${esc(placeholder)}</option>`;
  html += (items || []).map(item => `<option value="${attr(item)}">${esc(item)}</option>`).join("");
  if (includeOther) html += '<option value="__other__">Outro (especificar)...</option>';
  return html;
}

// Um select por categoria (Entrada, Comida, Sobremesa), cada um com "Outro".
window.entradaPresetOptionsHtml = function entradaPresetOptionsHtml() {
  return optionsHtml(window.FOOD_PRESETS["Entradas"], "Selecione uma entrada...", true);
};
window.comidaPresetOptionsHtml = function comidaPresetOptionsHtml() {
  return optionsHtml(window.FOOD_PRESETS["Comidas"], "Selecione uma comida...", true);
};
window.sobremesaPresetOptionsHtml = function sobremesaPresetOptionsHtml() {
  return optionsHtml(window.FOOD_PRESETS["Sobremesas"], "Selecione uma sobremesa...", true);
};

// Bebidas nao tem "Outro": cada uma pede sabor e quantidade num campo proprio.
window.drinkPresetOptionsHtml = function drinkPresetOptionsHtml() {
  return optionsHtml(window.DRINK_PRESETS["Bebidas"], "Selecione uma bebida...", false);
};
