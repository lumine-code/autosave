const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("fs");
const path = require("path");

describe("Autosave", () => {
  let workspaceElement, initialActiveItem, otherItem1, otherItem2;

  beforeEach(async (testContext) => {
    // Without this the fixtures resolve against the harness's default project
    // root, so every item opened below is a path that does not exist and
    // autosave declines to save it.
    lumine.project.setPaths([path.join(__dirname, "../../spec/fixtures")]);
    lumine.config.set("core.promptOnSaveConflictedFile", true);
    workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);

    await lumine.packages.activatePackage("autosave");

    await lumine.workspace.open("sample.js");

    initialActiveItem = lumine.workspace.getActiveTextEditor();

    otherItem1 = await lumine.workspace.createItemForURI("sample.coffee");
    otherItem2 = otherItem1.copy();

    testContext.mock.method(initialActiveItem, "save", () => Promise.resolve());
    testContext.mock.method(otherItem1, "save", () => Promise.resolve());
    testContext.mock.method(otherItem2, "save", () => Promise.resolve());
  });

  describe("when the item is not modified", () => {
    it("does not autosave the item", () => {
      lumine.config.set("autosave.enabled", true);
      lumine.workspace.getActivePane().splitRight({ items: [otherItem1] });
      assert.equal(initialActiveItem.save.mock.callCount(), 0);
    });
  });

  describe("when the buffer is modified", () => {
    beforeEach(() => initialActiveItem.setText("i am modified"));

    it("autosaves newly added items", async (testContext) => {
      const newItem = await lumine.workspace.createItemForURI("notyet.js");
      testContext.mock.method(newItem, "getFileState", () => "modified");

      lumine.config.set("autosave.enabled", true);
      testContext.mock.method(lumine.workspace.getActivePane(), "saveItem", () =>
        Promise.resolve(),
      );
      lumine.workspace.getActivePane().addItem(newItem);

      assert.ok(
        lumine.workspace.getActivePane().saveItem.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [
            newItem,
            undefined,
            {
              autoSave: true,
            },
          ]),
        ),
      );
    });

    describe("when a pane loses focus", () => {
      it("saves the item if autosave is enabled and the item has a uri", () => {
        document.body.focus();
        assert.equal(initialActiveItem.save.mock.callCount(), 0);

        workspaceElement.focus();
        lumine.config.set("autosave.enabled", true);
        document.body.focus();
        assert.ok(initialActiveItem.save.mock.callCount() > 0);
      });

      it("suppresses autosave if the file does not exist", () => {
        document.body.focus();
        assert.equal(initialActiveItem.save.mock.callCount(), 0);

        workspaceElement.focus();
        lumine.config.set("autosave.enabled", true);

        const originalPath = lumine.workspace.getActiveTextEditor().getPath();
        const tmpPath = `${originalPath}~`;
        fs.renameSync(originalPath, tmpPath);

        document.body.focus();
        assert.equal(initialActiveItem.save.mock.callCount(), 0);

        fs.renameSync(tmpPath, originalPath);
      });

      it("suppresses autosave if the focused element is contained by the editor, such as occurs when opening the autocomplete menu", () => {
        lumine.config.set("autosave.enabled", true);
        const focusStealer = document.createElement("div");
        focusStealer.setAttribute("tabindex", -1);

        const textEditorElement = lumine.views.getView(lumine.workspace.getActiveTextEditor());
        textEditorElement.appendChild(focusStealer);
        focusStealer.focus();
        assert.equal(initialActiveItem.save.mock.callCount(), 0);
      });
    });

    describe("when a new pane is created", () => {
      it("saves the item if autosave is enabled and the item has a uri", () => {
        const leftPane = lumine.workspace.getActivePane();
        const rightPane = leftPane.splitRight();
        assert.equal(initialActiveItem.save.mock.callCount(), 0);

        rightPane.destroy();
        leftPane.activate();

        lumine.config.set("autosave.enabled", true);
        leftPane.splitRight();
        assert.ok(initialActiveItem.save.mock.callCount() > 0);
      });
    });

    describe("when an item is conflicted", () => {
      beforeEach((testContext) => {
        initialActiveItem.setText("i am modified");
        testContext.mock.method(initialActiveItem, "getFileState", () => "conflicted");
      });

      it("does not try to save the item", async (testContext) => {
        assert.equal(initialActiveItem.getFileState(), "conflicted");
        const newItem = await lumine.workspace.createItemForURI("notyet.js");
        testContext.mock.method(newItem, "getFileState", () => "conflicted");

        lumine.config.set("autosave.enabled", true);
        testContext.mock.method(lumine.workspace.getActivePane(), "saveItem", () =>
          Promise.resolve(),
        );
        lumine.workspace.getActivePane().addItem(newItem);

        assert.equal(lumine.workspace.getActivePane().saveItem.mock.callCount(), 0);
      });

      describe("and a pane loses focus", () => {
        it("skips saving the conflicted item, even if autosave is enabled", () => {
          document.body.focus();
          assert.equal(initialActiveItem.save.mock.callCount(), 0);

          workspaceElement.focus();
          lumine.config.set("autosave.enabled", true);
          document.body.focus();
          assert.equal(initialActiveItem.save.mock.callCount(), 0);
        });
      });

      describe("but core.promptOnSaveConflictedFile is false", () => {
        beforeEach(() => {
          lumine.config.set("core.promptOnSaveConflictedFile", false);
        });

        it("does not try to save the item", async (testContext) => {
          assert.equal(initialActiveItem.getFileState(), "conflicted");
          const newItem = await lumine.workspace.createItemForURI("notyet.js");
          testContext.mock.method(newItem, "getFileState", () => "conflicted");

          lumine.config.set("autosave.enabled", true);
          testContext.mock.method(lumine.workspace.getActivePane(), "saveItem", () =>
            Promise.resolve(),
          );
          lumine.workspace.getActivePane().addItem(newItem);

          assert.equal(lumine.workspace.getActivePane().saveItem.mock.callCount(), 0);
        });

        describe("and a pane loses focus", () => {
          it("skips saving the conflicted item, even if autosave is enabled", () => {
            document.body.focus();
            assert.equal(initialActiveItem.save.mock.callCount(), 0);

            workspaceElement.focus();
            lumine.config.set("autosave.enabled", true);
            document.body.focus();
            assert.equal(initialActiveItem.save.mock.callCount(), 0);
          });
        });
      });
    });

    describe("when an item is removed", () => {
      it("does not recreate the file", async (testContext) => {
        const newItem = await lumine.workspace.createItemForURI("notyet.js");
        testContext.mock.method(newItem, "getFileState", () => "removed");

        lumine.config.set("autosave.enabled", true);
        const save = testContext.mock.method(
          lumine.workspace.getActivePane(),
          "saveItem",
          async () => {},
        );
        lumine.workspace.getActivePane().addItem(newItem);

        assert.ok(!save.mock.calls.some((call) => call.arguments[0] === newItem));
      });
    });

    describe("when an item is destroyed", () => {
      describe("when the item is the active item", () => {
        it("does not save the item if autosave is enabled and the item has a uri", async () => {
          let leftPane = lumine.workspace.getActivePane();
          const rightPane = leftPane.splitRight({ items: [otherItem1] });
          leftPane.activate();
          assert.equal(initialActiveItem, lumine.workspace.getActivePaneItem());
          leftPane.destroyItem(initialActiveItem);
          assert.equal(initialActiveItem.save.mock.callCount(), 0);

          otherItem2.setText("I am also modified");
          lumine.config.set("autosave.enabled", true);
          leftPane = rightPane.splitLeft({ items: [otherItem2] });
          assert.equal(otherItem2, lumine.workspace.getActivePaneItem());
          await leftPane.destroyItem(otherItem2);
          assert.ok(otherItem2.save.mock.callCount() > 0);
        });
      });

      describe("when the item is NOT the active item", () => {
        it("does not save the item if autosave is enabled and the item has a uri", () => {
          let leftPane = lumine.workspace.getActivePane();
          const rightPane = leftPane.splitRight({ items: [otherItem1] });
          assert.notEqual(initialActiveItem, lumine.workspace.getActivePaneItem());
          leftPane.destroyItem(initialActiveItem);
          assert.equal(initialActiveItem.save.mock.callCount(), 0);

          otherItem2.setText("I am also modified");
          lumine.config.set("autosave.enabled", true);
          leftPane = rightPane.splitLeft({ items: [otherItem2] });
          rightPane.focus();
          assert.notEqual(otherItem2, lumine.workspace.getActivePaneItem());
          leftPane.destroyItem(otherItem2);
          assert.ok(otherItem2.save.mock.callCount() > 0);
        });
      });
    });

    describe("when the item does not have a URI", () => {
      it("does not save the item", async (testContext) => {
        await lumine.workspace.open();

        const pathLessItem = lumine.workspace.getActiveTextEditor();
        testContext.mock.method(pathLessItem, "save");
        pathLessItem.setText("text!");
        assert.ok(!pathLessItem.getURI());

        lumine.config.set("autosave.enabled", true);
        lumine.workspace.getActivePane().destroyItem(pathLessItem);
        assert.equal(pathLessItem.save.mock.callCount(), 0);
      });
    });
  });

  describe("when the window is blurred", () => {
    it("saves all items", () => {
      lumine.config.set("autosave.enabled", true);

      const leftPane = lumine.workspace.getActivePane();
      leftPane.splitRight({ items: [otherItem1] });

      initialActiveItem.insertText("a");
      otherItem1.insertText("b");

      window.dispatchEvent(new FocusEvent("blur"));

      assert.ok(initialActiveItem.save.mock.callCount() > 0);
      assert.ok(otherItem1.save.mock.callCount() > 0);
    });
  });

  // The blur listener has to be off before the environment is taken apart: the
  // window blurs once more on the way out, and by then the workspace it reaches
  // for is gone. Every orderly unload deactivates — a reload as much as a close
  // — so deactivation is what removes it.
  describe("when the window unloads", () => {
    it("does not autosave on blur after window unload has been confirmed", (testContext) => {
      lumine.config.set("autosave.enabled", true);
      initialActiveItem.setText("keep the unsaved session contents");
      testContext.mock.method(lumine.window, "isUnloading", () => true);

      window.dispatchEvent(new FocusEvent("blur"));

      assert.equal(initialActiveItem.save.mock.callCount(), 0);
      assert.equal(initialActiveItem.getFileState(), "modified");
    });

    it("does not autosave during deactivation after window unload has been confirmed", async (testContext) => {
      lumine.config.set("autosave.enabled", true);
      initialActiveItem.setText("keep the unsaved session contents");
      testContext.mock.method(lumine.window, "isUnloading", () => true);

      await lumine.packages.deactivatePackage("autosave");

      assert.equal(initialActiveItem.save.mock.callCount(), 0);
      assert.equal(initialActiveItem.getFileState(), "modified");
    });

    it("stops autosaving on blur once it has deactivated", async (testContext) => {
      const autosave = (await lumine.packages.activatePackage("autosave")).mainModule;
      testContext.mock.method(autosave, "autosaveAllPaneItems", () => {});

      window.dispatchEvent(new FocusEvent("blur"));
      assert.equal(autosave.autosaveAllPaneItems.mock.callCount(), 1);

      // Deactivation saves everything one last time, which is the second call.
      await lumine.packages.deactivatePackage("autosave");
      assert.equal(autosave.autosaveAllPaneItems.mock.callCount(), 2);

      window.dispatchEvent(new FocusEvent("blur"));
      assert.equal(autosave.autosaveAllPaneItems.mock.callCount(), 2);
    });
  });

  describe("when the package is deactivated", () => {
    it("still saves modified items when the window is staying open", async (testContext) => {
      lumine.config.set("autosave.enabled", true);
      initialActiveItem.setText("save when the package is disabled");
      testContext.mock.method(lumine.window, "isUnloading", () => false);

      await lumine.packages.deactivatePackage("autosave");

      assert.equal(initialActiveItem.save.mock.callCount(), 1);
    });

    it("saves all items and waits for saves to complete", async () => {
      lumine.config.set("autosave.enabled", true);

      const leftPane = lumine.workspace.getActivePane();
      leftPane.splitRight({ items: [otherItem1] });

      initialActiveItem.insertText("a");
      otherItem1.insertText("b");

      let deactivated = false;
      const initial = Promise.withResolvers();
      const other = Promise.withResolvers();
      initialActiveItem.save.mock.mockImplementation(() => initial.promise);
      otherItem1.save.mock.mockImplementation(() => other.promise);
      const completion = lumine.packages.deactivatePackage("autosave").then(() => {
        deactivated = true;
      });
      try {
        await conditionPromise(
          () => initialActiveItem.save.mock.callCount() > 0 && otherItem1.save.mock.callCount() > 0,
        );
        initial.resolve();
        await flushMicrotasks();
        assert.equal(deactivated, false);
      } finally {
        initial.resolve();
        other.resolve();
        await completion;
      }
      assert.equal(deactivated, true);
    });
  });

  it("saves via the item's Pane so that write errors are handled via notifications", async (testContext) => {
    const saveError = new Error("Save failed");
    saveError.code = "EACCES";
    saveError.path = initialActiveItem.getPath();
    initialActiveItem.save.mock.mockImplementation(() => {
      throw saveError;
    });

    const warning = testContext.mock.method(lumine.notifications, "addWarning", () => {});

    initialActiveItem.insertText("a");
    lumine.config.set("autosave.enabled", true);

    assert.equal(await lumine.workspace.destroyActivePaneItem(), true);
    assert.equal(initialActiveItem.save.mock.callCount(), 1);
    assert.equal(warning.mock.callCount(), 1);
    assert.equal(warning.mock.calls[0].arguments[0], "Unable to save file");
    assert.ok(warning.mock.calls[0].arguments[1].detail.includes(saveError.message));
  });

  it("keeps saving on blur after another listener vetoes closing the editor", async () => {
    initialActiveItem.insertText("a");
    lumine.config.set("autosave.enabled", true);
    const veto = lumine.workspace.onWillDestroyPaneItem(({ prevent }) => prevent());
    try {
      assert.equal(await lumine.workspace.destroyActivePaneItem(), false);
    } finally {
      veto.dispose();
    }
    assert.equal(initialActiveItem.save.mock.callCount(), 1);
    initialActiveItem.insertText("b");
    initialActiveItem.getElement().dispatchEvent(new FocusEvent("blur"));
    assert.equal(initialActiveItem.save.mock.callCount(), 2);
  });

  describe("dontSaveIf service", () => {
    it("doesn't save a paneItem if a predicate function registered via the dontSaveIf service returns true", async () => {
      lumine.workspace.getActivePane().addItem(otherItem1);
      lumine.config.set("autosave.enabled", true);
      const service = lumine.packages.getActivePackage("autosave").mainModule.provideAutosave();
      service.dontSaveIf((paneItem) => paneItem === initialActiveItem);

      initialActiveItem.setText("foo");
      otherItem1.setText("bar");

      window.dispatchEvent(new FocusEvent("blur"));

      assert.equal(initialActiveItem.save.mock.callCount(), 0);
      assert.ok(otherItem1.save.mock.callCount() > 0);
    });
  });
});
