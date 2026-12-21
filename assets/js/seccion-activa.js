/* seccion-activa.js — resalta en el índice lateral el apartado que se está leyendo.
   Código propio de GuiaBellum (no viene del original). Sin dependencias, sin red: solo añade y quita
   clases y mueve el scroll interno del índice. Se carga con `defer`. */
(function () {
  'use strict';

  // En modo libro no hace nada (libro.js añade la clase después de cargarse este archivo).
  function enLibro() { return document.documentElement.classList.contains('modo-libro'); }
  if (enLibro()) return;

  var toc = document.querySelector('details.guide-toc');
  if (!toc) return;

  // id del título -> enlace del índice
  var enlaces = {};
  toc.querySelectorAll('a[href^="#"]').forEach(function (a) {
    var id = decodeURIComponent(a.getAttribute('href').slice(1));
    if (id) enlaces[id] = a;
  });

  // Títulos del artículo que tienen entrada en el índice, en orden de documento
  var titulos = Array.prototype.filter.call(
    document.querySelectorAll('article h2[id], article h3[id], article h4[id]'),
    function (h) { return Object.prototype.hasOwnProperty.call(enlaces, h.id); }
  );
  if (!titulos.length) return;

  var actual = null;

  // Elemento del índice que hace scroll (el propio índice o su lista)
  function cajaConScroll(el) {
    while (el && el !== document.body) {
      if (el.scrollHeight > el.clientHeight + 1) {
        var oy = getComputedStyle(el).overflowY;
        if (oy === 'auto' || oy === 'scroll') return el;
      }
      if (el === toc) break;
      el = el.parentElement;
    }
    return null;
  }

  function mantenerVisible(a) {
    var caja = cajaConScroll(a.parentElement);
    if (!caja) return;
    var r = a.getBoundingClientRect();
    var c = caja.getBoundingClientRect();
    if (r.top < c.top + 32 || r.bottom > c.bottom - 32) {
      caja.scrollTop += (r.top - c.top) - caja.clientHeight / 3;
    }
  }

  function marcar(id) {
    if (id === actual) return;
    actual = id;
    toc.querySelectorAll('a.toc-activo, a.toc-activo-padre').forEach(function (a) {
      a.classList.remove('toc-activo', 'toc-activo-padre');
      a.removeAttribute('aria-current');
    });
    var a = enlaces[id];
    if (!a) return;
    a.classList.add('toc-activo');
    a.setAttribute('aria-current', 'location');

    // Capítulos que lo contienen: el enlace directo de cada <li> antecesor
    var sub = a.closest('ol.guide-toc-sub');
    while (sub) {
      var li = sub.parentElement;
      var padre = li ? li.querySelector(':scope > a') : null;
      if (padre) padre.classList.add('toc-activo-padre');
      sub = li ? li.parentElement.closest('ol.guide-toc-sub') : null;
    }

    // Si está dentro de un pliegue cerrado, ábrelo
    var pliegue = a.closest('details.guide-toc-fold');
    if (pliegue && !pliegue.open) pliegue.open = true;

    if (toc.open) mantenerVisible(a);
  }

  // El activo es el último título que ya ha pasado por debajo de la parte superior de la pantalla
  function calcular() {
    if (enLibro()) return;
    var margen = (parseInt(getComputedStyle(document.documentElement).scrollPaddingTop, 10) || 40) + 24;
    var elegido = titulos[0];
    for (var i = 0; i < titulos.length; i++) {
      if (titulos[i].getBoundingClientRect().top <= margen) elegido = titulos[i];
      else break;
    }
    marcar(elegido.id);
  }

  var pendiente = false;
  function alHacerScroll() {
    if (pendiente) return;
    pendiente = true;
    requestAnimationFrame(function () { pendiente = false; calcular(); });
  }

  window.addEventListener('scroll', alHacerScroll, { passive: true });
  window.addEventListener('resize', alHacerScroll);
  window.addEventListener('hashchange', alHacerScroll);
  calcular();
})();
