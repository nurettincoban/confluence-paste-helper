// Toolbar popup: view and edit the extension's defaults.

const CONTROL_IDS = ['showDialog', 'uploadImages', 'keepCaptions', 'convertPanels', 'tableWidth'];

async function init() {
  const settings = await PasteSettings.load();
  for (const id of CONTROL_IDS) {
    const el = document.getElementById(id);
    if (el.type === 'checkbox') el.checked = settings[id];
    else el.value = settings[id];
    el.addEventListener('change', persist);
  }
}

async function persist() {
  const choices = {};
  for (const id of CONTROL_IDS) {
    const el = document.getElementById(id);
    choices[id] = el.type === 'checkbox' ? el.checked : el.value;
  }
  await PasteSettings.save(choices);
}

init();
