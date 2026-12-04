// "Copy" buttons on the invoice, and Escape to close the invoice pop-up
document.querySelectorAll("[data-copy]").forEach(function (btn) {
    var label = btn.textContent;
    btn.addEventListener("click", function () {
        var text = btn.getAttribute("data-copy");
        var done = function () {
            btn.textContent = "Copied";
            setTimeout(function () { btn.textContent = label; }, 1800);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done, function () {});
        } else {
            var box = document.createElement("textarea");
            box.value = text;
            document.body.appendChild(box);
            box.select();
            try { document.execCommand("copy"); done(); } catch (e) { /* ignore */ }
            document.body.removeChild(box);
        }
    });
});

var close = document.querySelector(".invoice-close");
if (close) {
    document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") window.location.href = close.getAttribute("href");
    });
}
