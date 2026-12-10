const MESSAGE = "Sua van está chegando! Prepare-se para embarcar.";
const storeReady = new Promise((resolve, reject) => {
  const request = indexedDB.open("localive-push-v1", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("settings");
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function change(fn) {
  const db = await storeReady;
  return new Promise((resolve, reject) => {
    const t = db.transaction("settings", "readwrite"),
      s = t.objectStore("settings");
    let result;
    fn(s, (v) => {
      result = v;
    });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
  });
}
self.addEventListener("install", (e) => e.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("message", (e) => {
  if (!e.source?.url || !e.source.url.startsWith(self.registration.scope))
    return;
  if (e.data?.type === "bind" || e.data?.type === "unbind") {
    e.waitUntil(
      change((s) => {
        if (e.data.type === "bind")
          s.put(
            {
              trip: e.data.persistent ? null : e.data.trip,
              persistent: e.data.persistent === true,
              passenger: e.data.passenger,
              url: e.data.persistent ? self.registration.scope : e.source.url,
            },
            "binding",
          );
        else s.delete("binding");
      }).then(() => e.ports[0]?.postMessage(e.data.persistent ? { persistent: true, test: true } : true)),
    );
  }
});
self.addEventListener("push", (e) =>
  e.waitUntil(
    (async () => {
      const data = e.data?.json();
      if (
        !data ||
        !Number.isFinite(Date.parse(data.at)) ||
        Date.now() - Date.parse(data.at) > 120000
      )
        return;
      const test = data.type === "test" && typeof data.test === "string";
      if (data.type === "test" && !test) return;
      const event = (test ? "test/" + data.test : data.trip) + "/" + data.passenger;
      const dedup = test ? "lastTest" : "last";
      const binding = await change((s, done) => {
        const q = s.get("binding");
        q.onsuccess = () => {
          const b = q.result;
          if (!b || b.passenger !== data.passenger || (test ? !b.persistent : (!b.persistent && b.trip !== data.trip)))
            return;
          const last = s.get(dedup);
          last.onsuccess = () => {
            if (last.result === event) return;
            s.put(event, dedup);
            done(b);
          };
        };
      });
      if (!binding) return;
      try {
        await self.registration.showNotification("LobiDrive", {
          body: test ? "Teste de notificação recebido! Seus avisos estão funcionando." : MESSAGE,
          tag: event,
          vibrate: [220, 100, 220],
          data: { event },
          icon: "./brand/lobidrive-36-192.png",
        });
      } catch (e) {
        await change((s) => s.delete(dedup));
        throw e;
      }
      if (test) return;
      for (const c of await clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      }))
        c.postMessage({
          type: "approach",
          trip: data.trip,
          passenger: data.passenger,
        });
    })(),
  ),
);
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    (async () => {
      const b = await change((s, done) => {
        const q = s.get("binding");
        q.onsuccess = () => done(q.result);
      });
      const url =
        b && (b.persistent ? e.notification.data?.event?.endsWith("/" + b.passenger) : b.trip + "/" + b.passenger === e.notification.data?.event)
          ? b.url
          : self.registration.scope;
      const windows = await clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const tab = windows.find((w) => w.url === url);
      if (tab) await tab.focus();
      else await clients.openWindow(url);
    })(),
  );
});
