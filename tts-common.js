// Small helpers shared by the TTS Library pages.
window.TTS = (function () {
  "use strict";
  function safeGet(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  // An anonymous id so one browser gets one vote per TTS (there are no accounts).
  function voterId() {
    var id = safeGet("ttsVoter");
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) {
      id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
        : "v-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
      safeSet("ttsVoter", id);
    }
    return id;
  }

  function api(path, options) {
    return fetch(path, options).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok) throw new Error(body.error || "Something went wrong.");
        return body;
      });
    });
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function when(created) {
    var d = new Date(String(created).replace(" ", "T") + "Z");   // the database stores UTC
    return isNaN(d) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  return { safeGet: safeGet, safeSet: safeSet, voterId: voterId, api: api, el: el, when: when };
})();
