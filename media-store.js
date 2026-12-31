// Shared extension-origin IndexedDB storage for generated project assets.
globalThis.FlowMediaStore = (() => {
  const open = () => new Promise((resolve, reject) => {
    const request = indexedDB.open('flow-studio-media', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('assets', { keyPath: 'key' });
      store.createIndex('project', 'project');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  async function transact(mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('assets', mode);
      const request = action(tx.objectStore('assets'));
      let result;
      request.onsuccess = () => { result = request.result; };
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || request.error); };
    });
  }
  return {
    put: (asset) => transact('readwrite', (s) => s.put({
      ...asset, key: JSON.stringify([asset.project, asset.kind, asset.index])
    })),
    list: (project) => transact('readonly', (s) => s.index('project').getAll(project)),
    remove: (project,kind,index) => transact('readwrite',s=>s.delete(JSON.stringify([project,kind,index]))),
    removeKind: async (project, kind) => {
      const assets = await transact('readonly', (s) => s.index('project').getAll(project));
      await Promise.all(assets.filter(a=>a.kind===kind).map(a => transact('readwrite', (s) => s.delete(a.key))));
    },
    removeProject: async (project) => {
      const assets = await transact('readonly', (s) => s.index('project').getAll(project));
      await Promise.all(assets.map((a) => transact('readwrite', (s) => s.delete(a.key))));
    }
  };
})();
