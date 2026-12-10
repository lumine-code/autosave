const fs = require("fs");
const path = require("path");

describe("Autosave", () => {
  let workspaceElement, initialActiveItem, otherItem1, otherItem2;

  beforeEach(async () => {
    // Without this the fixtures resolve against the harness's default project
    // root, so every item opened below is a path that does not exist and
    // autosave declines to save it.
    lumine.project.setPaths([path.join(__dirname, "fixtures")]);
    lumine.config.set("core.promptOnSaveConflictedFile", true);
    workspaceElement = lumine.views.getView(lumine.workspace);
    jasmine.attachToDOM(workspaceElement);

    await lumine.packages.activatePackage("autosave");

    await lumine.workspace.open("sample.js");

    initialActiveItem = lumine.workspace.getActiveTextEditor();

    if (lumine.workspace.createItemForURI != null) {
      otherItem1 = await lumine.workspace.createItemForURI("sample.coffee");
    } else {
      otherItem1 = await lumine.workspace.open("sample.coffee", { activateItem: false });
    }

    otherItem2 = otherItem1.copy();

    spyOn(initialActiveItem, "save").and.callFake(() => Promise.resolve());
    spyOn(otherItem1, "save").and.callFake(() => Promise.resolve());
    spyOn(otherItem2, "save").and.callFake(() => Promise.resolve());
  });

  describe("when the item is not modified", () => {
    it("does not autosave the item", () => {
      lumine.config.set("autosave.enabled", true);
      lumine.workspace.getActivePane().splitRight({ items: [otherItem1] });
      expect(initialActiveItem.save).not.toHaveBeenCalled();
    });
  });

  describe("when the buffer is modified", () => {
    beforeEach(() => initialActiveItem.setText("i am modified"));

    it("autosaves newly added items", async () => {
      const newItem = await lumine.workspace.createItemForURI("notyet.js");
      spyOn(newItem, "getFileState").and.returnValue("modified");

      lumine.config.set("autosave.enabled", true);
      spyOn(lumine.workspace.getActivePane(), "saveItem").and.callFake(() => Promise.resolve());
      lumine.workspace.getActivePane().addItem(newItem);

      expect(lumine.workspace.getActivePane().saveItem).toHaveBeenCalledWith(newItem, undefined, {
        autoSave: true,
      });
    });

    describe("when a pane loses focus", () => {
      it("saves the item if autosave is enabled and the item has a uri", () => {
        document.body.focus();
        expect(initialActiveItem.save).not.toHaveBeenCalled();

        workspaceElement.focus();
        lumine.config.set("autosave.enabled", true);
        document.body.focus();
        expect(initialActiveItem.save).toHaveBeenCalled();
      });

      it("suppresses autosave if the file does not exist", () => {
        document.body.focus();
        expect(initialActiveItem.save).not.toHaveBeenCalled();

        workspaceElement.focus();
        lumine.config.set("autosave.enabled", true);

        const originalPath = lumine.workspace.getActiveTextEditor().getPath();
        const tmpPath = `${originalPath}~`;
        fs.renameSync(originalPath, tmpPath);

        document.body.focus();
        expect(initialActiveItem.save).not.toHaveBeenCalled();

        fs.renameSync(tmpPath, originalPath);
      });

      it("suppresses autosave if the focused element is contained by the editor, such as occurs when opening the autocomplete menu", () => {
        lumine.config.set("autosave.enabled", true);
        const focusStealer = document.createElement("div");
        focusStealer.setAttribute("tabindex", -1);

        const textEditorElement = lumine.views.getView(lumine.workspace.getActiveTextEditor());
        textEditorElement.appendChild(focusStealer);
        focusStealer.focus();
        expect(initialActiveItem.save).not.toHaveBeenCalled();
      });
    });

    describe("when a new pane is created", () => {
      it("saves the item if autosave is enabled and the item has a uri", () => {
        const leftPane = lumine.workspace.getActivePane();
        const rightPane = leftPane.splitRight();
        expect(initialActiveItem.save).not.toHaveBeenCalled();

        rightPane.destroy();
        leftPane.activate();

        lumine.config.set("autosave.enabled", true);
        leftPane.splitRight();
        expect(initialActiveItem.save).toHaveBeenCalled();
      });
    });

    describe("when an item is conflicted", () => {
      beforeEach(() => {
        initialActiveItem.setText("i am modified");
        spyOn(initialActiveItem, "getFileState").and.returnValue("conflicted");
      });

      it("does not try to save the item", async () => {
        expect(initialActiveItem.getFileState()).toBe("conflicted");
        const newItem = await lumine.workspace.createItemForURI("notyet.js");
        spyOn(newItem, "getFileState").and.returnValue("conflicted");

        lumine.config.set("autosave.enabled", true);
        spyOn(lumine.workspace.getActivePane(), "saveItem").and.callFake(() => Promise.resolve());
        lumine.workspace.getActivePane().addItem(newItem);

        expect(lumine.workspace.getActivePane().saveItem).not.toHaveBeenCalled();
      });

      describe("and a pane loses focus", () => {
        it("skips saving the conflicted item, even if autosave is enabled", () => {
          document.body.focus();
          expect(initialActiveItem.save).not.toHaveBeenCalled();

          workspaceElement.focus();
          lumine.config.set("autosave.enabled", true);
          document.body.focus();
          expect(initialActiveItem.save).not.toHaveBeenCalled();
        });
      });

      describe("but core.promptOnSaveConflictedFile is false", () => {
        beforeEach(() => {
          lumine.config.set("core.promptOnSaveConflictedFile", false);
        });

        it("does not try to save the item", async () => {
          expect(initialActiveItem.getFileState()).toBe("conflicted");
          const newItem = await lumine.workspace.createItemForURI("notyet.js");
          spyOn(newItem, "getFileState").and.returnValue("conflicted");

          lumine.config.set("autosave.enabled", true);
          spyOn(lumine.workspace.getActivePane(), "saveItem").and.callFake(() => Promise.resolve());
          lumine.workspace.getActivePane().addItem(newItem);

          expect(lumine.workspace.getActivePane().saveItem).not.toHaveBeenCalled();
        });

        describe("and a pane loses focus", () => {
          it("skips saving the conflicted item, even if autosave is enabled", () => {
            document.body.focus();
            expect(initialActiveItem.save).not.toHaveBeenCalled();

            workspaceElement.focus();
            lumine.config.set("autosave.enabled", true);
            document.body.focus();
            expect(initialActiveItem.save).not.toHaveBeenCalled();
          });
        });
      });
    });

    describe("when an item is removed", () => {
      it("does not recreate the file", async () => {
        const newItem = await lumine.workspace.createItemForURI("notyet.js");
        spyOn(newItem, "getFileState").and.returnValue("removed");

        lumine.config.set("autosave.enabled", true);
        const save = spyOn(lumine.workspace.getActivePane(), "saveItem").and.resolveTo();
        lumine.workspace.getActivePane().addItem(newItem);

        expect(save.calls.allArgs().map(([item]) => item)).not.toContain(newItem);
      });
    });

    describe("when an item is destroyed", () => {
      describe("when the item is the active item", () => {
        it("does not save the item if autosave is enabled and the item has a uri", async () => {
          let leftPane = lumine.workspace.getActivePane();
          const rightPane = leftPane.splitRight({ items: [otherItem1] });
          leftPane.activate();
          expect(initialActiveItem).toBe(lumine.workspace.getActivePaneItem());
          leftPane.destroyItem(initialActiveItem);
          expect(initialActiveItem.save).not.toHaveBeenCalled();

          otherItem2.setText("I am also modified");
          lumine.config.set("autosave.enabled", true);
          leftPane = rightPane.splitLeft({ items: [otherItem2] });
          expect(otherItem2).toBe(lumine.workspace.getActivePaneItem());
          await leftPane.destroyItem(otherItem2);
          expect(otherItem2.save).toHaveBeenCalled();
        });
      });

      describe("when the item is NOT the active item", () => {
        it("does not save the item if autosave is enabled and the item has a uri", () => {
          let leftPane = lumine.workspace.getActivePane();
          const rightPane = leftPane.splitRight({ items: [otherItem1] });
          expect(initialActiveItem).not.toBe(lumine.workspace.getActivePaneItem());
          leftPane.destroyItem(initialActiveItem);
          expect(initialActiveItem.save).not.toHaveBeenCalled();

          otherItem2.setText("I am also modified");
          lumine.config.set("autosave.enabled", true);
          leftPane = rightPane.splitLeft({ items: [otherItem2] });
          rightPane.focus();
          expect(otherItem2).not.toBe(lumine.workspace.getActivePaneItem());
          leftPane.destroyItem(otherItem2);
          expect(otherItem2.save).toHaveBeenCalled();
        });
      });
    });

    describe("when the item does not have a URI", () => {
      it("does not save the item", async () => {
        await lumine.workspace.open();

        const pathLessItem = lumine.workspace.getActiveTextEditor();
        spyOn(pathLessItem, "save").and.callThrough();
        pathLessItem.setText("text!");
        expect(pathLessItem.getURI()).toBeFalsy();

        lumine.config.set("autosave.enabled", true);
        lumine.workspace.getActivePane().destroyItem(pathLessItem);
        expect(pathLessItem.save).not.toHaveBeenCalled();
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

      expect(initialActiveItem.save).toHaveBeenCalled();
      expect(otherItem1.save).toHaveBeenCalled();
    });
  });

  // The blur listener has to be off before the environment is taken apart: the
  // window blurs once more on the way out, and by then the workspace it reaches
  // for is gone. Every orderly unload deactivates — a reload as much as a close
  // — so deactivation is what removes it.
  describe("when the window unloads", () => {
    it("does not autosave on blur after window unload has been confirmed", () => {
      lumine.config.set("autosave.enabled", true);
      initialActiveItem.setText("keep the unsaved session contents");
      spyOn(lumine.window, "isUnloading").and.returnValue(true);

      window.dispatchEvent(new FocusEvent("blur"));

      expect(initialActiveItem.save).not.toHaveBeenCalled();
      expect(initialActiveItem.getFileState()).toBe("modified");
    });

    it("does not autosave during deactivation after window unload has been confirmed", async () => {
      lumine.config.set("autosave.enabled", true);
      initialActiveItem.setText("keep the unsaved session contents");
      spyOn(lumine.window, "isUnloading").and.returnValue(true);

      await lumine.packages.deactivatePackage("autosave");

      expect(initialActiveItem.save).not.toHaveBeenCalled();
      expect(initialActiveItem.getFileState()).toBe("modified");
    });

    it("stops autosaving on blur once it has deactivated", async () => {
      const autosave = (await lumine.packages.activatePackage("autosave")).mainModule;
      spyOn(autosave, "autosaveAllPaneItems");

      window.dispatchEvent(new FocusEvent("blur"));
      expect(autosave.autosaveAllPaneItems.calls.count()).toBe(1);

      // Deactivation saves everything one last time, which is the second call.
      await lumine.packages.deactivatePackage("autosave");
      expect(autosave.autosaveAllPaneItems.calls.count()).toBe(2);

      window.dispatchEvent(new FocusEvent("blur"));
      expect(autosave.autosaveAllPaneItems.calls.count()).toBe(2);
    });
  });

  describe("when the package is deactivated", () => {
    it("still saves modified items when the window is staying open", async () => {
      lumine.config.set("autosave.enabled", true);
      initialActiveItem.setText("save when the package is disabled");
      spyOn(lumine.window, "isUnloading").and.returnValue(false);

      await lumine.packages.deactivatePackage("autosave");

      expect(initialActiveItem.save).toHaveBeenCalledTimes(1);
    });

    it("saves all items and waits for saves to complete", async () => {
      lumine.config.set("autosave.enabled", true);

      const leftPane = lumine.workspace.getActivePane();
      leftPane.splitRight({ items: [otherItem1] });

      initialActiveItem.insertText("a");
      otherItem1.insertText("b");

      let deactivated = false;
      let asyncDeactivateSupported = true;
      let resolveInitial = () => {};
      let resolveOther = () => {};
      initialActiveItem.save.and.callFake(() => {
        return new Promise((resolve) => {
          resolveInitial = resolve;
        });
      });
      otherItem1.save.and.callFake(() => {
        return new Promise((resolve) => {
          resolveOther = resolve;
        });
      });

      let deactivatePromise = lumine.packages.deactivatePackage("autosave");
      if (
        !deactivatePromise ||
        !deactivatePromise.then ||
        typeof deactivatePromise.then !== "function"
      ) {
        // The editor does not support asynchronous package deactivation.
        // This keeps us from failing on 1.20
        asyncDeactivateSupported = false;
        deactivatePromise = Promise.resolve();
      }
      deactivatePromise.then((result) => {
        if (result === undefined) {
          // This keeps us from failing on 1.21-beta1
          asyncDeactivateSupported = false;
        }
        deactivated = true;
      });

      await Promise.resolve();

      if (asyncDeactivateSupported) {
        expect(deactivated).toBe(false);
      }

      resolveInitial();
      resolveOther();

      await conditionPromise(() => !asyncDeactivateSupported || deactivated);
    });
  });

  it("saves via the item's Pane so that write errors are handled via notifications", async () => {
    const saveError = new Error("Save failed");
    saveError.code = "EACCES";
    saveError.path = initialActiveItem.getPath();
    initialActiveItem.save.and.throwError(saveError);

    const errorCallback = jasmine
      .createSpy("errorCallback")
      .and.callFake(({ preventDefault }) => preventDefault());
    lumine.runtime.onWillThrowError(errorCallback);
    spyOn(lumine.notifications, "addWarning");

    initialActiveItem.insertText("a");
    lumine.config.set("autosave.enabled", true);

    await lumine.workspace.destroyActivePaneItem();
    expect(initialActiveItem.save).toHaveBeenCalled();
    expect(
      lumine.notifications.addWarning.calls.count() > 0 || errorCallback.calls.count() > 0,
    ).toBe(true);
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

      expect(initialActiveItem.save).not.toHaveBeenCalled();
      expect(otherItem1.save).toHaveBeenCalled();
    });
  });
});
