const fs = require("fs");
const { CompositeDisposable, Disposable, isSaveCancellationError } = require("lumine");
const { dontSaveIf, shouldSave } = require("./controls");

module.exports = {
  provideBackgroundTips() {
    return {
      packageName: "autosave",
      tips: [
        "Lumine can save an editor the moment it loses focus. Turn on autosave in the Settings view.",
      ],
    };
  },

  subscriptions: null,

  provideAutosave() {
    return { dontSaveIf };
  },

  activate() {
    this.subscriptions = new CompositeDisposable();

    this.subscriptions.add(
      lumine.workspace.observeWindows((editorWindow) => {
        const window = editorWindow.getDocument().defaultView;
        const handleBlur = (event) => {
          if (event.target === window) this.autosaveAllPaneItems();
          else if (event.target.matches?.("lumine-text-editor:not([mini])"))
            return this.autosavePaneItem(event.target.getModel());
        };
        window.addEventListener("blur", handleBlur, true);
        const lease = new CompositeDisposable(
          new Disposable(() => window.removeEventListener("blur", handleBlur, true)),
          editorWindow.onWillDestroy(() => {
            this.subscriptions.remove(lease);
            lease.dispose();
          }),
        );
        this.subscriptions.add(lease);
      }),
    );

    this.subscriptions.add(
      lumine.workspace.onDidAddPaneItem(({ item }) => this.autosavePaneItem(item, true)),
    );
    this.subscriptions.add(
      lumine.workspace.onWillDestroyPaneItem(({ item }) => this.autosavePaneItem(item)),
    );
  },

  deactivate() {
    this.subscriptions?.dispose();
    this.subscriptions = null;
    return this.autosaveAllPaneItems();
  },

  async autosavePaneItem(paneItem, create = false) {
    if (lumine.window.isUnloading()) return;
    if (!lumine.config.get("autosave.enabled")) return;
    if (!paneItem) return;
    if (!paneItem.getURI?.()) return;
    if (paneItem.getFileState?.() !== "modified") return;
    if (!paneItem.getPath?.()) return;
    if (paneItem.canSaveAutomatically?.() === false) return;
    if (!shouldSave(paneItem)) return;

    try {
      const stats = fs.statSync(paneItem.getPath());
      if (!stats.isFile()) return;
    } catch (e) {
      if (e.code !== "ENOENT") return;
      if (!create) return;
    }

    const pane = lumine.workspace.paneForItem(paneItem);
    try {
      if (pane) {
        return await pane.saveItem(paneItem, undefined, { autoSave: true });
      }
      if (typeof paneItem.save === "function") {
        return await (lumine.workspace.isTextEditor(paneItem)
          ? paneItem.save({ autoSave: true })
          : paneItem.save());
      }
    } catch (error) {
      if (!isSaveCancellationError(error)) throw error;
    }
  },

  autosaveAllPaneItems() {
    return Promise.all(
      lumine.workspace.getPaneItems().map((paneItem) => this.autosavePaneItem(paneItem)),
    );
  },
};
