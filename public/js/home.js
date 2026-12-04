// Builtyful — home page hero slider
(function () {
    // Hero slider
    var slider = document.querySelector(".slider");
    if (!slider) return;

    var slides = Array.prototype.slice.call(slider.querySelectorAll(".slide"));
    var prev = slider.querySelector(".arrow.prev");
    var next = slider.querySelector(".arrow.next");
    var current = 0;
    var timer = null;
    var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Build the dots
    var dotsWrap = document.createElement("div");
    dotsWrap.className = "slider-dots";
    var dots = slides.map(function (slide, i) {
        var dot = document.createElement("button");
        dot.type = "button";
        dot.setAttribute("aria-label", "Go to slide " + (i + 1));
        dot.addEventListener("click", function () {
            goTo(i);
            restart();
        });
        dotsWrap.appendChild(dot);
        return dot;
    });
    slider.appendChild(dotsWrap);

    function goTo(index) {
        current = (index + slides.length) % slides.length;
        slides.forEach(function (slide, i) {
            slide.classList.toggle("is-active", i === current);
            slide.setAttribute("aria-hidden", String(i !== current));
        });
        dots.forEach(function (dot, i) {
            dot.setAttribute("aria-current", String(i === current));
        });
    }

    function start() {
        if (reduceMotion) return;
        stop();
        timer = setInterval(function () {
            goTo(current + 1);
        }, 5000);
    }

    function stop() {
        if (timer) clearInterval(timer);
        timer = null;
    }

    function restart() {
        stop();
        start();
    }

    if (prev) prev.addEventListener("click", function () { goTo(current - 1); restart(); });
    if (next) next.addEventListener("click", function () { goTo(current + 1); restart(); });

    // Pause while someone is hovering or focused inside the slider
    slider.addEventListener("mouseenter", stop);
    slider.addEventListener("mouseleave", start);
    slider.addEventListener("focusin", stop);
    slider.addEventListener("focusout", start);

    // Swipe on touch screens
    var startX = null;
    slider.addEventListener("touchstart", function (e) {
        startX = e.touches[0].clientX;
        stop();
    }, { passive: true });

    slider.addEventListener("touchend", function (e) {
        if (startX === null) return;
        var diff = e.changedTouches[0].clientX - startX;
        if (Math.abs(diff) > 40) goTo(diff < 0 ? current + 1 : current - 1);
        startX = null;
        start();
    });

    goTo(0);
    start();
})();
