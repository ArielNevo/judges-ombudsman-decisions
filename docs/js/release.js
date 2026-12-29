/* Pages caches index.html for ~10 minutes and it cannot carry a version in its own URL.
   Ask the server (no cache) which release is live; if this page is older, reload it under a fresh URL.
   The release of this page is the one in this script's own address. */
(function () {
  var REL = (document.currentScript.src.match(/v=(\d+)/) || [])[1];
  fetch("version.json?t=" + Date.now(), {cache: "no-store"}).then(function (r) { return r.ok ? r.json() : null; }).then(function (v) {
    if (!v || !REL || v.rel === REL) return;
    var u = new URL(location.href); if (u.searchParams.get("rel") === v.rel) return;
    u.searchParams.set("rel", v.rel); location.replace(u.toString());
  }).catch(function () {});
})();
