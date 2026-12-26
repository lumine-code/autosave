const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("fs");
const path = require("path");

describe("autosave with buffer save confirmation", () => {
  const confirmation = { message: "Allow changes to this example?" };
  const original = "original example\n";
  const changed = "changed example\n";
  const later = "later change\n";
  const fixtureRoot = path.resolve(__dirname, "../../spec/fixtures");
  let main, directory, filePath, editor, editors, subscriptions, operations;

  beforeEach(async () => {
    lumine.config.set("autosave.enabled", false);
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage(path.join(__dirname, "..", ".."))).mainModule;
    editors = [];
    subscriptions = [];
    operations = [];
    directory = fs.mkdtempSync(path.join(fixtureRoot, "autosave-confirmation-"));
    filePath = path.join(directory, "example.txt");
    fs.writeFileSync(filePath, original);
    editor = await lumine.workspace.open(filePath);
    editors.push(editor);
    await editor.getBuffer().getFileWatchStartPromise();
  });

  afterEach(async () => {
    lumine.config.set("autosave.enabled", false);
    lumine.notifications.clear();
    for (const subscription of subscriptions) subscription.dispose();
    for (const item of editors) item.destroy();
    await Promise.allSettled(operations);
    await lumine.packages.deactivatePackage("autosave");
    if (path.dirname(directory) !== fixtureRoot) throw new Error("Unexpected fixture directory");
    await fs.promises.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  });

  function nextConfirmation() {
    return new Promise((resolve) => {
      const subscription = lumine.notifications.onDidAddNotification((notification) => {
        if (notification.getMessage() !== confirmation.message) return;
        subscription.dispose();
        resolve(notification);
      });
      subscriptions.push(subscription);
    });
  }

  function click(notification, text) {
    const button = notification.getOptions().buttons.find((item) => item.text === text);
    assert.notEqual(button, undefined);
    button.onDidClick();
  }

  async function chooseManualSave(choice, item = editor) {
    const next = nextConfirmation();
    const saving = item.save();
    saving.catch(() => {});
    operations.push(saving);
    const notification = await next;
    assert.deepEqual(
      notification.getOptions().buttons.map((button) => button.text),
      ["Yes, remember", "Yes", "No"],
    );
    click(notification, choice);
    if (choice === "No") await assert.rejects(saving);
    else await saving;
    return notification;
  }

  async function blur(t, item = editor) {
    const save = t.mock.method(main, "autosavePaneItem");
    save.mock.resetCalls();
    const element = item.getElement();
    element.dispatchEvent(new element.ownerDocument.defaultView.FocusEvent("blur"));
    assert.ok(save.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [item])));
    await save.mock.calls.at(-1).result;
  }

  it("skips an undecided protected buffer on blur without opening a warning", async (t) => {
    editor.setSaveConfirmation(confirmation);
    editor.setText(changed);
    lumine.config.set("autosave.enabled", true);
    const added = t.mock.method(lumine.notifications, "addWarning");

    await blur(t);

    assert.equal(fs.readFileSync(filePath, "utf8"), original);
    assert.equal(editor.getFileState(), "modified");
    assert.equal(added.mock.callCount(), 0);
  });

  it("leaves later automatic saves blocked after Yes permits one manual save", async (t) => {
    editor.setSaveConfirmation(confirmation);
    editor.setText(changed);
    await chooseManualSave("Yes");
    editor.setText(later);
    lumine.config.set("autosave.enabled", true);
    const added = t.mock.method(lumine.notifications, "addWarning");

    await blur(t);

    assert.equal(fs.readFileSync(filePath, "utf8"), changed);
    assert.equal(editor.getText(), later);
    assert.equal(editor.getFileState(), "modified");
    assert.equal(added.mock.callCount(), 0);
  });

  it("allows later blur saves after Yes, remember while still requiring global opt-in", async (t) => {
    editor.setSaveConfirmation(confirmation);
    editor.setText(changed);
    await chooseManualSave("Yes, remember");
    editor.setSaveConfirmation({ ...confirmation });
    assert.equal(editor.canSaveAutomatically(), true);
    assert.deepEqual(editor.getSaveConfirmation(), confirmation);
    assert.equal(lumine.config.get("autosave.enabled"), false);
    editor.setText(later);
    const added = t.mock.method(lumine.notifications, "addWarning");

    await blur(t);
    assert.equal(fs.readFileSync(filePath, "utf8"), changed);
    lumine.config.set("autosave.enabled", true);
    await blur(t);

    assert.equal(fs.readFileSync(filePath, "utf8"), later);
    assert.equal(editor.getFileState(), "unmodified");
    assert.equal(added.mock.callCount(), 0);
  });

  it("keeps automatic saves silent after No cancels a manual attempt", async (t) => {
    editor.setSaveConfirmation(confirmation);
    editor.setText(changed);
    await chooseManualSave("No");
    lumine.config.set("autosave.enabled", true);
    const added = t.mock.method(lumine.notifications, "addWarning");

    await blur(t);

    assert.equal(fs.readFileSync(filePath, "utf8"), original);
    assert.equal(editor.getFileState(), "modified");
    assert.equal(added.mock.callCount(), 0);
  });

  it("saves unflagged buffers normally on blur", async (t) => {
    editor.setText(changed);
    lumine.config.set("autosave.enabled", true);
    const added = t.mock.method(lumine.notifications, "addWarning");

    await blur(t);

    assert.equal(fs.readFileSync(filePath, "utf8"), changed);
    assert.equal(editor.getFileState(), "unmodified");
    assert.equal(added.mock.callCount(), 0);
  });

  it("shares the flag and Always approval between copies of the same buffer", async (t) => {
    editor.setSaveConfirmation(confirmation);
    editor.setText(changed);
    const copy = editor.copy();
    editors.push(copy);
    lumine.workspace.getActivePane().splitRight({ items: [copy] });
    assert.equal(copy.getBuffer(), editor.getBuffer());
    assert.deepEqual(copy.getSaveConfirmation(), confirmation);
    lumine.config.set("autosave.enabled", true);
    const added = t.mock.method(lumine.notifications, "addWarning");
    await blur(t, copy);
    assert.equal(fs.readFileSync(filePath, "utf8"), original);
    assert.equal(added.mock.callCount(), 0);

    await chooseManualSave("Yes, remember", copy);
    editor.setSaveConfirmation({ ...confirmation });
    assert.equal(editor.canSaveAutomatically(), true);
    assert.equal(copy.canSaveAutomatically(), true);
    copy.setText(later);
    added.mock.resetCalls();
    await blur(t, editor);

    assert.equal(fs.readFileSync(filePath, "utf8"), later);
    assert.equal(copy.getFileState(), "unmodified");
    assert.equal(added.mock.callCount(), 0);
  });

  it("keeps custom saveable items working and preserves unexpected write errors", async (t) => {
    const item = {
      getURI: () => filePath,
      getPath: () => filePath,
      getFileState: () => "modified",
      save: t.mock.fn(() => fs.promises.writeFile(filePath, changed)),
    };
    lumine.config.set("autosave.enabled", true);

    await main.autosavePaneItem(item);

    assert.deepEqual(
      item.save.mock.calls.map((call) => call.arguments),
      [[]],
    );
    assert.equal(fs.readFileSync(filePath, "utf8"), changed);
    const error = new Error("Unexpected write error");
    error.code = "EACCES";
    item.save.mock.mockImplementation(() => Promise.reject(error));
    await assert.rejects(
      main.autosavePaneItem(item),
      (
        (expected) => (error) =>
          isDeepStrictEqual(error, expected)
      )(error),
    );
  });

  it("quietly consumes a cancelled save when the flag changes after preflight", async (t) => {
    editor.setText(changed);
    lumine.config.set("autosave.enabled", true);
    const pane = lumine.workspace.paneForItem(editor);
    const save = pane.saveItem;
    t.mock.method(pane, "saveItem", function (item, ...args) {
      item.setSaveConfirmation(confirmation);
      return save.call(this, item, ...args);
    });
    const error = t.mock.method(pane, "handleSaveError", () => {});
    const next = nextConfirmation();
    const saving = main.autosavePaneItem(editor);
    operations.push(saving);
    const notification = await next;
    click(notification, "No");

    await assert.doesNotReject(saving);

    assert.equal(fs.readFileSync(filePath, "utf8"), original);
    assert.equal(editor.getFileState(), "modified");
    assert.equal(error.mock.callCount(), 0);
  });
});
