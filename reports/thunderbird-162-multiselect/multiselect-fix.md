# Restore Selected Messages and Listed Messages in Extract 'Em!

Related to [tmccoid-tech/extract-em#65 — Only one mail can be extracted](https://github.com/tmccoid-tech/extract-em/issues/65).

## What I saw

I’m a TA, and I ran into this bug while downloading assignments my students had emailed as attachments. I could download them one email at a time, but when I selected 11 emails and right-clicked one of them, all four Extract 'Em! commands were greyed out.

![Thunderbird shows 11 Selected in the inbox and all four Extract 'Em! commands disabled in the context menu.](./multiselect-redacted.png)

*Thunderbird 162.0 on Windows, Extract 'Em! 2.0.2.*

With several emails selected, I expected **Selected Messages** to download the attachments from those emails. Only **This Message** and **This Message (Direct)** should be disabled.

## Why it happened

A test simulated a closed tab by making the tab lookup fail when the extraction window closed. The extension tried to read the closed tab and never reached the code that restored the menus. On the next right-click, it updated only the two single-message commands. That explains how one email could still work while all four commands were disabled for multiple emails.

This is one confirmed way to reproduce the problem. I could not verify the exact trigger in my session or in issue #65.

## Code changes

The [full change](https://github.com/Leamon-Lee/extract-em/commit/51c269bb8077811f0312772ca20ebf7534f07bcc) is based on the repository's 2.0.1 source. The installed 2.0.2 version had the same menu logic.

### 1. Restore the menus even if the last tab has closed

**Before** — A failed call to `getDisplayedMessages()` stopped the function before the menu update loop.

[729955a · background.js lines 261–274](https://github.com/Leamon-Lee/extract-em/blob/729955a351fb436354df7fca2c8abb998965c99b/background.js#L261-L274)

```js
const toggleMenuEnablement = async (enable) => {
    if(enable && messageDisplayTab) {
        const displayedMessages = await messageDisplay.getDisplayedMessages(messageDisplayTab.id);

        configureDisplayAction(messageDisplayTab, displayedMessages);
    }
    else {
        messageDisplayAction.disable();
    }

    for(let menuId in menuItems) {
        menus.update(menuId, { enabled: enable });
    }
};
```

**After** — The extension updates the menus first. It handles errors from the toolbar update separately.

[51c269b · background.js lines 288–308](https://github.com/Leamon-Lee/extract-em/blob/51c269bb8077811f0312772ca20ebf7534f07bcc/background.js#L288-L308)

```js
const toggleMenuEnablement = async (enable) => {
    menusLocked = !enable;
    await updateMenus(Object.fromEntries(Object.keys(menuItems).map(id => [id, enable])));

    // A closed display tab must never block restoration of the context menus.
    try {
        if(!menusLocked && messageDisplayTab) {
            const tab = messageDisplayTab;
            const displayedMessages = await messageDisplay.getDisplayedMessages(tab.id);
            if(tab == messageDisplayTab && !menusLocked) {
                await configureDisplayAction(tab, displayedMessages);
            }
        }
        else {
            await messageDisplayAction.disable();
        }
    }
    catch(error) {
        console.error("Extract 'Em! display action update failed", error);
    }
};
```

### 2. Update all four commands when the menu opens

**Before** — The two batch commands kept their previous state.

[729955a · background.js lines 101–112](https://github.com/Leamon-Lee/extract-em/blob/729955a351fb436354df7fca2c8abb998965c99b/background.js#L101-L112)

```js
const onMenuShown = async (info, tab) => {
    if(!popupId && info.contexts.includes("message_list")) {
        if(info.selectedMessages && info.selectedMessages.messages) {
            const enabled = info.selectedMessages.messages.length == 1;

            await menus.update("extractem_message", { enabled: enabled });
            await menus.update("extractem_messageDirect", { enabled: enabled });

            menus.refresh();
        }
    }
};
```

**After** — The extension checks the current selection and tab. It keeps the menu locked while an extraction is running. If the first page contains one message but has a continuation ID, the single-message commands stay disabled.

[51c269b · background.js lines 114–137](https://github.com/Leamon-Lee/extract-em/blob/51c269bb8077811f0312772ca20ebf7534f07bcc/background.js#L114-L137)

```js
const onMenuShown = async (info, tab) => {
    if(menusLocked || popupId || !info.contexts.includes("message_list")) {
        return;
    }

    const list = info.selectedMessages;
    const count = Array.isArray(list?.messages) ? list.messages.length : 0;
    const single = count == 1 && !list.id;
    const hasTab = tab?.id != null;

    await updateMenus({
        extractem_message: single,
        extractem_messageDirect: single,
        extractem_selected: hasTab && count > 0,
        extractem_listed: hasTab
    });

    try {
        await menus.refresh();
    }
    catch(error) {
        console.error("Extract 'Em! menu refresh failed", error);
    }
};
```

Each menu update handles its own errors, so one failed update does not block the others. If extraction fails to start, the extension releases the lock.

## Test results

The same 22 Node.js tests ran against both versions using mocked Thunderbird APIs.

| Version | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Before | 10 | 8 | 4 |
| After | 18 | 0 | 4 |

The tests covered selections of 1, 2 and 11 messages, paginated results, mixed attachments, and recovery after a tab or popup error. They checked attachment discovery without saving files. Cards, Table, Threaded and Unthreaded views still need testing in Thunderbird 162.0.
