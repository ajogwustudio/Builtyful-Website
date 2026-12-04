// Google Analytics (GA4). Only loaded when GA_MEASUREMENT_ID is set in the server's .env file.
(function () {
    var tag = document.currentScript;
    var id = tag && tag.getAttribute("data-ga-id");
    if (!id) return;

    // Respect visitors who have switched on "Do Not Track" in their browser
    if (navigator.doNotTrack === "1") return;

    window.dataLayer = window.dataLayer || [];
    function gtag() { window.dataLayer.push(arguments); }
    window.gtag = gtag;
    gtag("js", new Date());
    gtag("config", id);

    var s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(id);
    document.head.appendChild(s);
})();
