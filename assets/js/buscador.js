/* buscador.js — buscar en toda la guía (contrato en work/tareas/buscador.md). Independiente de libro.js:
   se abre con «/» o con cualquier .abre-buscador y avisa del destino con el evento «guia:ir».
   Sin dependencias, red ni almacenamiento. Lo que se escribe solo llega a la página con textContent. */
(function () {
  'use strict';

  var MAXIMO = 60;
  var VACIO = 'Escribe un término en español o en inglés: torniquete, rally point, FOB…';
  var reducido = window.matchMedia('(prefers-reduced-motion: reduce)');
  var tactil = window.matchMedia('(pointer: coarse)');
  var resaltar = window.CSS && CSS.highlights && window.Highlight && window.StaticRange;

  var dialogo = null, campo, estado, lista;
  var bloques = [];
  var resultados = [], activo = 0;
  var buscadas = [];         // palabras a las que responden esos resultados
  var movida = false;        // se ha elegido opción con las flechas
  var abierto = null;        // {nodo, desde} del último resultado elegido
  var marcadas = '';         // palabras que están marcadas en la página
  var pendiente = 0;         // rAF de la búsqueda

  function crear(tag, clase, texto) {
    var e = document.createElement(tag);
    if (clase) e.className = clase;
    if (texto !== undefined) e.textContent = texto;
    return e;
  }

  /* ---------- Normalizar sin cambiar la longitud ---------- */

  var cambios = new Map();

  function letra(c) {
    var n = cambios.get(c);
    if (n !== undefined) return n;
    if (c === '×') n = 'x';
    else if (/[\u2010-\u2015\u2212]/.test(c)) n = '-';
    else if (/\s/.test(c)) n = ' ';
    else {
      n = c.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (n.length !== 1) n = c;
    }
    cambios.set(c, n);
    return n;
  }

  function normalizar(t) {
    var s = '';
    for (var i = 0; i < t.length; i++) s += letra(t[i]);
    return s.replace(/(\d)\.(?=\d)/g, '$1,');
  }

  /* ---------- Índice ---------- */

  function raices() {
    var r = document.querySelectorAll('.libro .pagina:not(.indice) .pagina-contenido');
    return r.length ? r : document.querySelectorAll('article.post-article .markdown');
  }

  function indexar() {
    bloques = [];
    var porElemento = new Map();
    var h2 = null, h3 = null, h4 = null, ultimo = null, salto = false;

    function anadir(nodo) {
      var padre = nodo.parentElement;
      if (padre.closest('[data-clonado], thead, .movil-buscador, .post-back')) return;
      var el = padre.closest('tr') || padre.closest('h2, h3, h4, h5, h6, li, p, pre, blockquote, figcaption');
      if (!el) return;
      var b = porElemento.get(el);
      if (!b) {
        if (!nodo.nodeValue.trim()) return;
        if (el.nodeName === 'H2') { h2 = el; h3 = h4 = null; }
        else if (el.nodeName === 'H3') { h3 = el; h4 = null; }
        else if (el.nodeName === 'H4') h4 = el;
        b = { el: el, texto: '', segmentos: [], celdas: [], celda: null, h2: h2, h3: h3, h4: h4 };
        porElemento.set(el, b);
        bloques.push(b);
      }
      var celda = el.nodeName === 'TR' ? padre.closest('td, th') : null;
      if (celda !== b.celda) {
        if (!celda) return;                   // blancos entre celdas
        if (b.texto) b.texto += ' · ';
        b.celda = celda;
        b.celdas.push({ desde: b.texto.length, hasta: b.texto.length });
      } else if (b.texto && (salto || ultimo !== b)) {
        b.texto += ' ';
      }
      salto = false;
      ultimo = b;
      b.segmentos.push({ nodo: nodo, desde: b.texto.length });
      b.texto += nodo.nodeValue;
      if (celda) b.celdas[b.celdas.length - 1].hasta = b.texto.length;
    }

    Array.prototype.forEach.call(raices(), function (raiz) {
      var paseo = document.createTreeWalker(raiz, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (var n = paseo.nextNode(); n; n = paseo.nextNode()) {
        if (n.nodeType === 3) anadir(n);
        else if (n.nodeName === 'BR') salto = true;
      }
    });

    var titulos = new Map();
    function titulo(h) {
      if (!h) return '';
      var t = titulos.get(h);
      if (t === undefined) titulos.set(h, t = normalizar(h.textContent));
      return t;
    }
    bloques.forEach(function (b) {
      b.norm = normalizar(b.texto);
      b.titulos = titulo(b.h2) + '\n' + titulo(b.h3) + '\n' + titulo(b.h4);
      b.esTitulo = /^H[2-6]$/.test(b.el.nodeName);
      b.glosario = b.el.nodeName === 'TR' && !!b.h2 && b.h2.id === 'glosario';
    });
  }

  /* ---------- Búsqueda ---------- */

  function palabrasDe(valor) {
    var q = normalizar(valor.normalize('NFC')).trim();
    return q.length < 2 ? [] : q.split(' ').filter(function (p, i, a) { return p && a.indexOf(p) === i; });
  }

  var LETRA_O_CIFRA = /[\p{L}\p{N}]/u;

  /* Primera aparición a principio de palabra, o -1. */
  function alPrincipio(texto, palabra) {
    for (var i = texto.indexOf(palabra); i >= 0; i = texto.indexOf(palabra, i + 1)) {
      if (!i || !LETRA_O_CIFRA.test(texto[i - 1])) return i;
    }
    return -1;
  }

  function celdaExacta(b, frase) {
    return b.celdas.some(function (c) {
      var t = b.norm.slice(c.desde, c.hasta).trim();
      return t === frase || t.split('(')[0].trim() === frase;
    });
  }

  function primerAcierto(b, palabras, frase) {
    var i = alPrincipio(b.norm, frase);
    if (i >= 0) return { desde: i, largo: frase.length };
    var mejor = null;
    [alPrincipio, function (t, p) { return t.indexOf(p); }].some(function (buscarEn) {
      palabras.forEach(function (p) {
        var j = buscarEn(b.norm, p);
        if (j >= 0 && (!mejor || j < mejor.desde)) mejor = { desde: j, largo: p.length };
      });
      return mejor;
    });
    return mejor;
  }

  function filtrar(palabras) {
    var frase = palabras.join(' ');
    var grupos = [[], [], [], [], []];
    bloques.forEach(function (b) {
      var propias = 0;
      for (var i = 0; i < palabras.length; i++) {
        if (b.norm.indexOf(palabras[i]) >= 0) propias++;
        else if (b.titulos.indexOf(palabras[i]) < 0) return;
      }
      if (!propias) return;
      var g = b.esTitulo ? 0
        : b.glosario && celdaExacta(b, frase) ? 1
        : alPrincipio(b.norm, frase) >= 0 ? 2
        : palabras.every(function (p) { return alPrincipio(b.norm, p) >= 0 || alPrincipio(b.titulos, p) >= 0; }) ? 3
        : 4;
      grupos[g].push(b);
    });
    return [].concat.apply([], grupos);
  }

  /* Tramos [desde, hasta) de todas las palabras, unidos si se pisan. */
  function tramos(norm, palabras, desde, hasta) {
    var t = [];
    palabras.forEach(function (p) {
      for (var i = norm.indexOf(p, desde); i >= 0 && i + p.length <= hasta; i = norm.indexOf(p, i + p.length)) {
        t.push([i, i + p.length]);
      }
    });
    t.sort(function (a, b) { return a[0] - b[0]; });
    return t.reduce(function (r, x) {
      var u = r[r.length - 1];
      if (u && x[0] <= u[1]) u[1] = Math.max(u[1], x[1]);
      else r.push(x);
      return r;
    }, []);
  }

  /* Posición del texto del bloque → nodo de texto y desplazamiento. `fin`: es el extremo final de un tramo. */
  function punto(b, pos, fin) {
    var s = b.segmentos, i = s.length - 1;
    while (i > 0 && (fin ? s[i].desde >= pos : s[i].desde > pos)) i--;
    var d = pos - s[i].desde, largo = s[i].nodo.length;
    if (d > largo && !fin && s[i + 1]) return { nodo: s[i + 1].nodo, d: 0 };
    return { nodo: s[i].nodo, d: Math.max(0, Math.min(d, largo)) };
  }

  /* ---------- Resultados ---------- */

  function sinParentesis(t) {
    return t.replace(/\s*\([^()]*(\([^()]*\))?[^()]*\)\s*$/, '').trim();
  }

  function donde(b) {
    if (!b.h2) return 'Portada';
    var capitulo = sinParentesis(b.h2.textContent.trim());
    var num = capitulo.match(/^Capítulo (\d+):?\s*(.*)$/);
    var h = b.h4 || b.h3;
    var apartado = h ? sinParentesis(h.textContent.trim()) : num ? num[2] : '';
    var corto = num ? 'Cap. ' + num[1] : capitulo;
    return apartado ? corto + ' · ' + apartado : corto;
  }

  function fragmento(r, palabras) {
    var b = r.bloque, desde = Math.max(0, r.desde - 50);
    if (desde > 0) {
      var e = b.norm.indexOf(' ', desde - 1);
      if (e >= 0 && e < r.desde) desde = e + 1;
      else desde = b.norm.lastIndexOf(' ', r.desde) + 1;
    }
    var hasta = Math.min(b.texto.length, desde + 130);
    if (hasta < b.texto.length) {
      var f = b.norm.lastIndexOf(' ', hasta);
      if (f >= r.desde + r.largo) hasta = f;
    }
    var p = crear('span', 'buscador-trozo', desde > 0 ? '…' : '');
    var i = desde;
    tramos(b.norm, palabras, desde, hasta).forEach(function (t) {
      p.append(b.texto.slice(i, t[0]), crear('mark', '', b.texto.slice(t[0], t[1])));
      i = t[1];
    });
    p.append(b.texto.slice(i, hasta) + (hasta < b.texto.length ? '…' : ''));
    return p;
  }

  function opcion(r, i, palabras, conPagina) {
    var li = crear('li', 'buscador-opcion');
    li.id = 'buscador-op-' + i;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    var linea = crear('span', 'buscador-linea');
    linea.appendChild(crear('span', 'buscador-donde', donde(r.bloque)));
    var pagina = conPagina && r.bloque.el.closest('.pagina[data-pagina]');
    if (pagina) linea.appendChild(crear('span', 'buscador-pagina', 'pág. ' + pagina.dataset.pagina));
    li.append(linea, fragmento(r, palabras));
    return li;
  }

  function activar(i) {
    if (!resultados.length) { campo.removeAttribute('aria-activedescendant'); return; }
    var antes = lista.children[activo];
    if (antes) antes.setAttribute('aria-selected', 'false');
    activo = Math.max(0, Math.min(resultados.length - 1, i));
    lista.children[activo].setAttribute('aria-selected', 'true');
    campo.setAttribute('aria-activedescendant', lista.children[activo].id);
  }

  function buscar() {
    cancelAnimationFrame(pendiente);
    pendiente = 0;
    var t = performance.now();
    var palabras = palabrasDe(campo.value);
    var frase = palabras.join(' ');
    if (marcadas && marcadas !== frase) desmarcar();
    var encontrados = palabras.length ? filtrar(palabras) : [];
    buscadas = palabras;
    resultados = encontrados.slice(0, MAXIMO).map(function (b) {
      var r = primerAcierto(b, palabras, frase);
      var p = punto(b, r.desde, false);
      return { bloque: b, desde: r.desde, largo: r.largo, nodo: p.nodo, d: p.d };
    });
    var conPagina = !document.documentElement.classList.contains('vista-movil');
    var nuevos = document.createDocumentFragment();
    resultados.forEach(function (r, i) { nuevos.appendChild(opcion(r, i, palabras, conPagina)); });
    lista.textContent = '';
    lista.appendChild(nuevos);
    lista.hidden = !resultados.length;
    campo.setAttribute('aria-expanded', String(!!resultados.length));
    var n = encontrados.length;
    estado.textContent = !palabras.length ? VACIO
      : !n ? 'Nada con «' + campo.value.trim() + '». Prueba con menos letras o con el término en inglés.'
      : n > MAXIMO ? MAXIMO + ' de ' + n + ' resultados: añade otra palabra'
      : n + (n === 1 ? ' resultado' : ' resultados');
    activo = 0;
    movida = false;
    activar(0);
    lista.scrollTop = 0;
    dialogo.dataset.ms = (performance.now() - t).toFixed(1);
  }

  /* ---------- Marcas en la página ---------- */

  function desmarcar() {
    marcadas = '';
    if (resaltar) CSS.highlights.delete('busqueda');
  }

  /* Solo en el bloque elegido: con decenas de marcas a la vista, el paso de hoja pierde fluidez en Chromium. */
  function marcar(palabras, b) {
    desmarcar();
    if (!resaltar) return;
    var luz = new Highlight();
    tramos(b.norm, palabras, 0, b.norm.length).forEach(function (t) {
      var a = punto(b, t[0], false), z = punto(b, t[1], true);
      luz.add(new StaticRange({ startContainer: a.nodo, startOffset: a.d, endContainer: z.nodo, endOffset: z.d }));
    });
    CSS.highlights.set('busqueda', luz);
    marcadas = palabras.join(' ');
  }

  /* ---------- Panel ---------- */

  function elegir(i) {
    var r = resultados[i];
    if (!r) return;
    cancelAnimationFrame(pendiente);   // manda la lista que se ve, no lo último que se tecleó
    pendiente = 0;
    activar(i);
    abierto = { nodo: r.nodo, desde: r.desde };
    dialogo.close();           // primero: así el libro puede llevarse el foco a la página
    marcar(buscadas, r.bloque);
    var aviso = new CustomEvent('guia:ir', { detail: r.nodo, cancelable: true });
    if (document.dispatchEvent(aviso)) r.nodo.parentElement.scrollIntoView({ block: 'center' });
  }

  function teclado(e) {
    e.stopPropagation();       // las flechas, Inicio y Fin no pasan hojas
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (pendiente) buscar();
      if (!resultados.length) return;
      movida = true;
      activar(activo + (e.key === 'ArrowDown' ? 1 : -1));
      lista.children[activo].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && e.target === campo) {
      e.preventDefault();
      if (pendiente) buscar();
      // Teclado en pantalla: «buscar» lo esconde y deja ver la lista entera.
      if (tactil.matches && !movida) campo.blur();
      else elegir(activo);
    }
  }

  function construir() {
    dialogo = crear('dialog', 'buscador');
    dialogo.tabIndex = -1;     // un clic en un hueco no saca el teclado del panel
    dialogo.setAttribute('aria-label', 'Buscar en la guía');
    var ficha = crear('div', 'buscador-ficha');
    var cabecera = crear('div', 'buscador-cabecera');
    var rotulo = crear('label', 'buscador-titulo', 'Buscar');
    var cerrar = crear('button', 'buscador-cerrar', 'Cerrar');
    cerrar.type = 'button';
    cabecera.append(rotulo, cerrar);
    campo = crear('input', 'buscador-campo');
    campo.type = 'text';
    campo.id = 'buscador-campo';
    campo.inputMode = 'search';
    campo.enterKeyHint = 'search';
    campo.autocomplete = 'off';
    campo.spellcheck = false;
    campo.setAttribute('autocapitalize', 'off');
    campo.setAttribute('role', 'combobox');
    campo.setAttribute('aria-autocomplete', 'list');
    campo.setAttribute('aria-controls', 'buscador-lista');
    campo.setAttribute('aria-expanded', 'false');
    rotulo.htmlFor = campo.id;
    estado = crear('p', 'buscador-estado');
    estado.setAttribute('aria-live', 'polite');
    lista = crear('ul', 'buscador-lista');
    lista.id = 'buscador-lista';
    lista.setAttribute('role', 'listbox');
    lista.setAttribute('aria-label', 'Resultados');
    lista.tabIndex = -1;
    ficha.append(cabecera, campo, estado, lista);
    dialogo.appendChild(ficha);
    document.body.appendChild(dialogo);

    campo.addEventListener('input', function () {
      if (!campo.value) desmarcar();
      if (!pendiente) pendiente = requestAnimationFrame(buscar);
    });
    cerrar.addEventListener('click', function () { dialogo.close(); });
    dialogo.addEventListener('keydown', teclado);
    // Al arrastrar la lista con el dedo, el teclado en pantalla deja de taparla.
    lista.addEventListener('touchmove', function () { campo.blur(); }, { passive: true });
    lista.addEventListener('mousedown', function (e) {
      if (e.target.closest('.buscador-opcion')) e.preventDefault();   // el foco se queda en el campo
    });
    lista.addEventListener('click', function (e) {
      var li = e.target.closest('.buscador-opcion');
      if (li) elegir(Array.prototype.indexOf.call(lista.children, li));
    });
    // Clic fuera: el que empieza y acaba en el velo.
    var fuera = false;
    function enVelo(e) {
      var r = dialogo.getBoundingClientRect();
      return e.target === dialogo && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
    }
    dialogo.addEventListener('pointerdown', function (e) { fuera = enVelo(e); });
    dialogo.addEventListener('click', function (e) { if (fuera && enVelo(e)) dialogo.close(); });
  }

  function abrir() {
    if (!dialogo) construir();
    if (dialogo.open || typeof dialogo.showModal !== 'function') return;
    indexar();
    dialogo.showModal();
    buscar();
    if (abierto) {
      for (var i = 0; i < resultados.length; i++) {
        if (resultados[i].nodo === abierto.nodo && resultados[i].desde === abierto.desde) {
          activar(i);
          lista.children[i].scrollIntoView({ block: 'nearest' });
          break;
        }
      }
    }
    campo.focus();
    campo.select();
    if (!reducido.matches) {
      dialogo.animate([{ opacity: 0, transform: 'translate3d(0,-10px,0)' }, { opacity: 1, transform: 'translate3d(0,0,0)' }],
        { duration: 160, easing: 'ease-out' });
    }
  }

  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('.abre-buscador')) abrir();
  });

  document.addEventListener('keydown', function (e) {
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || (dialogo && dialogo.open)) return;
    if (e.key === 'Escape') { desmarcar(); return; }
    if (e.key !== '/') return;
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
    if (document.documentElement.classList.contains('movil-cajon-abierto')) return;
    e.preventDefault();
    abrir();
  });
})();
