// Runs in <head> so the page never flashes the wrong theme. Same contract as
// j4den.com: the 'theme' localStorage key holds 'light' or 'dark', light mode
// is data-theme="light" on <html>, and dark is the default with no attribute.
// Dark is gray, or black with data-shade="black" (the 'shade' key).
(function () {
  try {
    var saved = localStorage.getItem('theme');
    if (saved === 'light') document.documentElement.setAttribute('data-theme', 'light');
    if (localStorage.getItem('shade') === 'black') document.documentElement.setAttribute('data-shade', 'black');
  } catch (e) {
    /* private windows refuse localStorage; dark is still the right default */
  }
})();
