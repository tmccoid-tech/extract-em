import { CapabilitiesManager, selectionContexts, menuIconPaths } from "/module/capabilitiesmanager.js";
import { OptionsManager } from "/module/optionsmanager.js";
import { AttachmentManager } from "/module/attachmentmanager.js";
import { FilterManager } from "/module/filtering/filtermanager.js";
import { i18nText } from "/module/i18nText.js";


    // Initialize menu items

    const { extensionName } = i18nText;

    const { accounts, action: browserAction, menus, messageDisplay, messageDisplayAction, messages, runtime, tabs, windows } = messenger;

    const menuItems = {
        extractem_message: selectionContexts.message,
        extractem_messageDirect: selectionContexts.messageDirect,
        extractem_folder: selectionContexts.folder,
        extractem_selected: selectionContexts.selected,
        extractem_listed: selectionContexts.listed
    };

    let params = null;

    let popupId = null;
    let menusLocked = false;
    let releaseNotesPopupId = null;

    let messageDisplayTab = null;

    runtime.onInstalled.addListener(async (details) =>
    {
        await menus.removeAll();
        
        const { create } = menus;

        Promise
            .allSettled([
                create({ id: "extractem_message", title: i18nText.thisMessage, contexts: ["message_list"], icons: menuIconPaths }),
                create({ id: "extractem_messageDirect", title: `${i18nText.thisMessage} (${i18nText.direct})`, contexts: ["message_list"], icons: menuIconPaths }),
                create({ id: "extractem_folder", title: extensionName, contexts: ["folder_pane"], icons: menuIconPaths }),
                create({ id: "extractem_selected", title: i18nText.selectedMessages, contexts: ["message_list"], icons: menuIconPaths }),
                create({ id: "extractem_listed", title: i18nText.listedMessages, contexts: ["message_list"], icons: menuIconPaths })
            ])
            .then((results) => {
                results.forEach((result) => {
                    if(result.status == "rejected") {
                        console.log(result.reason);
                    }
                })

                console.log(`${extensionName} installation/initialization complete.`);
            });
    });

    // Event handler registrations

    menus.onShown.addListener((info, tab) => {
        onMenuShown(info, tab);
    });

    menus.onClicked.addListener((info, tab) => {
        onMenuClicked(info, tab);
    });

    messageDisplay.onMessagesDisplayed.addListener((tab, displayedMessages) => {
        configureDisplayAction(tab, displayedMessages);
    });

    messageDisplayAction.onClicked.addListener((tab, info) => {
        onMessageDisplayActionClicked(tab, info);
    });

    tabs.onActivated.addListener((activeInfo) => {
        onTabActivated(activeInfo);
    });

    browserAction.onClicked.addListener((tab, info) => {
        onBrowserActionClicked(tab, info);
    });

    messages.onNewMailReceived.addListener((folder, newMessages) => {
        onNewMailReceived(folder, newMessages);
    }, true);

    runtime.onMessage.addListener((request, sender, respond) => {
        onInstructionReceived(request, sender, respond);
    });

    windows.onRemoved.addListener((windowId) => {
        onWindowRemoved(windowId);
    });

    /*
    browser.ExtractionFilterAction.onFilterExecuted.addListener((filterContext, messageList) => {
        onFilterExecuted(filterContext, messageList);
    });
    */


    // Event handlers

    const updateMenus = async (states) => {
        // Submit all changes together, before a later onShown can interleave.
        await Promise.all(Object.entries(states).map(async ([id, enabled]) => {
            try {
                await menus.update(id, { enabled });
            }
            catch(error) {
                console.error("Extract 'Em! menu update failed", id, error);
            }
        }));
    };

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

    const onMenuClicked = (info, tab) => {
        if(menuItems[info.menuItemId]) {
            let selectionContext = menuItems[info.menuItemId];

            handleAction(info, tab, selectionContext).catch(error => {
                console.error("Extract 'Em! menu action failed", error);
            });
        }
    };

    const configureDisplayAction = async (tab, displayedMessages) => {
        messageDisplayTab = tab;

        messageDisplayAction.disable();

        let attachmentCount = 0;

        if(displayedMessages && displayedMessages.messages.length == 1) {
            const [ message ] = displayedMessages.messages;

            try {
                const attachments = await messages.listAttachments(message.id);

                for(let attachment of attachments) {
                    if(attachment.contentType != "text/x-moz-deleted") {
                        if(!(attachment.headers && (!!attachment.headers["x-mozilla-altered"] || !!attachment.headers["x-mozilla-external-attachment-url"]))) {
                            attachmentCount++;
                        }
                    }
                }
            }
            catch {
                // Silently bail, nothing to see here folks...
            }
        }

        if(attachmentCount == 0) {
            messageDisplayAction.setBadgeText({ tabId: tab.id, text: "" });
        }
        else {
            messageDisplayAction.setBadgeText({ tabId: tab.id, text: attachmentCount.toString() });
            if(!popupId && !menusLocked) {
                messageDisplayAction.enable();
            }
        }
    };

    const onMessageDisplayActionClicked = async (tab, info) => {
        const [ message ] = (await messageDisplay.getDisplayedMessages(tab.id)).messages;

        info.displayedFolder = message.folder;
        info.displayedFolder.subFolders = [];
        info.selectedMessages = { messages: [message] };

        handleAction(info, tab, selectionContexts.messageDirect);
    };

    const onTabActivated = async ({ tabId }) => {
        const tab = await tabs.get(tabId);

        if(tab.type == "mail") {
            const displayedMessages = await messageDisplay.getDisplayedMessages(tabId);

            configureDisplayAction(tab, displayedMessages);
        }
    };

    const resetBrowserAction = () => {
        browserAction.setTitle({ title: `${i18nText.about} ${i18nText.extensionName}` });
        browserAction.setBadgeBackgroundColor({ color: "#94642a" });
        browserAction.setBadgeText({ text: "?" });
    };

    const onBrowserActionClicked = async (tab, info) => {
        if(releaseNotesPopupId) {
            windows.update(releaseNotesPopupId, { focused: true });
        }
        else {
            releaseNotesPopupId = (await browser.windows.create({
                type: "popup",
                url: "/ui/releasenotes.html",
                allowScriptsToClose: true
            })).id;

            const extensionOptions = await OptionsManager.retrieve();

            const currentExtensionVersion = await CapabilitiesManager.get((CM) => CM.extensionVersion);

            if(currentExtensionVersion !== extensionOptions.lastLoadedVersion) {
                OptionsManager.setOption("lastLoadedVersion", currentExtensionVersion);
            }

            resetBrowserAction();
        }
    };

    // Executed when new mail arrives
    const onNewMailReceived = async (folder, newMessages) => {
        const extensionOptions = await OptionsManager.retrieve();

        const { accountId } = folder;

        if(extensionOptions.extractOnReceiveEnabled) {
            if(extensionOptions.limitAutomationToSpecificFolders) {
                const { automationFolders } = extensionOptions;

                if(!automationFolders.has(accountId)) {
                    return;
                }

                const { folderPaths } = automationFolders.get(accountId);

                if(!folderPaths.has(folder.path)) {
                    return;
                }
            }

            folder.subFolders = [];

            params = {
                accountId: accountId,
                selectionContext: selectionContexts.messageDirect,
                selectedFolders: [folder],
                tabId: null,
                selectedMessages: newMessages.messages,
                preserveFolderStructure: extensionOptions.preserveFolderStructure,
                allowExtractImmediate: true,
                forceIndividualSave: true
            };

            extractSilently(extensionOptions);
        }
    };

    // Handles instructions from the main extension page script
    const onInstructionReceived = (request, sender, respond) => {
        if(request && request.action) {
            switch(request.action) {
                case "getParams":
                    respond(params);
                    break;

                case "close":
                    windows.remove(popupId);
                    break;

                case "resetBrowserAction":
                    resetBrowserAction();
                    break;

                case "keepAlive":
                    // A popup window remains open...
                    break;
            }
        }
    };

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

    const onWindowRemoved = async (windowId) => {
        if (windowId == popupId) {
            params = null;
            popupId = null;

            toggleMenuEnablement(true);
        }

        if(windowId == releaseNotesPopupId) {
            releaseNotesPopupId = null;
        }
    };

    /*
    const onFilterExecuted = (filterContext, messageList) => {
        console.log(filterContext);

        switch(filterContext) {
            case selectionContexts.manualFilter:
            case selectionContexts.messageReceiptFilter:
                break;
            default:
                console.log("Unsupported filter action.");
                return;
        }

        if(!messageList) {
            console.log("Emission test successful!");
            return;
        }

        handleAction({ messageList }, null, filterContext);
    };
    */


    // Background extraction methods

    const handleAction = async (info, tab, selectionContext) => {
        if (!popupId && !menusLocked) {
            let accountId = null;
            const selectedFolders = [];
            let tabId = null;
            let selectedMessages;
            let messageList;

            if(selectionContext == selectionContexts.folder) {

                const [ selectedFolder ] = info.selectedFolders;

                if(selectedFolder.isRoot) {
                    info.selectedAccount = await messenger.accounts.get(selectedFolder.accountId, true);
                }

                // If an account node has been selected...
                if (info.selectedAccount) {
                    accountId = info.selectedAccount.id;
                    selectedFolders.push(...info.selectedAccount.rootFolder.subFolders);
                    selectionContext = selectionContexts.account;
                }
                // If a folder node has been selected...
                else {
                    accountId = selectedFolder.accountId;
                    selectedFolders.push(await messenger.folders.get(selectedFolder.id, true));
                }
            }
            
            else if (selectionContext == selectionContexts.manualFilter || selectionContext == selectionContexts.messageReceiptFilter) {
                const
                    [ firstMessage ] = info.messageList.messages,
                    { folder } = firstMessage,
                    { accountId } = folder
                ;

                folder.subFolders = [];

                selectedFolders.push(folder);

                messageList = info.messageList;
            }

            else {
                const { displayedFolder } = info;

                accountId = displayedFolder.accountId;
                displayedFolder.subFolders = [];

                selectedFolders.push(displayedFolder);

                switch(selectionContext) {
                    case selectionContexts.message:
                    case selectionContexts.messageDirect:
                        selectedMessages = info.selectedMessages.messages;
                        break;

                    case selectionContexts.selected:
                        tabId = tab.id;
                        break;

                    case selectionContexts.listed:
                        if(await CapabilitiesManager.get((CM) => CM.useGetListedMessages)) {
                            tabId = tab.id;
                        }
                        else {
                            selectionContext = selectionContexts.folder;
                        }

                        break;
                }
            }

            if (selectedFolders.length > 0) {
                const extensionOptions = await OptionsManager.retrieve();

                await OptionsManager.tagging.initializeGlobalTag();

                if(popupId || menusLocked) {
                    return;
                }

                params = {
                    accountId: accountId,
                    tabId: tabId,
                    selectionContext: selectionContext,
                    selectedFolders: selectedFolders,
                    selectedMessages: selectedMessages,
                    messageList: messageList,

                    allowExtractImmediate:
                        selectionContext == selectionContexts.messageReceiptFilter ||
                        selectionContext == selectionContexts.manualFilter ||
                        (selectionContext !== selectionContexts.account && (
                            selectionContext !== selectionContexts.folder ||
                            (extensionOptions.extractImmediate && selectedFolders.length == 1 && (selectedFolders[0].subFolders.length == 0 || extensionOptions.includeSubfolders))
                        )),

                    forceIndividualSave: (selectionContext == selectionContexts.messageDirect || selectionContext == selectionContexts.messageReceiptFilter)
                };

                toggleMenuEnablement(false);

                try {
                    if(selectionContext == selectionContexts.messageReceiptFilter || (extensionOptions.extractImmediate && extensionOptions.useSilentMode && params.allowExtractImmediate)) {
                        params.showZeroAttachmentsMessage = (selectionContext != selectionContexts.messageReceiptFilter);

                        await extractSilently(extensionOptions);
                    }
                    else {
                        popupId = (await browser.windows.create({
                            type: "popup",
                            url: "/ui/extractem.html",
                            allowScriptsToClose: true
                        })).id;

                        console.log(`Extract 'Em! popupId: ${popupId}`);
                    }
                }
                catch(error) {
                    console.error("Extract 'Em! extraction start failed", error);
                    params = null;
                    toggleMenuEnablement(true);
                }
            }
        }
    };

    const extractSilently = async(extensionOptions) => {
        const attachmentManager = new AttachmentManager({
            folders: params.selectedFolders,
            silentModeInvoked: true,

            reportProcessingComplete: (info) =>
            {
                if(info.attachmentCount > 0) {
                    attachmentManager.extract(attachmentManager.attachmentList,
                        (attachment) => ({
                            messageId: attachment.messageId,
                            partName: attachment.partName,
                            timestamp: attachment.date
                        }),
                        {
                            preserveFolderStructure: extensionOptions.preserveFolderStructure,
                            includeEmbeds: extensionOptions.includeEmbeds,
                            packageAttachments: (extensionOptions.packageAttachments && !params.forceIndividualSave),
                            tagMessages: extensionOptions.enableMessageTagging                  // Tag if enabled as .tagMessages not assignable in this context
                        }
                    );
                }
                else if(params.showZeroAttachmentsMessage) {
                    browser.windows.create({
                        type: "popup",
                        url: "/ui/prompt.html?messageKey=noAttachments",
                        allowScriptsToClose: true,
                        height: 300,
                        width: 500
                    });

                    toggleMenuEnablement(true);
                }
            },
            
            reportSaveResult: updateSaveResult,

            alwaysPromptForDownloadLocation: extensionOptions.alwaysPromptForDownloadLocation,

            useAdvancedGetRaw: await CapabilitiesManager.get((CM) =>CM.useAdvancedGetRaw),
            useEnhancedLogging: extensionOptions.useEnhancedLogging,

            useFilenamePattern: extensionOptions.useFilenamePattern,
            filenamePattern: extensionOptions.filenamePattern,
            maxFilenameSubjectLength: extensionOptions.maxFilenameSubjectLength,

            ignoreJunk: extensionOptions.ignoreJunk,
            omitDuplicates: extensionOptions.omitDuplicates,

            tagMessagesEnabled: extensionOptions.enableMessageTagging,

            useMailFolderId: await CapabilitiesManager.get((CM) => CM.useMailFolderId),
            useLegacyEmbedIdentification: await CapabilitiesManager.get((CM) => CM.useLegacyEmbedIdentification)
        });

        const selectedFolderPaths = (params.selectionContext == selectionContexts.folder && extensionOptions.includeSubfolders)
            ? assembleFolderPaths(params.selectedFolders[0])
            : [params.selectedFolders[0].path];

        const fileTypeFilter = (extensionOptions.useFileTypeFilter)
            ? FilterManager.assembleFileTypeFilter(extensionOptions)
            : null

        const discoveryOptions = {
            selectedFolderPaths: new Set(selectedFolderPaths),
            includeEmbeds: extensionOptions.includeEmbeds,
            fileTypeFilter: fileTypeFilter,
            selectionContext: params.selectionContext,
            tabId: params.tabId,
            selectedMessages: params.selectedMessages,
            messageList: params.messageList
        };
    
        await attachmentManager.discoverAttachments(discoveryOptions);
    };

    const assembleFolderPaths = (folder) => {
        var result = [folder.path];

        folder.subFolders.forEach((item, i) => {
            result.push(...assembleFolderPaths(item));
        });

        return result;
    };

    const updateSaveResult = (info) => {
        if(info.status != "started") {
            params = null;

            toggleMenuEnablement(true);
        }
    };

   
    const { lastLoadedVersion } = await OptionsManager.retrieve();

    const { version: extensionVersion } = await runtime.getManifest();

    if(extensionVersion !== lastLoadedVersion) {
        browserAction.setTitle({ title: `${i18nText.newVersion}: ${extensionVersion}` });
        browserAction.setBadgeBackgroundColor({ color: "#31b125ff" });
        browserAction.setBadgeText({ text: "!" });
    }
    else {
        resetBrowserAction();
    }

    messageDisplayAction.setTitle({ title: `${i18nText.extensionName} (${i18nText.thisMessage})`});
    messageDisplayAction.setBadgeBackgroundColor({ color: "#94642a" });

    for(const { id: tabId } of await messenger.tabs.query({type: "mail"})) {
        onTabActivated({ tabId });
    }

//    browser.ExtractionFilterAction.initialize(extensionName);
   