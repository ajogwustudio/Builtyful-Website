// Builtyful — shared menu and footer year (loaded on every page)
(function () {
    // Footer year
    var year = document.getElementById("year");
    if (year) year.textContent = new Date().getFullYear();

    // Full-screen mobile menu
    var menu = document.getElementById("mobile-menu");
    var openBtn = document.querySelector(".menu-toggle");
    var closeBtn = document.querySelector(".menu-close");
    if (!menu || !openBtn || !closeBtn) return;

    function setMenu(isOpen) {
        menu.hidden = !isOpen;
        document.body.classList.toggle("menu-open", isOpen);
        openBtn.setAttribute("aria-expanded", String(isOpen));
        (isOpen ? closeBtn : openBtn).focus();
    }

    openBtn.addEventListener("click", function () { setMenu(true); });
    closeBtn.addEventListener("click", function () { setMenu(false); });

    menu.querySelectorAll("a").forEach(function (link) {
        link.addEventListener("click", function () {
            menu.hidden = true;
            document.body.classList.remove("menu-open");
        });
    });

    document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && !menu.hidden) setMenu(false);
    });

    // If the window grows past phone size while the menu is open, close it
    window.addEventListener("resize", function () {
        if (window.innerWidth > 640 && !menu.hidden) setMenu(false);
    });
})();
