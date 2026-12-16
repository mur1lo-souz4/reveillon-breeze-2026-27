// Popup de confirmação personalizado, usado no lugar de confirm()/prompt().
// siteConfirm({ title, message, confirmLabel, cancelLabel, danger, requireText }) -> Promise<boolean>
(function () {
  let dialog;

  function build() {
    dialog = document.createElement("dialog");
    dialog.className = "edit-dialog site-dialog";
    dialog.setAttribute("aria-labelledby", "site-dialog-title");
    dialog.setAttribute("aria-describedby", "site-dialog-message");
    dialog.innerHTML = `
      <form method="dialog" class="edit-dialog-form">
        <h2 id="site-dialog-title"></h2>
        <p id="site-dialog-message" class="site-dialog-message"></p>
        <label class="field site-dialog-field" hidden>
          <span class="site-dialog-field-label"></span>
          <input class="site-dialog-input" autocomplete="off" spellcheck="false">
        </label>
        <div class="edit-dialog-actions">
          <button class="button secondary site-dialog-cancel" type="button"></button>
          <button class="button primary site-dialog-confirm" type="submit"></button>
        </div>
      </form>`;
    document.body.append(dialog);
  }

  window.siteConfirm = function siteConfirm(options = {}) {
    if (!dialog) build();
    const {
      title = "Confirmar",
      message = "",
      confirmLabel = "Confirmar",
      cancelLabel = "Cancelar",
      danger = false,
      requireText = "",
    } = options;

    const form = dialog.querySelector("form");
    const confirmButton = dialog.querySelector(".site-dialog-confirm");
    const cancelButton = dialog.querySelector(".site-dialog-cancel");
    const field = dialog.querySelector(".site-dialog-field");
    const input = dialog.querySelector(".site-dialog-input");

    dialog.querySelector("#site-dialog-title").textContent = title;
    dialog.querySelector("#site-dialog-message").textContent = message;
    confirmButton.textContent = confirmLabel;
    cancelButton.textContent = cancelLabel;
    confirmButton.classList.toggle("primary", !danger);
    confirmButton.classList.toggle("danger-solid", danger);

    field.hidden = !requireText;
    input.value = "";
    dialog.querySelector(".site-dialog-field-label").textContent = requireText ? `Digite ${requireText} para confirmar` : "";
    const updateConfirmState = () => { confirmButton.disabled = Boolean(requireText) && input.value.trim() !== requireText; };
    updateConfirmState();

    return new Promise(resolve => {
      let result = false;
      const onInput = () => updateConfirmState();
      const onSubmit = event => {
        event.preventDefault();
        if (confirmButton.disabled) return;
        result = true;
        dialog.close();
      };
      const onCancel = () => dialog.close();
      const onBackdrop = event => { if (event.target === dialog) dialog.close(); };
      const onClose = () => {
        input.removeEventListener("input", onInput);
        form.removeEventListener("submit", onSubmit);
        cancelButton.removeEventListener("click", onCancel);
        dialog.removeEventListener("click", onBackdrop);
        dialog.removeEventListener("close", onClose);
        resolve(result);
      };
      input.addEventListener("input", onInput);
      form.addEventListener("submit", onSubmit);
      cancelButton.addEventListener("click", onCancel);
      dialog.addEventListener("click", onBackdrop);
      dialog.addEventListener("close", onClose);
      dialog.showModal();
      (requireText ? input : cancelButton).focus();
    });
  };
})();
