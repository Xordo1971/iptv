// Hilo aparte para analizar la guía XMLTV sin congelar la interfaz.
importScripts('xmltv.js');
self.onmessage = e => {
  try { self.postMessage(Xmltv.parseXmltv(e.data)); }
  catch (err) { self.postMessage({ error: String((err && err.message) || err) }); }
};
