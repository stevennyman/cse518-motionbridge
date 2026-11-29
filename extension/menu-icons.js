(() => {
  const paths = {
    'first-control': ['M6 4v16', 'M19 6l-7 6 7 6'],
    'last-control': ['M18 4v16', 'M5 6l7 6-7 6'],
    'find-page': ['M10.5 3a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15', 'M16 16l5 5'],
    reload: ['M20 11a8 8 0 1 1-2.3-5.7', 'M20 4v6h-6'],
    bookmark: ['M6 3h12v18l-6-4-6 4z'],
    'new-tab': ['M12 5v14', 'M5 12h14'],
    'new-window': ['M14 4h6v6', 'M20 4l-9 9', 'M18 13v7H4V6h7'],
    'private-window': ['M3 8h18v10H3z', 'M8 18v3h8v-3', 'M7 12h.01', 'M12 12h.01', 'M17 12h.01'],
    'close-tab': ['M6 6l12 12', 'M18 6L6 18'],
    link: ['M14 3h7v7', 'M21 3L11 13', 'M18 13v7H4V6h7'],
    tabs: ['M4 5h13v14H4z', 'M8 2h13v14'],
    go: ['M4 12h15', 'M13 6l6 6-6 6']
  };

  function add(button, name) {
    if (!button || !paths[name]) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.classList.add('menu-icon');
    for (const d of paths[name]) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    const label = [...button.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent).join('').trim();
    if (label) {
      button.childNodes.forEach((node) => { if (node.nodeType === Node.TEXT_NODE) node.remove(); });
      const caption = document.createElement('span');
      caption.textContent = label;
      button.append(caption);
    }
    button.prepend(svg);
  }

  globalThis.MotionBridgeMenuIcons = { add };
})();
