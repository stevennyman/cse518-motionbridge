const api = globalThis.browser || globalThis.chrome;
api.runtime.sendMessage({ type: 'replace-newtab-loader' }).then((replaced) => {
  if (!replaced) location.replace('newtab.html');
}).catch(() => {
  location.replace('newtab.html');
});
