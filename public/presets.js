// Itens de comida pré-definidos, usados no site público e na administração.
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

window.foodPresetOptionsHtml = function foodPresetOptionsHtml() {
  const esc = value => {
    const element = document.createElement("div");
    element.textContent = String(value);
    return element.innerHTML;
  };
  const attr = value => esc(value).replace(/"/g, "&quot;");
  let html = '<option value="">Selecione um item...</option>';
  for (const [group, items] of Object.entries(window.FOOD_PRESETS)) {
    html += `<optgroup label="${attr(group)}">`
      + items.map(item => `<option value="${attr(item)}">${esc(item)}</option>`).join("")
      + "</optgroup>";
  }
  html += '<option value="__other__">Outro (especificar)...</option>';
  return html;
};
