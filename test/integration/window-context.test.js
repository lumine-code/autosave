const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
describe("autosave in editor windows", () => {
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("autosave");
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("autosave");
    await lumine.workspace.discardEditorWindows();
  });
  it("observes an auxiliary editor blur and removes its native listeners on attach", async (t) => {
    const editor = await lumine.workspace.open();
    const extra = await lumine.workspace.detachItem(editor, { show: false });
    const main = lumine.packages.getActivePackage("autosave").mainModule;
    const save = t.mock.method(main, "autosavePaneItem", () => {});
    const nativeWindow = extra.getDocument().defaultView;
    editor.getElement().dispatchEvent(new nativeWindow.FocusEvent("blur"));
    assert.ok(save.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [editor])));
    await lumine.workspace.attachWindow(extra);
    save.mock.resetCalls();
    nativeWindow.dispatchEvent(new nativeWindow.FocusEvent("blur"));
    assert.equal(save.mock.callCount(), 0);
  });
});
