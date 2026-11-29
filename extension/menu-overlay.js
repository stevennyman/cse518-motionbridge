(() => {
  globalThis.MotionBridgeMenu?.dispose?.();
  const api = globalThis.browser || globalThis.chrome;
  const hostId = 'motionbridge-menu-overlay';
  const isStandaloneMenu = location.pathname.endsWith('/menu.html');
  let activeRoot = null;

  function isTextField(element) {
    const textInput = element?.matches('textarea') ||
      (element?.matches('input') && ['text', 'search', 'url', 'tel', 'email'].includes(element.type));
    return Boolean(element && (textInput || element.isContentEditable) && !element.disabled && !element.readOnly);
  }

  function reportDictationFocus() {
    const active = activeRoot?.activeElement || document.activeElement;
    if (api.tabs?.getCurrent) {
      api.tabs.getCurrent().then((tab) => {
        if (tab?.id) api.runtime.sendMessage({ type: 'dictation-focus-state', tabId: tab.id, focused: isTextField(active) });
      }).catch(() => {});
    } else {
      api.runtime.sendMessage({ type: 'dictation-focus-state', focused: isTextField(active) }).catch(() => {});
    }
  }

  const addIcon = globalThis.MotionBridgeMenuIcons.add;
  if (api?.runtime?.sendMessage) {
    document.addEventListener('focusin', reportDictationFocus, true);
    document.addEventListener('focusout', () => setTimeout(reportDictationFocus, 0), true);
    setTimeout(reportDictationFocus, 0);
  }

  function showMenu(sourceTabId, selectedLink = null) {
    document.getElementById(hostId)?.remove();
    const host = document.createElement('div');
    host.id = hostId;
    for (const [property, value] of Object.entries({
      all: 'initial', position: 'fixed', inset: '0', zIndex: '2147483645', display: 'block',
    })) host.style.setProperty(property, value, 'important');
    const root = host.attachShadow({ mode: 'closed' });
    activeRoot = root;
    root.innerHTML = `
      <style>
        :host { color: #edf4ee; font: 15px/1.45 system-ui, sans-serif; }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }
        .panel { width: min(480px, calc(100% - 36px)); max-height: min(88vh, 700px); overflow: auto; margin: auto; padding: 22px; border: 1px solid #38574a; border-radius: 18px; color: #edf4ee; background: #0c1714; box-shadow: 0 18px 70px #0009; font: 15px/1.45 system-ui, sans-serif; }
        .panel::backdrop { background: #0009; }
        header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 18px; }
        h2 { margin: 0; color: #edf4ee; font: 700 21px/1.3 system-ui, sans-serif; }
        p { margin: 3px 0 0; color: #b6c5bc; font: 13px/1.4 system-ui, sans-serif; }
        .find-hint { margin-top: 8px; font-size: 12px; }
        .action-status { margin-top: 12px; color: #ffcf9c; }
        .find-form { margin-top: 14px; }
        label { display: block; margin: 0 0 7px; color: #edf4ee; font: 650 14px/1.4 system-ui, sans-serif; }
        .row { display: flex; gap: 8px; }
        input, button { box-sizing: border-box; min-height: 44px; border: 1px solid #38574a; border-radius: 10px; color: #edf4ee; background: #172722; font: 15px/1.4 system-ui, sans-serif; }
        input { flex: 1; min-width: 0; padding: 0 12px; }
        button { display: inline-flex; align-items: center; justify-content: flex-start; gap: 9px; padding: 0 14px; cursor: pointer; }
        .menu-icon { width: 18px; height: 18px; flex: 0 0 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
        button:hover, button:focus, button:focus-visible, input:focus, input:focus-visible { outline: 3px solid #ffb84d; outline-offset: 2px; }
        .close { width: 42px; justify-content: center; padding: 0; font-size: 21px; }
        .actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; margin: 18px 0; }
        .actions button { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 40px; padding: 0 9px; overflow: hidden; text-align: left; font-size: 14px; }
        .actions button span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .hint { margin: 0; font-size: 12px; }
        .tab-list { display: grid; gap: 7px; max-height: 260px; overflow: auto; margin: -8px 0 18px; }
        .tab-list[hidden] { display: none; }
        .window-heading { margin: 5px 0 0; color: #a8efc4; font-size: 12px; font-weight: 700; }
        .tab-list button { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
        @media (max-width: 420px) { .panel { padding: 14px; } .actions { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; } }
      </style>
      <dialog class="panel" aria-labelledby="menu-title">
          <header><div><h2 id="menu-title">Browser menu</h2><p>Choose an action</p></div><button class="close" type="button" aria-label="Close menu">×</button></header>
          <form class="address-form"><label for="address">Address or search</label><div class="row"><input id="address" type="text" autocomplete="off" placeholder="Website or search terms"><button id="form-submit">Go</button></div></form>
          <form class="find-form"><label for="find-query">Find in page</label><div class="row"><input id="find-query" type="search" autocomplete="off" placeholder="Text to find"><button id="find-submit">Find</button></div><p class="find-hint">Dictate or type text, then turn right/left to move matches and jab to select.</p></form>
          <div class="actions" aria-label="Browser actions">
            <button data-action="first-control">First control</button><button data-action="last-control">Last control</button>
            <button data-action="reload">Reload page</button><button data-action="bookmark">Bookmark this page</button>
            <button data-action="new-tab">New tab</button><button data-action="new-window">New window</button>
            <button data-action="private-window">Private window</button><button data-action="close-tab">Close tab</button>
            <button class="open-link" hidden>Open highlighted link in new tab</button>
            <button class="show-tabs" type="button" aria-expanded="false">Switch to another tab</button>
          </div>
          <div class="tab-list" hidden aria-label="Open tabs"></div>
        <p class="action-status" role="status" aria-live="polite" hidden></p>
        <p class="hint">Controls: turn right/left for next/previous; jab to select. New tabs open to MotionBridge’s start page.</p>
      </dialog>`;
    document.documentElement.append(host);
    const previousFocus = document.activeElement;
    const dialog = root.querySelector('dialog');
    root.querySelectorAll('[data-action]').forEach((button) => addIcon(button, button.dataset.action));
    addIcon(root.querySelector('.open-link'), 'link');
    addIcon(root.querySelector('.show-tabs'), 'tabs');
    addIcon(root.querySelector('form button'), 'go');
    addIcon(root.querySelector('#find-submit'), 'find-page');
    let onKey = null;
    const close = () => {
      if (dialog.open) dialog.close();
      if (isStandaloneMenu) {
        window.close();
        return;
      }
      host.remove();
      if (onKey) document.removeEventListener('keydown', onKey, true);
      if (previousFocus?.isConnected) previousFocus.focus();
      activeRoot = null;
      globalThis.MotionBridgeOnMenuClosed?.();
      reportDictationFocus();
    };
    const post = (action, value, targetTabId) => {
      const request = { type: 'menu-action', action, value, targetTabId, sourceTabId };
      if (action !== 'private-window') {
        if (isStandaloneMenu) api.runtime.sendMessage(request).finally(() => window.close()).catch(() => {});
        else {
          api.runtime.sendMessage(request).catch(() => {});
          close();
        }
        return;
      }
      api.runtime.sendMessage(request).then((result) => {
        if (result?.ok) {
          if (isStandaloneMenu) window.close();
          else close();
        }
        else showActionError(result?.error);
      }).catch(() => {
        showActionError('Could not open a private window. Check MotionBridge private-window access and try again.');
      });
    };
    const showActionError = (message = 'Could not open a private window. Check MotionBridge private-window access and try again.') => {
      const status = root.querySelector('.action-status');
      status.textContent = message;
      status.hidden = false;
    };
    root.querySelector('.close').addEventListener('click', close);
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
    dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });
    root.querySelector('.address-form').addEventListener('submit', (event) => {
      event.preventDefault();
      post('address', root.querySelector('#address').value);
    });
    root.querySelector('.find-form').addEventListener('submit', (event) => {
      event.preventDefault();
      post('find-page', root.querySelector('#find-query').value);
    });
    root.querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', () => post(button.dataset.action)));
    root.querySelector('.show-tabs').addEventListener('click', async () => {
      const trigger = root.querySelector('.show-tabs');
      const list = root.querySelector('.tab-list');
      trigger.disabled = true;
      let tabs;
      try {
        tabs = await api.runtime.sendMessage({ type: 'list-tabs', sourceTabId });
      } catch {
        list.replaceChildren();
        const error = document.createElement('p');
        error.textContent = 'Could not load open tabs.';
        list.append(error);
        list.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        trigger.disabled = false;
        return;
      }
      list.replaceChildren();
      const windows = new Map();
      for (const tab of tabs || []) {
        if (!windows.has(tab.windowId)) windows.set(tab.windowId, []);
        windows.get(tab.windowId).push(tab);
      }
      let otherWindow = 0;
      for (const [windowId, windowTabs] of windows) {
        const heading = document.createElement('h3');
        heading.className = 'window-heading';
        heading.textContent = windowTabs[0].currentWindow ? 'This window' : `Other window ${++otherWindow}`;
        list.append(heading);
        for (const tab of windowTabs) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = `${tab.active ? 'Current tab · ' : ''}${tab.title || 'Untitled tab'}`;
          button.setAttribute('aria-label', `Switch to ${tab.title || 'untitled tab'}`);
          button.addEventListener('click', () => post('switch-tab', '', tab.id));
          list.append(button);
        }
      }
      if (!windows.size) {
        const empty = document.createElement('p');
        empty.textContent = 'No open tabs found.';
        list.append(empty);
      }
      list.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      trigger.disabled = false;
      const firstTab = list.querySelector('button');
      globalThis.MotionBridgeOnMenuTabListReady?.(firstTab);
      firstTab?.focus();
    });
    onKey = (event) => {
      if (event.key === 'Escape') close();
      if (event.key === 'Tab') {
        const focusable = [...root.querySelectorAll('input, button')].filter((element) => !element.closest('[hidden]'));
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && root.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && root.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    dialog.showModal();
    const linkAction = root.querySelector('.open-link');
    if (selectedLink?.url) {
      linkAction.hidden = false;
      linkAction.textContent = selectedLink.label
        ? `Open “${selectedLink.label}” in new tab`
        : 'Open highlighted link in new tab';
      linkAction.addEventListener('click', () => post('open-link', selectedLink.url));
    }
    globalThis.MotionBridgeOnMenuOpened?.(root.querySelector('#address'));
    requestAnimationFrame(() => {
      root.querySelector('#address')?.focus({ preventScroll: true });
      reportDictationFocus();
    });
  }

  let runtimeMessageListener = null;
  if (api?.runtime?.onMessage) {
    runtimeMessageListener = async (message) => {
      if (!api.tabs?.getCurrent) return;
      if (message.type === 'get-extension-dictation-focus' && Number(message.tabId)) {
        const tab = await api.tabs.getCurrent().catch(() => null);
        if (tab?.id === Number(message.tabId)) {
          return { focused: isTextField(activeRoot?.activeElement || document.activeElement) };
        }
        return;
      }
      if (message.type === 'show-menu-overlay' && Number(message.tabId)) {
        api.tabs.getCurrent().then((tab) => {
          if (tab?.id === Number(message.tabId)) showMenu(tab.id);
        }).catch(() => {});
        return;
      }
    };
    api.runtime.onMessage.addListener(runtimeMessageListener);
  }
  globalThis.MotionBridgeMenu = {
    show: showMenu,
    getControls() { return activeRoot ? [...activeRoot.querySelectorAll('input, button')] : []; },
    getActiveElement() { return activeRoot?.activeElement || null; },
    getScroller() { return activeRoot?.querySelector('.panel') || null; },
    contains(element) { return Boolean(activeRoot && element?.getRootNode?.() === activeRoot); },
    dispose() {
      if (runtimeMessageListener) api.runtime.onMessage.removeListener(runtimeMessageListener);
      document.getElementById(hostId)?.remove();
      activeRoot = null;
    }
  };
  if (isStandaloneMenu) {
    const sourceTabId = Number(new URL(location.href).searchParams.get('tab'));
    showMenu(Number.isInteger(sourceTabId) && sourceTabId > 0 ? sourceTabId : undefined);
  }
})();
