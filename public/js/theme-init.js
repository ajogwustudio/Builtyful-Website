// Runs first, so the page never flashes the wrong colours.
(function () {
    var theme = "light";
    try {
        var saved = localStorage.getItem("bf-theme");
        if (saved === "dark" || saved === "light") theme = saved;
    } catch (e) { /* storage blocked: stay on light */ }
    document.documentElement.setAttribute("data-theme", theme);
})();
