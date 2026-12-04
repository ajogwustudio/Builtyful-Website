// Light / dark switch (the pill in the menu)
(function () {
    var buttons = document.querySelectorAll("[data-theme-set]");
    if (!buttons.length) return;

    function show(theme) {
        buttons.forEach(function (b) {
            b.setAttribute("aria-pressed", String(b.getAttribute("data-theme-set") === theme));
        });
    }

    show(document.documentElement.getAttribute("data-theme") || "light");

    buttons.forEach(function (b) {
        b.addEventListener("click", function () {
            var theme = b.getAttribute("data-theme-set");
            document.documentElement.setAttribute("data-theme", theme);
            try { localStorage.setItem("bf-theme", theme); } catch (e) { /* ignore */ }
            show(theme);
        });
    });
})();
