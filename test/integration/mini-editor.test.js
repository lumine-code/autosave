const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
describe("Autosave file editor blur scope", () => {
  let editor, file;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    lumine.config.set("autosave.enabled", true);
    await lumine.packages.activatePackage("autosave");
    file = path.join(lumine.getConfigDirPath(), "mini-blur-file.txt");
    fs.writeFileSync(file, "saved");
  });
  afterEach(async () => {
    editor?.destroy();
    await lumine.packages.deactivatePackage("autosave");
    fs.unlinkSync(file);
  });
  for (const mini of [true, false]) {
    it(`${mini ? "skips a mini" : "saves a regular"} real editor with a path on blur`, async (t) => {
      editor = lumine.workspace.buildTextEditor({ mini });
      editor.getBuffer().setPath(file);
      editor.setText("changed");
      const element = lumine.views.getView(editor);
      lumine.workspace.getElement().appendChild(element);
      const save = t.mock.method(editor, "save");
      const didSave = t.mock.fn();
      editor.onDidSave(didSave);
      element.dispatchEvent(new FocusEvent("blur"));
      if (mini) {
        if (save.mock.callCount() > 0) await save.mock.calls.at(-1).result;
        assert.equal(save.mock.callCount(), 0);
        assert.equal(fs.readFileSync(file, "utf8"), "saved");
      } else {
        assert.equal(save.mock.callCount(), 1);
        await save.mock.calls.at(-1).result;
        assert.deepEqual(
          didSave.mock.calls.map((call) => call.arguments),
          [[{ path: editor.getPath(), autoSave: true }]],
        );
        assert.equal(fs.readFileSync(file, "utf8"), "changed");
      }
    });
  }
});
