const fs = require("fs");
const { CompositeDisposable, Disposable, isSaveCancellationError } = require("lumine");
const { dontSaveIf, shouldSave } = require("./controls");

const textSaves = new WeakMap();

function autosavePath(paneItem, create) {
  if (lumine.window.isUnloading()) return;
  if (!lumine.config.get("autosave.enabled")) return;
  if (!paneItem?.getURI?.()) return;
  if (paneItem.getFileState?.() !== "modified") return;
  const filePath = paneItem.getPath?.();
  if (!filePath) return;
  if (paneItem.canSaveAutomatically?.() === false) return;
  if (!shouldSave(paneItem)) return;

  try {
    if (!fs.statSync(filePath).isFile()) return;
  } catch (error) {
    if (error.code !== "ENOENT" || !create) return;
  }
  return filePath;
}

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
    const filePath = autosavePath(paneItem, create);
    if (!filePath) return;
    if (!lumine.workspace.isTextEditor(paneItem)) return this.savePaneItem(paneItem);

    // Copies of an editor write the same buffer. Repeated triggers for the
    // current revision share its save, including callers waiting to close.
    const buffer = paneItem.getBuffer();
    const request = { paneItem, filePath, create, revision: buffer.getTextRevision() };
    const active = textSaves.get(buffer);
    if (active) {
      if (active.current.revision === request.revision && active.current.filePath === filePath)
        return active.current.promise;

      // The next revision has its own result. Callers queued behind the
      // current write share the newest request even if that write fails.
      const next = (active.next ??= Promise.withResolvers());
      Object.assign(next, request);
      return next.promise;
    }

    const current = { ...request, ...Promise.withResolvers() };
    const operation = { current, next: null };
    textSaves.set(buffer, operation);
    void this.drainTextSaves(buffer, operation);
    return current.promise;
  },

  async drainTextSaves(buffer, operation) {
    let first = true;
    try {
      while (operation.current) {
        const request = operation.current;
        const { paneItem, filePath, create, resolve, reject } = request;
        try {
          if (first || (!paneItem.isDestroyed() && autosavePath(paneItem, create) === filePath)) {
            request.revision = buffer.getTextRevision();
            resolve(await this.savePaneItem(paneItem));
          } else {
            resolve();
          }
        } catch (error) {
          reject(error);
        }
        operation.current = operation.next;
        operation.next = null;
        first = false;
      }
    } finally {
      textSaves.delete(buffer);
    }
  },

  async savePaneItem(paneItem) {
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
