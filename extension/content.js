(() => {
  const api = globalThis.browser || globalThis.chrome;
  document.getElementById('motionbridge-selection-highlight')?.remove();
  document.getElementById('motionbridge-gesture-feedback')?.remove();
  // Older builds drew the highlight by changing the selected element's inline
  // outline. The page survives an extension reload, so clear that old marker.
  for (const element of document.querySelectorAll('[style]')) {
    const style = element.style;
    if (style.outlineStyle === 'solid' && style.outlineWidth === '3px' &&
        style.outlineColor === 'rgb(255, 184, 77)' && style.outlineOffset === '3px' &&
        style.getPropertyPriority('outline') === 'important') {
      style.removeProperty('outline');
      style.removeProperty('outline-offset');
    }
  }
  const selector = 'a[href],button,input:not([type="hidden"]),select,textarea,[role="button"],[tabindex]:not([tabindex="-1"])';
  let selectedElement = null;
  let gestureFocusedElement = null;
  let tracksScroll = false;
  let selectionFrame = 0;
  let lastSelectionAt = 0;
  let manualFocusUntil = 0;
  let lastScrollDirection = null;
  let scrollMotionDirection = 0;
  let scrollPixelsPerSecond = 0;
  let scrollFrame = 0;
  let lastScrollFrameAt = 0;
  let toastTimer;
  let highlightOverlay = null;
  let findNavigatorRoot = null;
  let findCurrentTarget = null;
  let menuPreviousSelection = null;
  let menuPreviousGestureFocus = null;
  let menuPreviousTracksScroll = false;

  function isDictationField(element) {
    const textInput = element?.matches('textarea') ||
      (element?.matches('input') && ['text', 'search', 'url', 'tel', 'email'].includes(element.type));
    return Boolean(element && (textInput || element.isContentEditable) && !element.disabled && !element.readOnly);
  }

  function reportDictationFocus() {
    const active = globalThis.MotionBridgeMenu?.getActiveElement?.() || document.activeElement;
    api.runtime.sendMessage({ type: 'dictation-focus-state', focused: isDictationField(active) }).catch(() => {});
  }
  window.addEventListener('focusin', reportDictationFocus, true);
  window.addEventListener('focusout', () => setTimeout(reportDictationFocus, 0), true);
  setTimeout(reportDictationFocus, 0);

  function showToast(text) {
    let node = document.getElementById('motionbridge-gesture-feedback');
    if (!node) {
      node = document.createElement('div');
      node.id = 'motionbridge-gesture-feedback';
      node.setAttribute('role', 'status');
      Object.assign(node.style, { position: 'fixed', zIndex: '2147483647', left: '50%', bottom: '24px', transform: 'translateX(-50%)', padding: '10px 16px', borderRadius: '12px', background: '#10251f', color: '#f1f5ef', boxShadow: '0 4px 24px #0008', font: '600 14px/1.4 system-ui,sans-serif', pointerEvents: 'none' });
      document.documentElement.append(node);
    }
    node.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.remove(), 1600);
  }

  function allControls() {
    const menuItems = globalThis.MotionBridgeMenu?.getControls?.() || [];
    const items = (menuItems.length ? menuItems : [...document.querySelectorAll(selector)]).filter((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width && rect.height && style.visibility !== 'hidden' &&
        style.display !== 'none' && !element.disabled;
    });
    // Sticky page chrome (for example Wikipedia's floating TOC toggle) can
    // remain visible at the top while tab order points back to it. Prefer
    // ordinary page controls whenever any exist, but retain pinned controls
    // as a fallback on pages that have no flowing controls.
    const flowing = items.filter((element) => !isPinnedControl(element));
    const navigable = flowing.length ? flowing : items;
    // querySelectorAll already gives DOM order, which is the browser's normal
    // tab order when tabindex is not explicitly positive. Keep positive
    // tabindex elements first, in their own order, without scrambling links
    // that share a row or sit inside the same paragraph.
    const positive = navigable.filter((element) => element.tabIndex > 0)
      .sort((a, b) => a.tabIndex - b.tabIndex);
    return positive.concat(navigable.filter((element) => element.tabIndex <= 0));
  }

  function showFindResults(state) {
    if (!state) return;
    if (!findNavigatorRoot) {
      const host = document.createElement('div');
      host.id = 'motionbridge-find-navigator';
      Object.assign(host.style, {
        all: 'initial', position: 'fixed', zIndex: '2147483647', left: '50%', bottom: '20px',
        transform: 'translateX(-50%)',
      });
      const root = host.attachShadow({ mode: 'closed' });
      root.innerHTML = `<style>
        * { box-sizing: border-box; }
        .bar { display:grid; gap:3px; width:max-content; max-width:calc(100vw - 24px); padding:8px 11px; border:1px solid #52685e; border-radius:12px; color:#f1f5ef; background:#10251f; box-shadow:0 4px 24px #0008; font:14px/1.35 system-ui,sans-serif; }
        .status { max-width:calc(100vw - 46px); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:650; }
        .guide { color:#c2d0c8; font-size:12px; }
      </style><div class="bar" role="region" aria-label="Find in page results"><span class="status" role="status" aria-live="polite"></span><span class="guide">Next: turn right · Previous: turn left · Select: jab · Exit: open menu</span></div>`;
      document.documentElement.append(host);
      findNavigatorRoot = root;
    }
    const status = state.error || (state.count
      ? `Match ${state.index + 1} of ${state.count}: ${state.query}`
      : `No matches: ${state.query}`);
    findNavigatorRoot.querySelector('.status').textContent = status;
    findCurrentTarget = findMatchTarget(state.matchData);
    if (findCurrentTarget) {
      selectedElement = findCurrentTarget;
      gestureFocusedElement = findCurrentTarget;
      highlight(findCurrentTarget);
    }
  }

  function findMatchTarget(matchData) {
    if (!matchData || (matchData.framePos || 0) !== 0) return null;
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const start = nodes[matchData.startTextNodePos];
    const target = start?.parentElement?.closest('a[href],button,[role="button"],input,select,textarea');
    return target && !target.disabled ? target : null;
  }

  function selectFindMatch() {
    if (!findCurrentTarget?.isConnected) {
      showToast('This match is not inside a link or control');
      return;
    }
    const target = findCurrentTarget;
    target.click();
    showToast(`Selected match: ${(target.innerText || target.value || target.tagName).trim().slice(0, 48)}`);
  }

  function positionHighlight() {
    if (!highlightOverlay) {
      highlightOverlay = document.createElement('div');
      highlightOverlay.id = 'motionbridge-selection-highlight';
      highlightOverlay.setAttribute('aria-hidden', 'true');
      for (const [property, value] of Object.entries({
        position: 'fixed', zIndex: '2147483646', display: 'none', pointerEvents: 'none',
        boxSizing: 'border-box', border: '3px solid #ffb84d', borderRadius: '5px',
        boxShadow: '0 0 0 2px #10251f',
      })) highlightOverlay.style.setProperty(property.replace(/([A-Z])/g, (_, letter) => `-${letter.toLowerCase()}`), value, 'important');
      document.documentElement.append(highlightOverlay);
    }
    if (!selectedElement?.isConnected) {
      highlightOverlay.style.setProperty('display', 'none', 'important');
      return;
    }
    const rect = selectedElement.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.top < 0 || rect.bottom > innerHeight ||
        rect.left < 0 || rect.right > innerWidth) {
      highlightOverlay.style.setProperty('display', 'none', 'important');
      return;
    }
    highlightOverlay.style.setProperty('display', 'block', 'important');
    highlightOverlay.style.setProperty('left', `${rect.left - 3}px`, 'important');
    highlightOverlay.style.setProperty('top', `${rect.top - 3}px`, 'important');
    highlightOverlay.style.setProperty('width', `${rect.width + 6}px`, 'important');
    highlightOverlay.style.setProperty('height', `${rect.height + 6}px`, 'important');
  }

  function visibleControls() {
    return allControls().filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth;
    });
  }

  function isPinnedControl(element) {
    if (globalThis.MotionBridgeMenu?.contains?.(element)) return false;
    for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
      const position = getComputedStyle(node).position;
      if (position === 'fixed' || position === 'sticky') return true;
    }
    return false;
  }

  function moveFocus(direction) {
    tracksScroll = true;
    lastScrollDirection = null;
    const items = allControls();
    if (!items.length) {
      highlight(null);
      showToast('No links or controls on this page');
      return;
    }
    let target;
    const currentControl = items.includes(gestureFocusedElement) ? gestureFocusedElement : selectedElement;
    const currentIndex = items.indexOf(currentControl);
    if (currentIndex < 0) {
      const visible = items.filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth;
      });
      target = direction > 0 ? visible[0] || items[0] : visible[visible.length - 1] || items[items.length - 1];
    } else {
      target = items[(currentIndex + direction + items.length) % items.length];
    }
    gestureFocusedElement = target;
    highlight(target);
    manualFocusUntil = performance.now() + 1600;
    const rect = target.getBoundingClientRect();
    if (globalThis.MotionBridgeMenu?.contains?.(target)) target.focus({ preventScroll: true });
    const fullyVisible = rect.top >= 0 && rect.bottom <= innerHeight &&
      rect.left >= 0 && rect.right <= innerWidth;
    if (!fullyVisible) {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }

  function moveFocusToEdge(edge) {
    tracksScroll = true;
    lastScrollDirection = null;
    const items = allControls();
    if (!items.length) {
      highlight(null);
      showToast('No links or controls on this page');
      return;
    }
    if (edge !== 'last') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      let fallbackTimer;
      const finish = () => {
        clearTimeout(fallbackTimer);
        window.removeEventListener('scrollend', finish);
        const visible = visibleControls();
        const target = visible.find((element) => !isPinnedControl(element)) || visible[0] || items[0];
        gestureFocusedElement = target;
        manualFocusUntil = performance.now() + 1600;
        highlight(target);
      };
      window.addEventListener('scrollend', finish, { once: true });
      fallbackTimer = setTimeout(finish, 900);
      return;
    }
    const target = edge === 'last' ? items[items.length - 1] : items[0];
    gestureFocusedElement = target;
    highlight(target);
    manualFocusUntil = performance.now() + 1600;
    if (globalThis.MotionBridgeMenu?.contains?.(target)) target.focus({ preventScroll: true });
    else target.scrollIntoView({ behavior: 'smooth', block: edge === 'last' ? 'end' : 'start', inline: 'nearest' });
  }

  function highlight(element) {
    if (selectedElement === element) return;
    selectedElement = element || null;
    positionHighlight();
  }

  function updateSelection(force = false) {
    selectionFrame = 0;
    if (!tracksScroll) return;
    positionHighlight();
    const now = performance.now();
    // Smooth scrolling emits many scroll events. Keep the explicitly chosen
    // tab-order target selected while it moves into view instead of replacing
    // it with whichever nearby link happens to cross the viewport center.
    if (now < manualFocusUntil) return;
    if (!force && now - lastSelectionAt < 100) return;
    lastSelectionAt = now;
    const items = visibleControls();
    const selectedRect = selectedElement?.isConnected ? selectedElement.getBoundingClientRect() : null;
    const selectedIsPinnedDuringScroll = Boolean(lastScrollDirection && selectedElement?.isConnected && isPinnedControl(selectedElement));
    const selectedStillVisible = selectedRect && selectedRect.top >= 0 && selectedRect.bottom <= innerHeight &&
      selectedRect.left >= 0 && selectedRect.right <= innerWidth && !selectedIsPinnedDuringScroll;
    if (selectedStillVisible) return;

    // Keep the current highlight as the page moves. Once it scrolls fully out
    // of view, hand off to the next visible control at the edge the page is
    // moving toward instead of jumping to the viewport center.
    if (items.length && lastScrollDirection) {
      const flowingItems = items.filter((element) => !isPinnedControl(element));
      const candidates = flowingItems.length ? flowingItems : items;
      const target = lastScrollDirection === 'down' ? candidates[0] : candidates[candidates.length - 1];
      gestureFocusedElement = target;
      highlight(target);
      return;
    }
    const targetY = innerHeight * 0.55;
    const targetX = innerWidth / 2;
    const nearest = items.map((element) => {
      const rect = element.getBoundingClientRect();
      const x = Math.max(rect.left, Math.min(targetX, rect.right));
      const y = Math.max(rect.top, Math.min(targetY, rect.bottom));
      return { element, distance: Math.hypot(x - targetX, y - targetY) };
    }).sort((a, b) => a.distance - b.distance)[0];
    highlight(nearest?.element || null);
  }

  function scheduleSelection() {
    if (tracksScroll && !selectionFrame) selectionFrame = requestAnimationFrame(() => updateSelection());
  }

  function animateScrollFrame(timestamp) {
    if (!scrollMotionDirection) {
      scrollFrame = 0;
      lastScrollFrameAt = 0;
      return;
    }
    const elapsed = lastScrollFrameAt ? Math.min(50, timestamp - lastScrollFrameAt) : 16;
    lastScrollFrameAt = timestamp;
    const distance = scrollMotionDirection * scrollPixelsPerSecond * elapsed / 1000;
    const menuScroller = globalThis.MotionBridgeMenu?.getScroller?.();
    if (menuScroller) menuScroller.scrollBy(0, distance);
    else window.scrollBy(0, distance);
    scrollFrame = requestAnimationFrame(animateScrollFrame);
  }

  function updateScrollMotion(direction, amount) {
    scrollMotionDirection = direction === 'down' ? 1 : -1;
    scrollPixelsPerSecond = Math.max(160, Math.min(520, Number(amount || 60) * 5));
    if (!scrollFrame) scrollFrame = requestAnimationFrame(animateScrollFrame);
  }

  function activate() {
    if (!selectedElement?.isConnected || !selectedElement.getBoundingClientRect().width) {
      tracksScroll = true;
      updateSelection(true);
    }
    const target = selectedElement;
    if (!target) {
      showToast('No link or control is visible');
      return;
    }
    const label = (target.innerText || target.getAttribute('aria-label') || target.value || target.href || target.tagName).trim().slice(0, 48);
    const linkTarget = target.matches('a[href]') && ['http:', 'https:'].includes(target.protocol);
    if (linkTarget && target.target === '_blank') {
      api.runtime.sendMessage({ type: 'open-link', url: target.href });
      showToast(`Opening link: ${label}`);
    } else {
      target.click();
      showToast(`Selected: ${label}`);
    }
  }

  globalThis.MotionBridgeOnMenuOpened = (target) => {
    if (!target) return;
    menuPreviousSelection = selectedElement;
    menuPreviousGestureFocus = gestureFocusedElement;
    menuPreviousTracksScroll = tracksScroll;
    tracksScroll = true;
    lastScrollDirection = null;
    gestureFocusedElement = target;
    manualFocusUntil = performance.now() + 1600;
    target.focus({ preventScroll: true });
    highlight(target);
  };
  globalThis.MotionBridgeOnMenuTabListReady = (target) => {
    if (!target) return;
    gestureFocusedElement = target;
    manualFocusUntil = performance.now() + 1600;
    highlight(target);
  };
  globalThis.MotionBridgeOnMenuClosed = () => {
    gestureFocusedElement = menuPreviousGestureFocus?.isConnected ? menuPreviousGestureFocus : null;
    const previousSelection = menuPreviousSelection?.isConnected ? menuPreviousSelection : null;
    menuPreviousSelection = null;
    menuPreviousGestureFocus = null;
    tracksScroll = menuPreviousTracksScroll;
    manualFocusUntil = 0;
    lastScrollDirection = null;
    highlight(previousSelection);
  };

  window.addEventListener('scroll', scheduleSelection, { passive: true, capture: true });
  window.addEventListener('resize', scheduleSelection, { passive: true });
  api.runtime.onMessage.addListener(async (message) => {
    if (message.type === 'motion-page-command' && Number(message.tabId)) {
      const tab = await api.tabs.getCurrent?.().catch(() => null);
      if (tab?.id !== Number(message.tabId)) return;
      message = message.command || {};
      message.source = 'motionbridge';
    }
    if (message.type === 'get-dictation-focus') {
      const active = globalThis.MotionBridgeMenu?.getActiveElement?.() || document.activeElement;
      return { focused: isDictationField(active) };
    }
    if (message.source !== 'motionbridge') return;
    if (message.feedback && !(message.type === 'focus' && findNavigatorRoot)) showToast(message.feedback);
    if (message.type === 'menu-overlay') {
      const link = selectedElement?.matches('a[href]') ? selectedElement : selectedElement?.closest('a[href]');
      const selectedLink = link ? {
        url: link.href,
        label: (link.innerText || link.getAttribute('aria-label') || link.href).trim().slice(0, 48)
      } : null;
      globalThis.MotionBridgeMenu?.show(undefined, selectedLink);
      return;
    }
    if (message.type === 'dictation-text') {
      const target = globalThis.MotionBridgeMenu?.getActiveElement?.() || document.activeElement;
      const textInput = target?.matches('textarea') ||
        (target?.matches('input') && ['text', 'search', 'url', 'tel', 'email'].includes(target.type));
      if (!isDictationField(target)) {
        showToast('Focus a text field before dictating');
        return;
      }
      const text = String(message.text || '').trimEnd();
      if (textInput && typeof target.setRangeText === 'function') {
        const start = target.selectionStart ?? target.value.length;
        const end = target.selectionEnd ?? start;
        target.setRangeText(text, start, end, 'end');
        target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      } else {
        target.focus();
        if (!document.execCommand('insertText', false, text)) {
          const selection = getSelection();
          if (selection?.rangeCount) {
            const range = selection.getRangeAt(0);
            range.deleteContents();
            range.insertNode(document.createTextNode(text));
            range.collapse(false);
            selection.removeAllRanges();
            selection.addRange(range);
          }
          target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        }
      }
      showToast('Dictation inserted');
      return;
    }
    if (message.type === 'dictation-state') {
      showToast(message.active ? 'Dictation started' : 'Dictation stopped');
      return;
    }
    if (message.type === 'find-results') {
      showFindResults(message);
      return;
    }
    if (message.type === 'find-exit') {
      document.getElementById('motionbridge-find-navigator')?.remove();
      findNavigatorRoot = null;
      findCurrentTarget = null;
      return;
    }
    if (message.type === 'scroll') {
      tracksScroll = true;
      lastScrollDirection = message.direction;
      manualFocusUntil = 0;
      updateScrollMotion(message.direction, message.amount);
      scheduleSelection();
    } else if (message.type === 'scroll-stop') {
      scrollMotionDirection = 0;
      scrollPixelsPerSecond = 0;
    } else if (message.type === 'focus') {
      const menuControls = globalThis.MotionBridgeMenu?.getControls?.() || [];
      if (findNavigatorRoot && !menuControls.length) {
        api.runtime.sendMessage({ type: 'find-match-step', direction: message.direction === 'next' ? 1 : -1 })
          .then(showFindResults).catch(() => {});
      } else {
        moveFocus(message.direction === 'next' ? 1 : -1);
      }
    }
    else if (message.type === 'focus-edge') moveFocusToEdge(message.edge);
    else if (message.type === 'select') {
      const menuControls = globalThis.MotionBridgeMenu?.getControls?.() || [];
      if (findNavigatorRoot && !menuControls.length) selectFindMatch();
      else activate(false);
    }
  });
})();
