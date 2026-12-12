// Tema da sala temporária: segue o sistema (quem entra pelo link não tem configuração do app).
(function () {
  var dark = !window.matchMedia || window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function (e) {
      document.documentElement.setAttribute("data-theme", e.matches ? "dark" : "light");
    });
  }
})();
