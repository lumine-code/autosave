const fs = require("node:fs");
const path = require("node:path");

describe("Autosave write ownership", () => {
  let main, file, editor, buffer, copy;

  beforeEach(async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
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
    return conditionPromise(() => save.calls.count() >= count, "all autosave requests");
  }

  function waitForSaves(save) {
    return Promise.all(save.calls.all().map(({ returnValue }) => returnValue));
  }

  function pauseAfterFirstWrite() {
    const { promise: entered, resolve: start } = Promise.withResolvers();
    const { promise: paused, resolve: release } = Promise.withResolvers();
    const nativeSave = buffer.buffer.save.bind(buffer.buffer);
    const save = spyOn(buffer.buffer, "save").and.callFake(async (...args) => {
      const first = save.calls.count() === 1;
      const result = await nativeSave(...args);
      if (first) {
        start();
        await paused;
      }
      return result;
    });
    return { entered, release, save };
  }

  it("shares one real write across blur and close for two editors of the same buffer", async () => {
    lumine.config.set("autosave.enabled", false);
    copy = editor.copy();
    const otherPane = lumine.workspace.paneForItem(editor).splitRight({ items: [copy] });
    expect(copy.getBuffer()).toBe(buffer);
    lumine.config.set("autosave.enabled", true);

    const { promise: paused, resolve: release } = Promise.withResolvers();
    const willSave = jasmine.createSpy("will save").and.returnValue(paused);
    const didSave = jasmine.createSpy("did save");
    buffer.onWillSave(willSave);
    buffer.onDidSave(didSave);
    const autosave = spyOn(main, "autosavePaneItem").and.callThrough();
    editor.setText("changed");

    let closing;
    try {
      blur(editor);
      await conditionPromise(() => willSave.calls.any(), "the initial save hook");
      blur();
      closing = otherPane.destroyItem(copy);
      await waitForRequests(autosave, 4);
      expect(copy.isDestroyed()).toBe(false);
    } finally {
      release();
    }

    expect(await closing).toBe(true);
    await waitForSaves(autosave);
    expect(willSave).toHaveBeenCalledTimes(1);
    expect(didSave).toHaveBeenCalledOnceWith({ path: file, autoSave: true });
    expect(fs.readFileSync(file, "utf8")).toBe("changed");
  });

  it("saves a newer requested revision before completing a close", async () => {
    const { entered, release, save } = pauseAfterFirstWrite();
    const autosave = spyOn(main, "autosavePaneItem").and.callThrough();
    const pane = lumine.workspace.paneForItem(editor);
    editor.setText("first");

    let closing;
    try {
      blur(editor);
      await entered;
      expect(fs.readFileSync(file, "utf8")).toBe("first");
      editor.setText("second");
      blur();
      closing = pane.destroyItem(editor);
      await waitForRequests(autosave, 3);
    } finally {
      release();
    }

    expect(await closing).toBe(true);
    await waitForSaves(autosave);
    expect(save).toHaveBeenCalledTimes(2);
    expect(fs.readFileSync(file, "utf8")).toBe("second");
  });

  it("reports one overlapping write failure and retries on a later blur", async () => {
    const { promise: entered, resolve: start } = Promise.withResolvers();
    const { promise: paused, resolve: release } = Promise.withResolvers();
    const nativeSave = buffer.buffer.save.bind(buffer.buffer);
    let failing = true;
    const save = spyOn(buffer.buffer, "save").and.callFake(async (...args) => {
      if (save.calls.count() === 1) {
        start();
        await paused;
      }
      if (failing) throw Object.assign(new Error("Fixture write failure"), { code: "EIO" });
      return nativeSave(...args);
    });
    const autosave = spyOn(main, "autosavePaneItem").and.callThrough();
    const warned = spyOn(lumine.notifications, "addWarning");
    editor.setText("changed");

    try {
      blur(editor);
      await entered;
      blur();
    } finally {
      release();
    }

    await waitForSaves(autosave);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(file, "utf8")).toBe("original");
    expect(editor.getFileState()).toBe("modified");

    failing = false;
    blur(editor);
    await autosave.calls.mostRecent().returnValue;
    expect(save).toHaveBeenCalledTimes(2);
    expect(fs.readFileSync(file, "utf8")).toBe("changed");
  });

  it("reports an unexpected write failure while a newer queued save still completes the close", async () => {
    const { promise: entered, resolve: start } = Promise.withResolvers();
    const { promise: paused, resolve: release } = Promise.withResolvers();
    const nativeSave = buffer.buffer.save.bind(buffer.buffer);
    const failure = new Error("Unexpected autosave write failure");
    const save = spyOn(buffer.buffer, "save").and.callFake(async (...args) => {
      if (save.calls.count() === 1) {
        start();
        await paused;
        throw failure;
      }
      return nativeSave(...args);
    });
    const autosave = spyOn(main, "autosavePaneItem").and.callThrough();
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
    expect(first.error).toBe(failure);
    expect(latest).toEqual({ value: undefined });
    expect(close).toEqual({ value: true });
    expect(save).toHaveBeenCalledTimes(2);
    expect(fs.readFileSync(file, "utf8")).toBe("second");
    expect(editor.isDestroyed()).toBe(true);
  });

  it("rechecks autosave permission before writing a queued revision", async () => {
    const { entered, release, save } = pauseAfterFirstWrite();
    const autosave = spyOn(main, "autosavePaneItem").and.callThrough();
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
    expect(save).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(file, "utf8")).toBe("first");
    expect(editor.getFileState()).toBe("modified");
  });

  for (const allowed of [true, false]) {
    it(`rechecks the surviving split when its queued writer closes (allowed ${allowed})`, async () => {
      copy = editor.copy();
      lumine.workspace.paneForItem(editor).splitRight({ items: [copy] });
      const { entered, release, save } = pauseAfterFirstWrite();
      editor.setText("first");
      const first = main.autosavePaneItem(editor);
      let queued;
      try {
        await entered;
        editor.setText("second");
        queued = main.autosavePaneItem(copy);
        spyOn(editor, "canSaveAutomatically").and.returnValue(allowed);
        copy.destroy();
      } finally {
        release();
      }
      await Promise.all([first, queued]);
      expect(save).toHaveBeenCalledTimes(allowed ? 2 : 1);
      expect(fs.readFileSync(file, "utf8")).toBe(allowed ? "second" : "first");
    });
  }

  it("shares an active buffer write after the split that started it closes", async () => {
    copy = editor.copy();
    lumine.workspace.paneForItem(editor).splitRight({ items: [copy] });
    const { entered, release, save } = pauseAfterFirstWrite();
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
    expect(save).toHaveBeenCalledTimes(1);
    expect(editor.getFileState()).toBe("unmodified");
    expect(fs.readFileSync(file, "utf8")).toBe("current");
  });

  for (const returnToOriginal of [false, true]) {
    it(`rejects a target changed by an autosave predicate (returned ${returnToOriginal})`, async () => {
      const renamed = file + ".missing";
      const save = spyOn(main, "savePaneItem").and.resolveTo();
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
      expect(watched).toBeNull();
      expect(save).not.toHaveBeenCalled();
      expect(fs.existsSync(renamed)).toBeFalse();
    });
  }

  it("retires queued writes when the path changes away and back", async () => {
    const paused = Promise.withResolvers();
    const save = spyOn(main, "savePaneItem").and.returnValue(paused.promise);
    editor.setText("first");
    const first = main.autosavePaneItem(editor);
    editor.setText("second");
    const queued = main.autosavePaneItem(editor);
    buffer.setPath(file + ".renamed");
    buffer.setPath(file);
    paused.resolve();
    await Promise.all([first, queued]);
    expect(save).toHaveBeenCalledTimes(1);
    await main.autosavePaneItem(editor);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("accepts a save requested by an early listener for the newly assigned path", async () => {
    const renamed = file + ".renamed";
    fs.writeFileSync(renamed, "destination");
    const paused = Promise.withResolvers();
    const writes = [];
    spyOn(main, "savePaneItem").and.callFake((item) => {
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
      expect(writes).toEqual([file]);
      paused.resolve();
      await Promise.all([first, queued]);
      expect(writes).toEqual([file, renamed]);
    } finally {
      paused.resolve();
      listener.dispose();
      buffer.setPath(file);
      fs.rmSync(renamed, { force: true });
    }
  });

  it("does not recreate a file removed after a follow-up blur was queued", async () => {
    const { entered, release, save } = pauseAfterFirstWrite();
    const autosave = spyOn(main, "autosavePaneItem").and.callThrough();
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
    expect(save).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(file)).toBe(false);
  });
});
