// Shared settings, used by both the content script and the toolbar popup.

const PasteSettings = {
  DEFAULTS: {
    showDialog: true,
    uploadImages: true,
    keepCaptions: true,
    convertPanels: true,
    tableWidth: 'default', // 'default' | 'wide' | 'full-width'
  },

  async load() {
    try {
      const stored = await chrome.storage.sync.get(this.DEFAULTS);
      return { ...this.DEFAULTS, ...stored };
    } catch {
      return { ...this.DEFAULTS };
    }
  },

  async save(choices) {
    const entries = {};
    for (const key of Object.keys(this.DEFAULTS)) {
      if (key in choices) entries[key] = choices[key];
    }
    try {
      await chrome.storage.sync.set(entries);
    } catch {
      // storage unavailable (rare); the paste itself still proceeds
    }
  },
};
