const typeText = (editor, text) =>
  editor.dispatchTextInput({ kind: "insert", text }, () => editor.insertText(text));

const fs = require("fs");
const path = require("path");

// Polls with real timers; the spec runner freezes the clock by default.
function conditionPromise(condition, description = "condition", timeout = 30000) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const interval = setInterval(() => {
      if (condition()) {
        clearInterval(interval);
        resolve();
      } else if (Date.now() - startedAt > timeout) {
        clearInterval(interval);
        reject(new Error(`Timed out waiting on ${description}`));
      }
    }, 10);
  });
}

describe("autosave compatibility with autocomplete", () => {
  let autosave;
  let editor;
  let editorView;
  let autocompleteManager;
  let createSuggestionsPromise;

  beforeEach(async () => {
    // Anchor the project somewhere small: the harness's default root sits on
    // the OS tmpdir, and repository discovery over it drowns the session in
    // notification noise.
    lumine.workspace.project.setPaths([path.join(__dirname, "fixtures")]);
    jasmine.useRealClock();

    const sample = `var quicksort = function () {
var sort = function(items) {
  if (items.length <= 1) return items;
  var pivot = items.shift(), current, left = [], right = [];
  while(items.length > 0) {
    current = items.shift();
    current < pivot ? left.push(current) : right.push(current);
  }
  return sort(left).concat(pivot).concat(sort(right));
};

return sort(Array.apply(this, arguments));
};
`;
    const filePath = path.join(lumine.getConfigDirPath(), "autocomplete-sample.js");
    fs.writeFileSync(filePath, sample);

    lumine.config.set("autosave.enabled", true);
    lumine.config.set("autocomplete.enableAutoActivation", true);
    // The suite types one character at a time, and the default minimum word
    // length would reject those prefixes outright.
    lumine.config.set("autocomplete.minimumWordLength", 1);
    lumine.config.set("editor.fontSize", "16");

    jasmine.attachToDOM(lumine.views.getView(lumine.workspace));

    autosave = (await lumine.packages.activatePackage("autosave")).mainModule;

    editor = await lumine.workspace.open(filePath);
    editorView = lumine.views.getView(editor);

    await lumine.packages.activatePackage("language-javascript");

    const mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;
    await conditionPromise(
      () => mainModule.autocompleteManager && mainModule.autocompleteManager.ready,
      "the autocomplete manager to be ready",
    );

    autocompleteManager = mainModule.autocompleteManager;
    const { displaySuggestions } = autocompleteManager;
    const suggestionsPromises = new Set();

    createSuggestionsPromise = function () {
      return new Promise((resolve) => {
        suggestionsPromises.add(resolve);
      });
    };

    spyOn(autocompleteManager, "displaySuggestions").and.callFake((suggestions, options) => {
      displaySuggestions(suggestions, options);
      for (const resolve of suggestionsPromises) {
        resolve();
      }
      suggestionsPromises.clear();
    });
  });

  it("dismisses suggestions on manual save and keeps them open on autosave of the same file", async () => {
    // Assert on the suggestion list's model state: the overlay element
    // attaches through the editor component's update loop, which a hidden
    // window defers, while `isActive()` answers synchronously.
    expect(autocompleteManager.suggestionList.isActive()).toBe(false);

    const firstEventPromise = createSuggestionsPromise();
    editor.moveToBottom();
    editor.moveToBeginningOfLine();
    typeText(editor, "f");
    await firstEventPromise;
    await conditionPromise(
      () => autocompleteManager.suggestionList.isActive(),
      "the suggestion list to open after typing",
    );

    const filePath = editor.getPath();
    const saveEvents = jasmine.createSpy("saveEvents");
    editor.onDidSave(saveEvents);
    await lumine.workspace.paneForItem(editor).saveActiveItem();
    expect(fs.readFileSync(filePath, "utf8")).toBe(editor.getText());
    expect(saveEvents).toHaveBeenCalledOnceWith({ path: filePath });
    expect(autocompleteManager.suggestionList.isActive()).toBe(false);

    const secondEventPromise = createSuggestionsPromise();
    typeText(editor, "u");
    await secondEventPromise;
    await conditionPromise(
      () => autocompleteManager.suggestionList.isActive(),
      "the suggestion list to reopen after the second keystroke",
    );

    const automaticSave = spyOn(autosave, "autosaveAllPaneItems").and.callThrough();
    // Run the window-level autosave trigger while the editor retains focus.
    window.dispatchEvent(new FocusEvent("blur"));
    expect(automaticSave).toHaveBeenCalledTimes(1);
    await automaticSave.calls.mostRecent().returnValue;
    expect(fs.readFileSync(filePath, "utf8")).toBe(editor.getText());
    expect(saveEvents).toHaveBeenCalledTimes(2);
    expect(saveEvents.calls.mostRecent().args).toEqual([{ path: filePath, autoSave: true }]);
    expect(autocompleteManager.suggestionList.isActive()).toBe(true);

    // The command is registered on `lumine-text-editor.autocomplete-active`,
    // so the editor element is the natural dispatch target — the overlay
    // element only attaches once the component updates, which a hidden
    // window defers indefinitely.
    const confirm = spyOn(autocompleteManager, "confirm").and.callThrough();
    lumine.commands.dispatch(editorView, "autocomplete:confirm");
    expect(confirm).toHaveBeenCalledTimes(1);
    // Resolving suggestion details or preparing a snippet can defer insertion;
    // command dispatch itself does not await the completion operation.
    await confirm.calls.mostRecent()?.returnValue;
    expect(editor.getBuffer().getLastLine()).toEqual("function");
  }, 60000);
});
