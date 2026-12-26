const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

describe("Autosave write ownership", () => {
  let main, file, editor, buffer, copy;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    lumine.config.set("autosave.enabled", false);
    main = (await lumine.packages.activatePackage("autosave")).mainModule;
    file = path.join(lumine.getConfigDirPath(), "autosave-queue.txt");
    fs.writeFileSync(file, "original");
    editor = await lumine.workspace.open(file);
    buffer = editor.getBuffer();
    await buffer.getFileWatchStartPromise();
    lumine.config.set("autosave.enabled", true);
  });

  afterEach(async () => {
    lumine.config.set("autosave.enabled", false);
    await lumine.packages.deactivatePackage("autosave");
    copy?.destroy();
    copy = null;
    editor?.destroy();
    await lumine.fileWatchClient.settlePendingTeardown();
    fs.rmSync(file, { force: true });
  });

  function blur(item) {
    const target = item?.getElement() ?? window;
    target.dispatchEvent(new FocusEvent("blur"));
  }

  function waitForRequests(save, count) {
    return conditionPromise(() => save.mock.callCount() >= count, "all autosave requests");
  }

  function waitForSaves(save) {
    return Promise.all(save.mock.calls.map(({ result }) => result));
  }

  function pauseAfterFirstWrite(t) {
    const { promise: entered, resolve: start } = Promise.withResolvers();
    const { promise: paused, resolve: release } = Promise.withResolvers();
    const nativeSave = buffer.buffer.save.bind(buffer.buffer);
    let writes = 0;
    const save = t.mock.method(buffer.buffer, "save", async (...args) => {
      const first = ++writes === 1;
      const result = await nativeSave(...args);
      if (first) {
        start();
        await paused;
      }
      return result;
    });
    return { entered, release, save };
  }

  it("shares one real write across blur and close for two editors of the same buffer", async (t) => {
    lumine.config.set("autosave.enabled", false);
    copy = editor.copy();
    const otherPane = lumine.workspace.paneForItem(editor).splitRight({ items: [copy] });
    assert.equal(copy.getBuffer(), buffer);
    lumine.config.set("autosave.enabled", true);

    const { promise: paused, resolve: release } = Promise.withResolvers();
    const willSave = t.mock.fn(() => paused);
    const didSave = t.mock.fn();
    buffer.onWillSave(willSave);
    buffer.onDidSave(didSave);
    const autosave = t.mock.method(main, "autosavePaneItem");
    editor.setText("changed");

    let closing;
    try {
      blur(editor);
      await conditionPromise(() => willSave.mock.callCount() > 0, "the initial save hook");
      blur();
      closing = otherPane.destroyItem(copy);
      await waitForRequests(autosave, 4);
      assert.equal(copy.isDestroyed(), false);
    } finally {
      release();
    }

    assert.equal(await closing, true);
    await waitForSaves(autosave);
    assert.equal(willSave.mock.callCount(), 1);
    assert.deepEqual(
      didSave.mock.calls.map((call) => call.arguments),
      [[{ path: file, autoSave: true }]],
    );
    assert.equal(fs.readFileSync(file, "utf8"), "changed");
  });

  it("saves a newer requested revision before completing a close", async (t) => {
    const { entered, release, save } = pauseAfterFirstWrite(t);
    const autosave = t.mock.method(main, "autosavePaneItem");
    const pane = lumine.workspace.paneForItem(editor);
    editor.setText("first");

    let closing;
    try {
      blur(editor);
      await entered;
      assert.equal(fs.readFileSync(file, "utf8"), "first");
      editor.setText("second");
      blur();
      closing = pane.destroyItem(editor);
      await waitForRequests(autosave, 3);
    } finally {
      release();
    }

    assert.equal(await closing, true);
    await waitForSaves(autosave);
    assert.equal(save.mock.callCount(), 2);
    assert.equal(fs.readFileSync(file, "utf8"), "second");
  });

  it("reports one overlapping write failure and retries on a later blur", async (t) => {
    const { promise: entered, resolve: start } = Promise.withResolvers();
    const { promise: paused, resolve: release } = Promise.withResolvers();
    const nativeSave = buffer.buffer.save.bind(buffer.buffer);
    let failing = true;
    let writes = 0;
    const save = t.mock.method(buffer.buffer, "save", async (...args) => {
      if (++writes === 1) {
        start();
        await paused;
      }
      if (failing) throw Object.assign(new Error("Fixture write failure"), { code: "EIO" });
      return nativeSave(...args);
    });
    const autosave = t.mock.method(main, "autosavePaneItem");
    const warned = t.mock.method(lumine.notifications, "addWarning", () => {});
    editor.setText("changed");

    try {
      blur(editor);
      await entered;
      blur();
    } finally {
      release();
    }

    await waitForSaves(autosave);
    assert.equal(warned.mock.callCount(), 1);
    assert.equal(save.mock.callCount(), 1);
    assert.equal(fs.readFileSync(file, "utf8"), "original");
    assert.equal(editor.getFileState(), "modified");

    failing = false;
    blur(editor);
    await autosave.mock.calls.at(-1).result;
    assert.equal(save.mock.callCount(), 2);
    assert.equal(fs.readFileSync(file, "utf8"), "changed");
  });

  it("reports an unexpected write failure while a newer queued save still completes the close", async (t) => {
    const { promise: entered, resolve: start } = Promise.withResolvers();
    const { promise: paused, resolve: release } = Promise.withResolvers();
    const nativeSave = buffer.buffer.save.bind(buffer.buffer);
    const failure = new Error("Unexpected autosave write failure");
    let writes = 0;
    const save = t.mock.method(buffer.buffer, "save", async (...args) => {
      if (++writes === 1) {
        start();
        await paused;
        throw failure;
      }
      return nativeSave(...args);
    });
    const autosave = t.mock.method(main, "autosavePaneItem");
    const pane = lumine.workspace.paneForItem(editor);
    const requests = [];
    const request = (result) =>
      requests.push(
        result.then(
          (value) => ({ value }),
          (error) => ({ error }),
        ),
      );
    editor.setText("first");

    try {
      request(main.autosavePaneItem(editor));
      await entered;
      editor.setText("second");
      request(main.autosavePaneItem(editor));
      request(pane.destroyItem(editor));
      await waitForRequests(autosave, 3);
    } finally {
      release();
    }

    const [first, latest, close] = await Promise.all(requests);
    assert.equal(first.error, failure);
    assert.deepEqual(latest, { value: undefined });
    assert.deepEqual(close, { value: true });
    assert.equal(save.mock.callCount(), 2);
    assert.equal(fs.readFileSync(file, "utf8"), "second");
    assert.equal(editor.isDestroyed(), true);
  });

  it("rechecks autosave permission before writing a queued revision", async (t) => {
    const { entered, release, save } = pauseAfterFirstWrite(t);
    const autosave = t.mock.method(main, "autosavePaneItem");
    editor.setText("first");

    try {
      blur(editor);
      await entered;
      editor.setText("second");
      blur();
      lumine.config.set("autosave.enabled", false);
    } finally {
      release();
    }

    await waitForSaves(autosave);
    assert.equal(save.mock.callCount(), 1);
    assert.equal(fs.readFileSync(file, "utf8"), "first");
    assert.equal(editor.getFileState(), "modified");
  });

  for (const allowed of [true, false]) {
    it(`rechecks the surviving split when its queued writer closes (allowed ${allowed})`, async (t) => {
      copy = editor.copy();
      lumine.workspace.paneForItem(editor).splitRight({ items: [copy] });
      const { entered, release, save } = pauseAfterFirstWrite(t);
      editor.setText("first");
      const first = main.autosavePaneItem(editor);
      let queued;
      try {
        await entered;
        editor.setText("second");
        queued = main.autosavePaneItem(copy);
        const canSaveAutomaticallyResult = allowed;
        t.mock.method(editor, "canSaveAutomatically", () => canSaveAutomaticallyResult);
        copy.destroy();
      } finally {
        release();
      }
      await Promise.all([first, queued]);
      assert.equal(save.mock.callCount(), allowed ? 2 : 1);
      assert.equal(fs.readFileSync(file, "utf8"), allowed ? "second" : "first");
    });
  }

  it("shares an active buffer write after the split that started it closes", async (t) => {
    copy = editor.copy();
    lumine.workspace.paneForItem(editor).splitRight({ items: [copy] });
    const { entered, release, save } = pauseAfterFirstWrite(t);
    editor.setText("current");
    const first = main.autosavePaneItem(copy);
    let second;
    try {
      await entered;
      copy.destroy();
      second = main.autosavePaneItem(editor);
    } finally {
      release();
    }
    await Promise.all([first, second]);
    assert.equal(save.mock.callCount(), 1);
    assert.equal(editor.getFileState(), "unmodified");
    assert.equal(fs.readFileSync(file, "utf8"), "current");
  });

  for (const returnToOriginal of [false, true]) {
    it(`rejects a target changed by an autosave predicate (returned ${returnToOriginal})`, async (t) => {
      const renamed = file + ".missing";
      const save = t.mock.method(main, "savePaneItem", async () => {});
      let watched = editor;
      main.provideAutosave().dontSaveIf((item) => {
        if (item === watched) {
          watched = null;
          item.getBuffer().setPath(renamed);
          if (returnToOriginal) item.getBuffer().setPath(file);
        }
        return false;
      });
      editor.setText("changed");
      await main.autosavePaneItem(editor);
      assert.equal(watched, null);
      assert.equal(save.mock.callCount(), 0);
      assert.equal(fs.existsSync(renamed), false);
    });
  }

  it("retires queued writes when the path changes away and back", async (t) => {
    const paused = Promise.withResolvers();
    const savePaneItemResult = paused.promise;
    const save = t.mock.method(main, "savePaneItem", () => savePaneItemResult);
    editor.setText("first");
    const first = main.autosavePaneItem(editor);
    editor.setText("second");
    const queued = main.autosavePaneItem(editor);
    buffer.setPath(file + ".renamed");
    buffer.setPath(file);
    paused.resolve();
    await Promise.all([first, queued]);
    assert.equal(save.mock.callCount(), 1);
    await main.autosavePaneItem(editor);
    assert.equal(save.mock.callCount(), 2);
  });

  it("accepts a save requested by an early listener for the newly assigned path", async (t) => {
    const renamed = file + ".renamed";
    fs.writeFileSync(renamed, "destination");
    const paused = Promise.withResolvers();
    const writes = [];
    t.mock.method(main, "savePaneItem", (item) => {
      writes.push(item.getPath());
      if (writes.length === 1) return paused.promise;
    });
    let queued;
    const listener = buffer.onDidChangePath(() => {
      queued = main.autosavePaneItem(editor);
    });
    try {
      editor.setText("first");
      const first = main.autosavePaneItem(editor);
      buffer.setPath(renamed);
      assert.deepEqual(writes, [file]);
      paused.resolve();
      await Promise.all([first, queued]);
      assert.deepEqual(writes, [file, renamed]);
    } finally {
      paused.resolve();
      listener.dispose();
      buffer.setPath(file);
      fs.rmSync(renamed, { force: true });
    }
  });

  it("does not recreate a file removed after a follow-up blur was queued", async (t) => {
    const { entered, release, save } = pauseAfterFirstWrite(t);
    const autosave = t.mock.method(main, "autosavePaneItem");
    editor.setText("first");

    try {
      blur(editor);
      await entered;
      editor.setText("second");
      blur();
      fs.unlinkSync(file);
    } finally {
      release();
    }

    await waitForSaves(autosave);
    assert.equal(save.mock.callCount(), 1);
    assert.equal(fs.existsSync(file), false);
  });
});
