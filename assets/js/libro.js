/* libro.js — la guía como libro a doble página con paso de hoja (contrato en work/tareas/dossier.md).
   Código propio de GuiaBellum. Sin dependencias ni red. Se carga con `defer`. */
(function () {
  'use strict';

  var raiz = document.documentElement;
  var articulo = document.querySelector('article.post-article');
  if (!articulo || !window.ResizeObserver || !document.fonts) return;
  var markdown = articulo.querySelector('.markdown');
  if (!markdown) return;
  var indiceOriginal = document.querySelector('details.guide-toc');
  var reducido = window.matchMedia('(prefers-reduced-motion: reduce)');

  var libro = null, escena = null, hojas = [], paginas = [], separadores = [];
  var doble = false, ancho = 0, alto = 0;
  var actual = 0;            // vista doble: hojas pasadas; simple: índice de página
  var deshacer = [];         // acciones para devolver el artículo a su estado original
  var movidos = new Set();
  var fin = null;            // móvil: cierra el paso de hoja en curso
  var vuelos = new Map();    // libro: hojas en el aire, índice -> vuelo
  var saltadas = new Set();  // libro: hojas intermedias de un salto largo, escondidas mientras dura
  var bucle = 0;             // rAF que ordena las hojas en el aire
  var arrastre = null;       // gesto de puntero en curso sobre la escena
  var tragarClic = false;    // el clic que sigue a un arrastre no cuenta
  var porEnfocar = null;     // página que recibe el foco cuando aterrice la hoja
  var fino = window.matchMedia('(pointer: fine)');
  var destino = '';          // último id abierto por enlace o URL

  function crear(tag, clase, texto) {
    var e = document.createElement(tag);
    if (clase) e.className = clase;
    if (texto !== undefined) e.textContent = texto;
    return e;
  }

  /* ---------- Cambios reversibles sobre el artículo ---------- */

  function mover(nodo, destino) {
    if (!movidos.has(nodo) && nodo.parentNode) {
      movidos.add(nodo);
      var padre = nodo.parentNode, siguiente = nodo.nextSibling;
      deshacer.push(function () { padre.insertBefore(nodo, siguiente); });
    }
    destino.appendChild(nodo);
  }

  function quitarId(el) {
    var id = el.id;
    el.removeAttribute('id');
    deshacer.push(function () { el.id = id; });
  }

  function restaurar() {
    cancelAnimationFrame(bucle);
    vuelos.forEach(function (v) { v.anims.forEach(function (a) { a.cancel(); }); });
    vuelos.clear(); saltadas.clear();
    bucle = 0; arrastre = null; porEnfocar = null;
    for (var i = deshacer.length - 1; i >= 0; i--) deshacer[i]();
    deshacer = [];
    movidos = new Set();
    if (libro) libro.remove();
    libro = escena = m = null;
    raiz.classList.remove('vista-movil', 'movil-cajon-abierto');
    hojas = []; paginas = []; separadores = [];
    fin = null;
  }

  /* ---------- Átomos: los trozos que no se parten entre páginas ---------- */

  function caja(nodo) {
    if (nodo.nodeType === 1) return nodo.getBoundingClientRect();
    var r = document.createRange();
    r.selectNodeContents(nodo);
    return r.getBoundingClientRect();
  }

  function atomo(nodo, envolturas, grupo) {
    var r = caja(nodo);
    var st = nodo.nodeType === 1 && nodo.nodeName !== 'TR' ? getComputedStyle(nodo) : null;
    return { mt: st ? Math.max(0, parseFloat(st.marginTop) || 0) : 0, mb: st ? Math.max(0, parseFloat(st.marginBottom) || 0) : 0, nodo: nodo, env: envolturas, grupo: grupo, top: r.top, bottom: r.bottom, cab: 0,
             h2: nodo.nodeName === 'H2', titulo: /^H[1-6]$/.test(nodo.nodeName) };
  }

  function margen(el, lado) { return Math.max(0, parseFloat(getComputedStyle(el)[lado]) || 0); }

  function recoger(nodo, env, grupo, salida) {
    if (nodo.nodeType === 3) {
      if (nodo.textContent.trim()) salida.push(atomo(nodo, env, grupo));
      return;
    }
    if (nodo.nodeType !== 1) return;
    var t = nodo.nodeName;
    if (t === 'UL' || t === 'OL') {
      var mtLista = margen(nodo, 'marginTop'), mbLista = margen(nodo, 'marginBottom'), desde = salida.length;
      Array.prototype.forEach.call(nodo.children, function (li, i) {
        var dentro = env.concat({ el: nodo, indice: i });
        var r = li.getBoundingClientRect();
        if (r.height > alto * 0.45 && li.querySelector(':scope > ul, :scope > ol')) {
          Array.prototype.slice.call(li.childNodes).forEach(function (h) {
            recoger(h, dentro.concat({ el: li }), grupo, salida);
          });
        } else {
          salida.push(atomo(li, dentro, grupo));
        }
      });
      // La lista (o su continuación) pone sus márgenes en cualquier página donde caiga un trozo.
      for (var j = desde; j < salida.length; j++) {
        salida[j].mt += mtLista;
        salida[j].mb += mbLista;
      }
      return;
    }
    if (t === 'TABLE' && nodo.tBodies.length) {
      var rt = nodo.getBoundingClientRect();
      var cab = nodo.tHead ? nodo.tHead.getBoundingClientRect().height : 0;
      var primera = true;
      var mtTabla = margen(nodo, 'marginTop'), mbTabla = margen(nodo, 'marginBottom');
      Array.prototype.forEach.call(nodo.tBodies, function (cuerpo) {
        Array.prototype.forEach.call(cuerpo.rows, function (tr) {
          var a = atomo(tr, env.concat({ el: nodo, tabla: true }, { el: cuerpo }), grupo);
          a.primeraFila = primera;
          a.cab = primera ? a.top - rt.top : cab;
          a.mt += mtTabla;
          a.mb += mbTabla;
          primera = false;
          salida.push(a);
        });
      });
      if (!primera) return;
    }
    salida.push(atomo(nodo, env, grupo));
  }

  /* Anchos de columna de cada tabla, para que los trozos midan igual que la tabla entera. */
  function anchosDeColumna(tabla) {
    var mejor = null;
    for (var i = 0; i < tabla.rows.length && i < 4; i++) {
      if (!mejor || tabla.rows[i].cells.length > mejor.cells.length) mejor = tabla.rows[i];
    }
    if (!mejor) return null;
    var total = tabla.getBoundingClientRect().width || 1;
    return Array.prototype.map.call(mejor.cells, function (c) {
      return { n: c.colSpan, pct: 100 * c.getBoundingClientRect().width / total / c.colSpan };
    });
  }

  /* ---------- Construcción de páginas ---------- */

  function nuevaPagina(clase) {
    var p = crear('div', 'pagina' + (clase ? ' ' + clase : ''));
    var c = crear('div', 'pagina-contenido markdown');
    var pie = crear('div', 'pagina-pie');
    pie.appendChild(crear('span', 'pagina-numero', '000'));
    p.append(c, pie);
    p.tabIndex = -1;
    return p;
  }

  function envoltura(info, a, columnas) {
    var el = info.el;
    var s = el.cloneNode(false);
    var primero = info.tabla ? a.primeraFila : (a.nodo === el.firstAtomo);
    if (el.idOriginal) {
      if (primero) s.id = el.idOriginal; else s.removeAttribute('id');
    }
    if (el.nodeName === 'OL' && info.indice !== undefined) s.start = (el.inicio || 1) + info.indice;
    if (el.nodeName === 'LI' && !primero) s.classList.add('continuacion');
    if (info.tabla) {
      var cols = columnas.get(el);
      if (cols) {
        var grupo = crear('colgroup');
        cols.forEach(function (c) {
          var col = crear('col');
          col.span = c.n;
          col.style.width = c.pct.toFixed(3) + '%';
          grupo.appendChild(col);
        });
        s.appendChild(grupo);
        s.style.tableLayout = 'fixed';
      }
      var thead = el.theadOriginal;
      if (thead) {
        if (a.primeraFila) {
          mover(thead, s);
        } else {
          var copia = thead.cloneNode(true);
          copia.setAttribute('data-clonado', '');
          copia.removeAttribute('id');
          copia.querySelectorAll('[id]').forEach(function (e) { e.removeAttribute('id'); });
          s.appendChild(copia);
        }
      }
    }
    return s;
  }

  function pintar(pag, columnas) {
    var c = pag.el.querySelector('.pagina-contenido');
    var abiertas = [];   // [{el, shell}]
    var nuevos = document.createDocumentFragment();
    pag.atomos.forEach(function (a) {
      var i = 0;
      while (i < a.env.length && i < abiertas.length && abiertas[i].el === a.env[i].el) i++;
      abiertas.length = i;
      for (; i < a.env.length; i++) {
        var s = envoltura(a.env[i], a, columnas);
        (i ? abiertas[i - 1].shell : nuevos).appendChild(s);
        abiertas.push({ el: a.env[i].el, shell: s });
      }
      mover(a.nodo, abiertas.length ? abiertas[abiertas.length - 1].shell : nuevos);
    });
    c.textContent = '';
    c.appendChild(nuevos);
  }

  function repartir(atomos) {
    var res = [], pag = null, inicio = 0;
    function abrir(a) {
      pag = { atomos: [], grupo: a.grupo };
      res.push(pag);
      inicio = a.top - a.cab - a.mt;
    }
    atomos.forEach(function (a) {
      if (!pag || a.grupo !== pag.grupo || (a.h2 && pag.atomos.length)) abrir(a);
      else if (a.grupo !== 'portada' && a.bottom + a.mb - inicio > alto - 5 && pag.atomos.length) {
        // Un título no se queda solo al pie de la página.
        var arrastre = [];
        while (pag.atomos.length > 1 && pag.atomos[pag.atomos.length - 1].titulo) arrastre.unshift(pag.atomos.pop());
        abrir(arrastre[0] || a);
        pag.atomos.push.apply(pag.atomos, arrastre);
      }
      pag.atomos.push(a);
    });
    return res;
  }

  function textoCapitulo(h) {
    return h.textContent.replace(/\s*\([^()]*(\([^()]*\))?[^()]*\)\s*$/, '').trim();
  }

  function capituloCorto(h) {
    var t = textoCapitulo(h);
    var num = t.match(/^Capítulo (\d+)/);
    return num ? 'Cap. ' + num[1] : t;
  }

  /* Entradas del índice como lista plana (copias: el índice original se queda donde está). */
  function atomosDeIndice(sonda) {
    if (!indiceOriginal) return [];
    var lista = crear('ol', 'indice-lista');
    var resumen = indiceOriginal.querySelector('summary');
    var titulo = crear('p', 'indice-titulo', resumen ? resumen.textContent.trim() : 'Contenido');
    indiceOriginal.querySelectorAll('a[href^="#"]').forEach(function (a) {
      var nivel = 0;
      for (var e = a.parentElement; e && e !== indiceOriginal; e = e.parentElement) if (e.nodeName === 'OL') nivel++;
      var li = crear('li', 'nivel-' + Math.min(nivel, 3));
      var enlace = crear('a', '', a.textContent.trim());
      enlace.setAttribute('href', a.getAttribute('href'));
      li.append(enlace, crear('span', 'indice-num', '000'));
      lista.appendChild(li);
    });
    sonda.append(titulo, lista);
    var salida = [atomo(titulo, [], 'indice')];
    salida[0].titulo = true;
    recoger(lista, [], 'indice', salida);
    return salida;
  }

  function construir() {
    doble = modoActual() === 'doble';
    libro = crear('div', 'libro');
    libro.dataset.vista = doble ? 'doble' : 'simple';
    escena = crear('div', 'libro-escena');
    var nav = crear('nav', 'libro-separadores');
    nav.setAttribute('aria-label', 'Capítulos');
    var controles = crear('div', 'libro-controles');
    var antes = crear('button', 'libro-anterior', '←');
    var despues = crear('button', 'libro-siguiente', '→');
    var indicador = crear('span', 'libro-indicador');
    antes.type = despues.type = 'button';
    antes.setAttribute('aria-label', 'Página anterior');
    despues.setAttribute('aria-label', 'Página siguiente');
    indicador.setAttribute('aria-live', 'polite');
    var lupa = crear('button', 'abre-buscador', 'Buscar');   // lo atiende buscador.js
    lupa.type = 'button';
    if (fino.matches) {
      var pista = crear('kbd', '', '/');
      pista.setAttribute('aria-hidden', 'true');
      lupa.appendChild(pista);
    }
    controles.append(antes, indicador, despues, lupa);
    antes.addEventListener('click', function () { paso(-1); });
    despues.addEventListener('click', function () { paso(1); });
    if (doble) libro.append(escena, nav, controles);
    else libro.append(nav, escena, controles);

    raiz.classList.add('modo-libro');
    document.querySelector('.main').after(libro);
    window.scrollTo(0, 0);

    // Tamaño de página: que el libro entero quepa en la ventana.
    var arriba = libro.getBoundingClientRect().top;
    var reserva = doble ? 104 : 164;   // controles, márgenes y aviso inferior
    alto = Math.round(Math.max(420, Math.min(1100, window.innerHeight - arriba - reserva)));
    var disponible = raiz.clientWidth;
    ancho = Math.round(doble
      ? Math.min((disponible - 200) / 2, alto * 0.78)
      : Math.min(disponible - 24, alto * 0.8));
    libro.style.setProperty('--pagina-ancho', ancho + 'px');
    libro.style.setProperty('--pagina-alto', alto + 'px');

    // Sonda con la misma jerarquía que una página real, para que se apliquen los mismos estilos.
    var hojaS = crear('div', 'hoja'), caraS = crear('div', 'cara anverso'), pagS = nuevaPagina('midiendo inicio-capitulo');
    caraS.appendChild(pagS);
    hojaS.appendChild(caraS);
    escena.appendChild(hojaS);
    var sonda = pagS.querySelector('.pagina-contenido');
    var vacia = nuevaPagina('');
    caraS.appendChild(vacia);
    var altoUtil = vacia.querySelector('.pagina-contenido').clientHeight;
    vacia.remove();

    articulo.querySelectorAll('details:not([open])').forEach(function (d) {
      d.open = true;
      deshacer.push(function () { d.open = false; });
    });

    var bloques = [];
    var seccion = 'portada';
    var previos = Array.prototype.filter.call(articulo.children, function (e) { return e !== markdown; });
    var despuesDe = previos.filter(function (e) { return markdown.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING; });
    previos.filter(function (e) { return despuesDe.indexOf(e) < 0; }).forEach(function (e) { bloques.push([e, 'portada']); });
    Array.prototype.forEach.call(markdown.children, function (e) {
      if (e.nodeName === 'H2') seccion = 'texto';
      bloques.push([e, seccion]);
    });
    despuesDe.forEach(function (e) { bloques.push([e, 'contraportada']); });
    bloques.forEach(function (b) { mover(b[0], sonda); });

    var alturaPagina = alto;
    alto = altoUtil;
    var atomosIndice = atomosDeIndice(sonda);
    var atomos = [];
    bloques.forEach(function (b) { recoger(b[0], [], b[1], atomos); });

    // Orden: portada, índice, texto, contraportada.
    var corte = 0;
    while (corte < atomos.length && atomos[corte].grupo === 'portada') corte++;
    var todos = atomos.slice(0, corte).concat(atomosIndice, atomos.slice(corte));

    var columnas = new Map();
    todos.forEach(function (a) {
      a.env.forEach(function (info, n) {
        var el = info.el;
        if (el.preparado) return;
        el.preparado = true;
        el.firstAtomo = a.nodo;
        el.inicio = el.nodeName === 'OL' ? el.start : 1;
        if (info.tabla) {
          columnas.set(el, anchosDeColumna(el));
          el.theadOriginal = el.tHead;
        }
        a.env[n] = info;
      });
    });
    todos.forEach(function (a) {
      a.env.forEach(function (info) {
        if (info.el.id) { info.el.idOriginal = info.el.id; quitarId(info.el); }
      });
    });
    var preparados = new Set();
    todos.forEach(function (a) { a.env.forEach(function (i) { preparados.add(i.el); }); });
    deshacer.push(function () {
      preparados.forEach(function (el) {
        delete el.preparado; delete el.firstAtomo; delete el.inicio; delete el.idOriginal; delete el.theadOriginal;
      });
    });

    paginas = repartir(todos);
    alto = alturaPagina;

    // Cabecera de capítulo y clases antes de medir, porque dossier.css puede cambiar la altura con ellas.
    var cap = '';
    paginas.forEach(function (p) {
      p.atomos.forEach(function (a) { if (a.h2) cap = capituloCorto(a.nodo); });
      p.cap = p.grupo === 'texto' ? cap : '';
    });
    function vestir(p) {
      p.el = nuevaPagina(p.grupo === 'texto' ? '' : p.grupo);
      if (p.cap) p.el.dataset.capitulo = p.cap;
      if (p.atomos.length && p.atomos[0].h2) p.el.classList.add('inicio-capitulo');
    }

    // Todas las páginas al DOM, y corrección de las que aún desbordan.
    var montaje = crear('div', 'hoja');
    var caraM = crear('div', 'cara anverso');
    montaje.appendChild(caraM);
    paginas.forEach(function (p) {
      vestir(p);
      pintar(p, columnas);
    });
    escena.appendChild(montaje);
    hojaS.remove();

    for (var i = 0; i < paginas.length; i++) {
      var p = paginas[i];
      // De una en una: cada medida solo recalcula esa página.
      caraM.textContent = '';
      p.el.dataset.pagina = i + 1;
      caraM.appendChild(p.el);
      var c = p.el.querySelector('.pagina-contenido');
      var tocada = false;
      // En la portada se encoge la foto antes que pasar texto a otra hoja.
      var foto = p.grupo === 'portada' && c.querySelector('img');
      if (foto && c.scrollHeight > c.clientHeight + 1) {
        foto.style.maxHeight = Math.max(80, foto.offsetHeight - (c.scrollHeight - c.clientHeight) - 4) + 'px';
        deshacer.push(function (img) { return function () { img.removeAttribute('style'); }; }(foto));
      }
      while (c.scrollHeight > c.clientHeight + 1 && p.atomos.length > 1) {
        var sig = paginas[i + 1];
        if (!sig || sig.grupo !== p.grupo || sig.atomos[0].h2) {
          sig = { atomos: [], grupo: p.grupo, cap: p.cap };
          vestir(sig);
          paginas.splice(i + 1, 0, sig);
        }
        sig.atomos.unshift(p.atomos.pop());
        while (p.atomos.length > 1 && p.atomos[p.atomos.length - 1].titulo) sig.atomos.unshift(p.atomos.pop());
        pintar(p, columnas);
        sig.sucia = true;
        tocada = true;
      }
      if (tocada && paginas[i + 1].sucia) pintar(paginas[i + 1], columnas);
            if (c.scrollHeight > c.clientHeight + 1) {
        c.classList.add('desborda');
        c.tabIndex = 0;
      }
    }

    // Clases, números, separadores e índice.
    var capitulo = '';
    paginas.forEach(function (p, n) {
      p.atomos.forEach(function (a) {
        if (!a.h2) return;
        capitulo = textoCapitulo(a.nodo);
        var sep = crear('a', 'separador');
        var num = capitulo.match(/^Capítulo (\d+)/);
        sep.textContent = num ? num[1] : capitulo.slice(0, 3).toUpperCase();
        sep.setAttribute('href', '#' + a.nodo.id);
        sep.dataset.capitulo = num ? capitulo.replace(/^Capítulo \d+:\s*/, '') : capitulo;
        sep.title = capitulo;
        sep.setAttribute('aria-label', capitulo);
        nav.appendChild(sep);
        separadores.push({ el: sep, pagina: n });
      });
      p.el.dataset.pagina = n + 1;
      p.el.querySelector('.pagina-numero').textContent = n + 1;
    });

    var porHoja = doble ? 2 : 1;
    for (var h = 0; h * porHoja < paginas.length; h++) {
      var hoja = crear('div', 'hoja');
      hoja.dataset.hoja = h;
      var anverso = crear('div', 'cara anverso'), reverso = crear('div', 'cara reverso');
      anverso.appendChild(paginas[h * porHoja].el);
      if (doble && paginas[h * 2 + 1]) reverso.appendChild(paginas[h * 2 + 1].el);
      else reverso.appendChild(crear('div', 'pagina'));
      anverso.appendChild(crear('div', 'hoja-sombra'));
      reverso.appendChild(crear('div', 'hoja-sombra'));
      hoja.append(anverso, reverso);
      hojas.push(hoja);
      escena.appendChild(hoja);
    }
    montaje.remove();
    if (fino.matches) escena.append(crear('div', 'libro-esquina der'), crear('div', 'libro-esquina izq'));
    gestosLibro();

    var enlaces = libro.querySelectorAll('.indice-lista a');
    Array.prototype.forEach.call(enlaces, function (a) {
      var n = paginaDeId(a.getAttribute('href').slice(1));
      a.nextElementSibling.textContent = n < 0 ? '' : n + 1;
    });
  }

  /* ---------- Navegación ---------- */

  function paginaDeId(id) {
    var el = id && document.getElementById(id);
    var p = el && el.closest('.pagina');
    return p && libro.contains(p) ? Number(p.dataset.pagina) - 1 : -1;
  }

  function vistaDe(pagina) { return doble ? Math.ceil(pagina / 2) : pagina; }
  function ultima() { return vistaDe(paginas.length - 1); }

  function visibles(k) {
    var lista = doble ? [2 * k - 1, 2 * k] : [k];
    return lista.filter(function (n) { return n >= 0 && n < paginas.length; });
  }

  /* ---------- Hojas: reposo y vuelo ----------
     Posición de una hoja: a = 0 (a la derecha) … 1 (pasada, a la izquierda). Solo se animan transform y opacity. */

  var MUELLE = 6.5;          // rigidez del muelle con amortiguación crítica (sin rebote en el lomo)

  function acotar(v, min, max) { return Math.max(min, Math.min(max, v)); }

  /* Fracción recorrida en el instante t (0…1) saliendo con velocidad v0. */
  function muelle(t, v0) {
    function f(x) { return 1 - (1 + (MUELLE - v0) * x) * Math.exp(-MUELLE * x); }
    return f(t) / f(1);
  }

  /* Muestrea el muelle para que el navegador lo anime solo, sin JavaScript por fotograma. */
  function fotogramas(a0, a1, v0, estilo) {
    var lista = [];
    for (var n = 0; n <= 24; n++) {
      var f = estilo(a0 + (a1 - a0) * muelle(n / 24, v0));
      f.offset = n / 24;
      lista.push(f);
    }
    return lista;
  }

  /* Dónde se ve el borde de una hoja girada, medido desde el lomo. `fuga` es la distancia del lomo al punto
     de fuga (libro.css): cero a doble página, media hoja cuando el lomo está en el canto. */
  function borde(w, angulo, perspectiva, fuga) {
    return fuga + (w * Math.cos(angulo) - fuga) * perspectiva / (perspectiva - w * Math.sin(angulo));
  }

  function proyectada(x, angulo, fuerza) {
    var s = Math.sin(angulo);
    return { transform: 'translate3d(' + x.toFixed(1) + 'px,0,0) scaleX(' + ((x < 0 ? -1 : 1) * Math.max(0.02, s)).toFixed(3) + ')',
             opacity: acotar(s * fuerza, 0, 1) };
  }

  function estilosDeHoja(peso) {
    return [
      function (a) { return { transform: 'rotateY(' + (-180 * a).toFixed(2) + 'deg)' }; },
      function (a) { return { opacity: acotar(Math.sin(Math.PI * a) * peso, 0, 1) }; },
      function (a) { return proyectada(borde(ancho, Math.PI * a, 2600, doble ? 0 : ancho / 2), Math.PI * a, peso); }
    ];
  }

  function nuevoVuelo(i) {
    var h = hojas[i];
    var proyeccion = crear('div', 'libro-proyeccion');
    escena.appendChild(proyeccion);
    h.hidden = false;
    h.classList.add('girando');
    var v = { i: i, hoja: h, proyeccion: proyeccion, sombras: h.querySelectorAll('.hoja-sombra'),
              estilos: estilosDeHoja(i === 0 ? 1.35 : 0.9), a: h.classList.contains('pasada') ? 1 : 0,
              meta: 0, anims: [], lado: null };
    vuelos.set(i, v);
    return v;
  }

  function posicion(v) {
    if (!v.anims.length) return v.a;
    var t = acotar(((v.anims[0].currentTime || 0) - v.retardo) / v.dur, 0, 1);
    return v.desde + (v.meta - v.desde) * muelle(t, v.v0);
  }

  /* La que está a la derecha tapa a las de número mayor; a la izquierda, al revés. */
  function ordenar(v, a) {
    // Con una sola hoja en el aire no hay a quién tapar: cambiar el z-index solo obligaría a repintar.
    if (vuelos.size < 2 && v.lado !== null) return;
    var lado = a < 0.5 ? 0 : 1;
    if (lado === v.lado) return;
    v.lado = lado;
    v.hoja.style.zIndex = 10000 + (lado ? v.i : hojas.length - v.i);
  }

  function vigilar() {
    bucle = 0;
    var vivos = false;
    vuelos.forEach(function (v) {
      if (!v.anims.length) return;
      vivos = true;
      ordenar(v, posicion(v));
    });
    if (vivos) bucle = requestAnimationFrame(vigilar);
  }

  /* Sigue a la mano: escribe la posición directamente. */
  function colocar(v, a) {
    v.a = a;
    var partes = v.estilos.map(function (f) { return f(a); });
    v.hoja.style.transform = partes[0].transform;
    Array.prototype.forEach.call(v.sombras, function (s) { s.style.opacity = partes[1].opacity; });
    v.proyeccion.style.transform = partes[2].transform;
    v.proyeccion.style.opacity = partes[2].opacity;
    ordenar(v, a);
  }

  /* Lleva la hoja i a `meta` desde donde esté (en reposo, en la mano o en pleno vuelo). */
  function lanzar(i, meta, o) {
    var v = vuelos.get(i) || nuevoVuelo(i);
    var a = posicion(v);
    v.anims.forEach(function (x) { x.cancel(); });
    var falta = Math.abs(meta - a);
    var lleno = o.dur || (i === 0 ? 860 : 640);
    v.desde = a;
    v.meta = meta;
    v.retardo = o.retardo || 0;
    v.dur = o.proporcional ? Math.round(150 + (lleno - 150) * falta) : lleno;
    // Velocidad de la mano, en recorridos por duración; nunca más de lo que el muelle absorbe sin rebotar.
    v.v0 = falta > 0.01 ? acotar((o.velocidad || 0) * (meta > a ? 1 : -1) * v.dur / falta, 0, MUELLE) : 0;
    v.a = a;
    v.hoja.classList.toggle('pasada', meta === 1);
    var tiempo = { duration: v.dur, delay: v.retardo, fill: 'both' };
    var objetivos = [[v.hoja, 0], [v.proyeccion, 2]];
    Array.prototype.forEach.call(v.sombras, function (s) { objetivos.push([s, 1]); });
    v.anims = objetivos.map(function (par) {
      return par[0].animate(fotogramas(a, meta, v.v0, v.estilos[par[1]]), tiempo);
    });
    v.hoja.style.transform = v.proyeccion.style.transform = v.proyeccion.style.opacity = '';
    Array.prototype.forEach.call(v.sombras, function (s) { s.style.opacity = ''; });
    ordenar(v, a);
    var principal = v.anims[0];
    principal.onfinish = function () { if (vuelos.get(i) === v && v.anims[0] === principal) aterrizar(v); };
    if (!bucle) bucle = requestAnimationFrame(vigilar);
  }

  function retirar(v) {
    vuelos.delete(v.i);
    v.hoja.classList.toggle('pasada', v.i < actual);
    v.anims.forEach(function (x) { x.cancel(); });
    v.anims = [];
    v.hoja.style.transform = '';
    Array.prototype.forEach.call(v.sombras, function (s) { s.style.opacity = ''; });
    v.hoja.classList.remove('girando');
    v.proyeccion.remove();
    if (!vuelos.size) saltadas.clear();
  }

  function aterrizar(v) {
    retirar(v);
    asentar(actual);
  }

  /* Termina de golpe todo lo que esté en marcha (antes de repaginar). */
  function rematar() {
    arrastre = null;
    if (fin) fin();
    if (!vuelos.size) return;
    Array.from(vuelos.values()).forEach(retirar);
    asentar(actual);
  }

  /* Deja en su sitio las hojas que no vuelan para la vista k y esconde las lejanas. */
  function asentar(k) {
    var bajo = k, alto = k;
    vuelos.forEach(function (v, i) { bajo = Math.min(bajo, i); alto = Math.max(alto, i); });
    saltadas.delete(k - 1);
    saltadas.delete(k);
    hojas.forEach(function (h, i) {
      if (vuelos.has(i)) { h.hidden = false; return; }
      var pasada = i < k;
      h.classList.toggle('pasada', pasada);
      h.classList.remove('girando');
      // En pleno giro solo se enseña lo que hay justo debajo: lo demás espera, para no repintar al arrancar.
      if (saltadas.has(i) || i < bajo - 2 || i > alto + 1) h.hidden = true;
      else if (!vuelos.size || (i >= bajo - 1 && i <= alto)) h.hidden = false;
      h.style.zIndex = pasada ? i + 1 : hojas.length - i;
    });
    if (vuelos.size) return;
    var ver = visibles(k);
    paginas.forEach(function (p, n) { p.el.inert = ver.indexOf(n) < 0; });
    if (porEnfocar) porEnfocar.focus({ preventScroll: true });
    porEnfocar = null;
  }

  /* ¿Hay una letra justo bajo el puntero? Ahí el ratón selecciona, no pasa la hoja. */
  function sobreTexto(x, y) {
    if (!document.caretPositionFromPoint && !document.caretRangeFromPoint) return false;
    var p = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : document.caretRangeFromPoint(x, y);
    var nodo = p && (p.offsetNode || p.startContainer);
    if (!nodo || nodo.nodeType !== 3) return false;
    var r = document.createRange();
    r.selectNodeContents(nodo);
    return Array.prototype.some.call(r.getClientRects(), function (c) {
      return x >= c.left && x <= c.right && y >= c.top && y <= c.bottom;
    });
  }

  function enSeleccion(x, y) {
    var s = window.getSelection();
    if (s.isCollapsed) return false;
    return Array.prototype.some.call(s.getRangeAt(0).getClientRects(), function (c) {
      return x >= c.left && x <= c.right && y >= c.top && y <= c.bottom;
    });
  }

  /* Arrastrar la hoja con el ratón o el dedo. */
  function gestosLibro() {
    var esc = escena;
    esc.addEventListener('pointerdown', function (e) {
      tragarClic = false;
      if (e.button || e.isPrimary === false || arrastre) return;
      if (e.target.closest('a, button, summary, input') || enSeleccion(e.clientX, e.clientY)) return;
      var raton = e.pointerType === 'mouse';
      if (raton && !e.target.closest('.libro-esquina') && sobreTexto(e.clientX, e.clientY)) return;
      var r = esc.getBoundingClientRect();
      arrastre = { id: e.pointerId, raton: raton, x0: e.clientX, y0: e.clientY, activo: false,
                   lomo: doble ? r.left + r.width / 2 : r.left, muestras: [] };
    });
    esc.addEventListener('selectstart', function (e) { if (arrastre) e.preventDefault(); });
    esc.addEventListener('dragstart', function (e) { if (arrastre) e.preventDefault(); });

    function agarrar(e, dx) {
      var g = arrastre;
      var d = dx < 0 ? 1 : -1;
      var medio = doble ? g.lomo : g.lomo + ancho / 2;
      // Solo desde la mitad que corresponde; un dedo en la otra sigue contando como deslizamiento rápido.
      var vale = d > 0 ? g.x0 >= medio && actual < ultima() : g.x0 < medio && actual > 0;
      g.activo = true;
      g.d = d;
      try { esc.setPointerCapture(g.id); } catch (err) { /* puntero ya suelto */ }
      if (!vale || reducido.matches) return;
      var i = d > 0 ? actual : actual - 1;
      if (vuelos.has(i)) aterrizar(vuelos.get(i));
      vuelos.forEach(acelerar);
      g.v = nuevoVuelo(i);
      g.radio = Math.max(ancho * 0.3, Math.abs(g.x0 - g.lomo));
      g.x = e.clientX;
      asentar(actual);
      if (hojas[i + 1]) hojas[i + 1].hidden = false;   // lo que queda a la vista debajo
      colocar(g.v, g.v.a);
    }

    function segun(g) {
      // Doble: el punto agarrado sigue al puntero. Simple: el lomo está en el borde, así que recorrido lineal.
      if (doble) return Math.acos(acotar((g.x - g.lomo) / g.radio, -1, 1)) / Math.PI;
      return acotar((g.d > 0 ? 0 : 1) + (g.x0 - g.x) / (ancho * 0.9), 0, 1);
    }

    esc.addEventListener('pointermove', function (e) {
      var g = arrastre;
      if (!g || e.pointerId !== g.id) return;
      var dx = e.clientX - g.x0, dy = e.clientY - g.y0;
      if (!g.activo) {
        if (g.raton && !(e.buttons & 1)) { arrastre = null; return; }
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        if (Math.abs(dy) > Math.abs(dx)) { arrastre = null; return; }
        agarrar(e, dx);
      }
      g.x = e.clientX;
      if (!g.v) return;
      g.muestras.push({ t: e.timeStamp, a: segun(g) });
      if (g.muestras.length > 5) g.muestras.shift();
      if (!g.pedido) g.pedido = requestAnimationFrame(function () {
        g.pedido = 0;
        if (arrastre === g && vuelos.get(g.v.i) === g.v) colocar(g.v, segun(g));
      });
    }, { passive: true });

    function soltar(e) {
      var g = arrastre;
      if (!g || e.pointerId !== g.id) return;
      arrastre = null;
      if (!g.activo) return;
      tragarClic = true;
      var cancelado = e.type === 'pointercancel';
      var dx = e.clientX - g.x0;
      if (!g.v) {
        if (!cancelado && Math.abs(dx) > 50 && dx * g.d < 0) paso(g.d);
        return;
      }
      cancelAnimationFrame(g.pedido);
      if (vuelos.get(g.v.i) !== g.v) return;
      g.x = cancelado ? g.x : e.clientX;
      var a = segun(g);
      var m0 = g.muestras[0], m1 = g.muestras[g.muestras.length - 1];
      var v = m0 && m1.t > m0.t && e.timeStamp - m1.t < 80 ? (m1.a - m0.a) / (m1.t - m0.t) : 0;   // por ms
      var avance = g.d > 0 ? a : 1 - a;
      var sigue = !cancelado && (v * g.d > 0.0012 || (avance > 0.5 && v * g.d > -0.0012));
      colocar(g.v, a);
      if (sigue) irVista(actual + g.d, { velocidad: v, proporcional: true });
      else lanzar(g.v.i, g.d > 0 ? 0 : 1, { velocidad: v, proporcional: true });
    }
    esc.addEventListener('pointerup', soltar);
    esc.addEventListener('pointercancel', soltar);
  }

  function acelerar(v) {
    if (v.anims.length) v.anims.forEach(function (x) { x.updatePlaybackRate(2.6); });
  }

  function anunciar() {
    var ver = visibles(actual);
    libro.querySelector('.libro-indicador').textContent =
      'Página ' + ver.map(function (n) { return n + 1; }).join('–') + ' de ' + paginas.length;
    libro.querySelector('.libro-anterior').disabled = actual <= 0;
    libro.querySelector('.libro-siguiente').disabled = actual >= ultima();
    var tope = ver[ver.length - 1], activo = null;
    separadores.forEach(function (s) { if (s.pagina <= tope) activo = s; });
    separadores.forEach(function (s) {
      if (s === activo) s.el.setAttribute('aria-current', 'location');
      else s.el.removeAttribute('aria-current');
    });
    var esq = escena.querySelectorAll('.libro-esquina');
    if (esq.length) { esq[0].hidden = actual >= ultima(); esq[1].hidden = actual <= 0; }
    // En vista simple los separadores son una fila: el activo, a la vista.
    if (activo && !doble) {
      var fila = activo.el.parentElement;
      fila.scrollLeft += activo.el.getBoundingClientRect().left - fila.getBoundingClientRect().left - fila.clientWidth / 2;
    }
  }

  /* Último título con id en la primera página visible o antes, para la URL. */
  function idDeVista() {
    var ver = visibles(actual);
    for (var n = ver[0]; n >= 0; n--) {
      if (paginas[n].grupo !== 'texto') break;
      var t = paginas[n].el.querySelectorAll('h2[id], h3[id], h4[id]');
      if (t.length) return t[n === ver[0] ? 0 : t.length - 1].id;
    }
    return '';
  }

  function escribirUrl(id) {
    history.replaceState(history.state, '', id ? '#' + id : location.pathname + location.search);
  }

  function irVista(k, opciones) {
    opciones = opciones || {};
    k = Math.max(0, Math.min(ultima(), k));
    var desde = actual;
    // Un cambio de vista ajeno al gesto (enlace, teclado, URL) suelta la hoja que se estuviera arrastrando.
    var suelta = arrastre && arrastre.activo ? arrastre : null;
    if (suelta) { arrastre = null; tragarClic = true; cancelAnimationFrame(suelta.pedido); }
    actual = k;
    if (k !== desde) escena.classList.remove('fundido');
    anunciar();
    if (opciones.url !== false) escribirUrl(opciones.id !== undefined ? opciones.id : idDeVista());
    var quieto = opciones.animar === false || reducido.matches;
    if (quieto) {
      Array.from(vuelos.values()).forEach(retirar);
    } else if (k !== desde) {
      volar(desde, k, opciones);
    } else if (suelta && suelta.v) {
      lanzar(suelta.v.i, suelta.v.i < k ? 1 : 0, { proporcional: true });
    }
    // Hasta que aterrice, el foco se queda donde está (esa página no pasa a inerte antes).
    porEnfocar = opciones.foco === false ? null
      : paginas[opciones.pagina !== undefined ? opciones.pagina : visibles(k)[0]].el;
    asentar(k);
    if (k !== desde && reducido.matches && opciones.animar !== false) {
      void escena.offsetWidth;
      escena.classList.add('fundido');
    }
  }

  /* Un paso o un salto: en los saltos largos las hojas pasan en cascada, seis como mucho (< 900 ms). */
  function volar(desde, k, opciones) {
    var d = k > desde ? 1 : -1;
    var lista = [];
    for (var i = d > 0 ? desde : desde - 1; d > 0 ? i < k : i >= k; i += d) lista.push(i);
    if (lista.length > 6) {
      lista.slice(3, -3).forEach(function (j) { saltadas.add(j); });
      lista = lista.slice(0, 3).concat(lista.slice(-3));
    }
    vuelos.forEach(function (v, j) {
      if (lista.indexOf(j) >= 0) return;
      if (v.meta !== (j < k ? 1 : 0) || !v.anims.length) lista.push(j);
      else acelerar(v);
    });
    var cascada = lista.length > 1;
    lista.forEach(function (j, n) {
      saltadas.delete(j);
      lanzar(j, j < k ? 1 : 0, {
        dur: cascada ? (j === 0 ? 560 : 500) : 0,
        retardo: cascada ? n * 60 : 0,
        velocidad: opciones.velocidad,
        proporcional: opciones.proporcional
      });
      vuelos.get(j).anims.forEach(function (x) { x.playbackRate = 1; });
    });
  }

  function paso(d) {
    if (arrastre && arrastre.activo) return;
    if (m) irCapitulo(actual + d);
    else irVista(actual + d);
  }

  function irId(id, opciones) {
    var n = paginaDeId(id);
    if (n < 0) return false;
    destino = id;
    opciones = opciones || {};
    opciones.id = id;
    opciones.pagina = n;
    if (m) irCapitulo(n, opciones);
    else irVista(vistaDe(n), opciones);
    return true;
  }

  function idDeHash(hash) {
    try { return decodeURIComponent(hash.slice(1)); } catch (e) { return ''; }
  }

  window.addEventListener('click', function (e) {
    if (!libro || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a) return;
    var id = idDeHash(a.getAttribute('href'));
    if (paginaDeId(id) < 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    irId(id);
  }, true);

  // Clic cerca del borde exterior de la hoja.
  window.addEventListener('click', function (e) {
    if (!libro || m || tragarClic || !escena.contains(e.target) || e.target.closest('a, button, summary, input')) return;
    if (String(window.getSelection())) return;
    var r = escena.getBoundingClientRect();
    var borde = Math.min(48, r.width * 0.1);
    if (e.clientX - r.left < borde) paso(-1);
    else if (r.right - e.clientX < borde) paso(1);
  });

  window.addEventListener('keydown', function (e) {
    if (m && e.key === 'Escape') { cerrarCajon(true); return; }
    if (!libro || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
    if (m) {
      if (!m.cajon.hidden || e.target.closest('input, .movil-tabla')) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); paso(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); paso(-1); }
      return;
    }
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
    var d = e.key === 'ArrowRight' || e.key === 'PageDown' ? 1
      : e.key === 'ArrowLeft' || e.key === 'PageUp' ? -1 : 0;
    if (d) { e.preventDefault(); paso(d); }
    else if (e.key === 'Home') { e.preventDefault(); irVista(0); }
    else if (e.key === 'End') { e.preventDefault(); irVista(ultima()); }
  });

  window.addEventListener('hashchange', function () {
    if (libro) irId(idDeHash(location.hash));
  });

  /* El buscador pide ir a un nodo de texto del libro. */
  document.addEventListener('guia:ir', function (e) {
    var nodo = e.detail;
    if (!libro || !nodo || !libro.contains(nodo)) return;
    var el = nodo.nodeType === 1 ? nodo : nodo.parentElement;
    var pag = el.closest('.pagina[data-pagina]');
    if (!pag) return;
    e.preventDefault();
    var n = Number(pag.dataset.pagina) - 1;
    if (m) {
      m.limpiarBusqueda();   // el filtro del glosario puede tener la fila escondida
      irCapitulo(n, { nodo: el, top: 90 });
      var ancha = el.closest('.movil-tabla');
      if (ancha) ancha.scrollLeft += el.getBoundingClientRect().left - ancha.getBoundingClientRect().left - 8;
      return;
    }
    irVista(vistaDe(n), { pagina: n });
    var c = pag.querySelector('.pagina-contenido.desborda');
    if (c) c.scrollTop = altura(el) - altura(c) - 40;
  });

  /* Distancia al borde superior sin contar transformaciones (la hoja puede estar girando). */
  function altura(el) {
    var y = 0;
    for (; el && !el.classList.contains('hoja'); el = el.offsetParent) y += el.offsetTop;
    return y;
  }

  /* ---------- Modo móvil: un capítulo cada vez, como una hoja larga con scroll normal ---------- */

  var m = null;              // {hojas, barra, rotulo, relleno, nav, velo, cajon, abridor, sitio}

  function modoActual() {
    if (window.innerWidth < 700 || window.innerHeight < 640) return 'movil';
    return window.innerWidth >= 1100 ? 'doble' : 'simple';
  }

  function boton(clase, texto, etiqueta, accion) {
    var b = crear('button', clase, texto);
    b.type = 'button';
    if (etiqueta) b.setAttribute('aria-label', etiqueta);
    b.addEventListener('click', accion);
    return b;
  }

  function sinAcentos(t) { return t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }

  /* Cada tabla, en una caja que se desplaza en horizontal. */
  function envolverTabla(tabla) {
    var caja = crear('div', 'movil-tabla');
    tabla.parentNode.insertBefore(caja, tabla);
    deshacer.push(function () { caja.remove(); });
    mover(tabla, caja);
    caja.addEventListener('scroll', function () { pistaDeTabla(caja); }, { passive: true });
  }

  function pistaDeTabla(caja) {
    var sobra = caja.scrollWidth - caja.clientWidth;
    caja.classList.toggle('desplaza', sobra > 1);
    caja.classList.toggle('al-final', sobra > 1 && caja.scrollLeft >= sobra - 2);
    if (sobra > 1) caja.tabIndex = 0;
    else caja.removeAttribute('tabindex');
  }

  /* Glosario: filas como tarjetas y un buscador que filtra por el texto. */
  function prepararGlosario(seccion) {
    var tablas = seccion.querySelectorAll('table');
    Array.prototype.forEach.call(tablas, function (t) {
      var rotulos = t.tHead ? Array.prototype.map.call(t.tHead.rows[0].cells, function (c) { return c.textContent.trim(); }) : [];
      t.classList.add('tabla-glosario');
      deshacer.push(function () { t.classList.remove('tabla-glosario'); });
      Array.prototype.forEach.call(t.tBodies, function (cuerpo) {
        Array.prototype.forEach.call(cuerpo.rows, function (tr) {
          Array.prototype.forEach.call(tr.cells, function (td, i) {
            td.setAttribute('data-etiqueta', rotulos[i] || '');
            deshacer.push(function () { td.removeAttribute('data-etiqueta'); });
          });
        });
      });
    });

    var buscador = crear('div', 'movil-buscador');
    var rotulo = crear('label', '', 'Buscar en el glosario');
    var campo = crear('input');
    var estado = crear('p', 'movil-buscador-estado');
    campo.type = 'search';
    campo.id = 'movil-buscar';
    campo.autocomplete = 'off';
    campo.enterKeyHint = 'search';
    rotulo.htmlFor = campo.id;
    estado.setAttribute('aria-live', 'polite');
    buscador.append(rotulo, campo, estado);
    seccion.prepend(buscador);

    var contenido = seccion.querySelector('.pagina-contenido');
    function filtrar() {
      var q = sinAcentos(campo.value.trim());
      var total = 0;
      Array.prototype.forEach.call(tablas, function (t) {
        var quedan = 0;
        Array.prototype.forEach.call(t.tBodies, function (cuerpo) {
          Array.prototype.forEach.call(cuerpo.rows, function (tr) {
            var si = !q || sinAcentos(tr.textContent).indexOf(q) >= 0;
            tr.hidden = !si;
            if (si) quedan++;
          });
        });
        total += quedan;
        var bloque = t.parentElement.classList.contains('movil-tabla') ? t.parentElement : t;
        bloque.hidden = !quedan;
        // El título de la tabla (h3 anterior) se esconde con ella.
        var previo = bloque.previousElementSibling;
        while (previo && !/^H[23]$/.test(previo.nodeName) && !previo.matches('table, .movil-tabla')) previo = previo.previousElementSibling;
        if (previo && previo.nodeName === 'H3') previo.hidden = !quedan;
      });
      estado.textContent = q ? total + (total === 1 ? ' resultado' : ' resultados') : '';
      Array.prototype.forEach.call(contenido.querySelectorAll('.movil-tabla'), pistaDeTabla);
      progreso();
    }
    campo.addEventListener('input', filtrar);
    m.limpiarBusqueda = function () {
      if (!campo.value) return;
      campo.value = '';
      filtrar();
    };
    deshacer.push(function () {
      contenido.querySelectorAll('[hidden]').forEach(function (e) { e.hidden = false; });
      tablas.forEach(function (t) { t.querySelectorAll('tr[hidden]').forEach(function (e) { e.hidden = false; }); });
    });
  }

  function construirMovil() {
    libro = crear('div', 'libro');
    libro.dataset.vista = 'movil';
    escena = crear('div', 'libro-escena');
    m = { hojas: [], limpiarBusqueda: function () {}, sitio: null };

    var barra = crear('header', 'movil-barra-superior');
    var rotulo = crear('span', 'movil-capitulo');
    var medidor = crear('div', 'movil-progreso');
    var relleno = crear('div', 'movil-progreso-relleno');
    relleno.style.transform = 'scaleX(0)';
    medidor.setAttribute('role', 'progressbar');
    medidor.setAttribute('aria-label', 'Lectura del capítulo');
    medidor.setAttribute('aria-valuemin', '0');
    medidor.setAttribute('aria-valuemax', '100');
    medidor.appendChild(relleno);
    barra.append(rotulo, medidor);

    var nav = crear('nav', 'movil-barra-inferior');
    nav.setAttribute('aria-label', 'Capítulos');
    var antes = boton('movil-anterior', '←', 'Capítulo anterior', function () { paso(-1); });
    var abrir = boton('movil-indice-abrir', 'Índice', '', function () { abrirCajon(); });
    var despues = boton('movil-siguiente', '→', 'Capítulo siguiente', function () { paso(1); });
    abrir.setAttribute('aria-haspopup', 'dialog');
    abrir.setAttribute('aria-expanded', 'false');
    var lupa = crear('button', 'abre-buscador', 'Buscar');   // lo atiende buscador.js
    lupa.type = 'button';
    nav.append(antes, abrir, lupa, despues);
    m.barra = barra; m.rotulo = rotulo; m.medidor = medidor; m.relleno = relleno;
    m.nav = nav; m.abridor = abrir;

    libro.append(barra, escena, nav);
    raiz.classList.add('modo-libro', 'vista-movil');
    document.querySelector('.main').after(libro);
    medirAviso();

    articulo.querySelectorAll('details:not([open])').forEach(function (d) {
      d.open = true;
      deshacer.push(function () { d.open = false; });
    });

    // Capítulos: la portada y cada h2 con lo que le sigue.
    var portada = [], grupos = [], final = [];
    var pasadoElTexto = false;
    Array.prototype.forEach.call(articulo.children, function (e) {
      if (e === markdown) { pasadoElTexto = true; return; }
      (pasadoElTexto ? final : portada).push(e);
    });
    Array.prototype.forEach.call(markdown.children, function (e) {
      if (e.nodeName === 'H2') grupos.push({ h2: e, bloques: [e] });
      else if (grupos.length) grupos[grupos.length - 1].bloques.push(e);
      else portada.push(e);
    });
    if (grupos.length) Array.prototype.push.apply(grupos[grupos.length - 1].bloques, final);
    grupos.unshift({ h2: null, bloques: portada });

    paginas = grupos.map(function (g, n) {
      var seccion = crear('section', 'movil-hoja');
      var pagina = crear('div', 'pagina ' + (g.h2 ? 'inicio-capitulo' : 'portada'));
      var contenido = crear('div', 'pagina-contenido markdown');
      var corto = g.h2 ? capituloCorto(g.h2) : 'Portada';
      pagina.tabIndex = -1;
      pagina.dataset.pagina = n + 1;
      if (g.h2) seccion.dataset.capitulo = pagina.dataset.capitulo = corto;
      pagina.appendChild(contenido);
      seccion.append(pagina, crear('div', 'hoja-sombra'));
      seccion.hidden = true;
      escena.appendChild(seccion);
      g.bloques.forEach(function (b) { mover(b, contenido); });
      Array.prototype.forEach.call(contenido.querySelectorAll('table'), envolverTabla);
      if (g.h2 && g.h2.id === 'glosario') prepararGlosario(seccion);
      return { el: pagina, seccion: seccion, h2: g.h2, corto: corto,
               titulo: g.h2 ? textoCapitulo(g.h2) : 'Portada' };
    });

    construirCajon();
    gestos();
    actual = -1;
  }

  function construirCajon() {
    var velo = crear('div', 'movil-velo');
    var cajon = crear('div', 'movil-cajon');
    var cabecera = crear('div', 'movil-cajon-cabecera');
    var titulo = crear('p', 'movil-cajon-titulo', 'Índice');
    var cerrar = boton('movil-cajon-cerrar', '✕', 'Cerrar el índice', function () { cerrarCajon(true); });
    titulo.id = 'movil-cajon-titulo';
    cabecera.append(titulo, cerrar);
    cajon.setAttribute('role', 'dialog');
    cajon.setAttribute('aria-modal', 'true');
    cajon.setAttribute('aria-labelledby', titulo.id);
    var nav = crear('nav');
    var lista = crear('ol', 'movil-indice');
    paginas.forEach(function (p, n) {
      var li = crear('li', 'movil-indice-capitulo');
      var fila = crear('div', 'movil-indice-fila');
      var enlace = crear('a', 'separador', p.titulo);
      enlace.setAttribute('href', p.h2 ? '#' + p.h2.id : '#');
      enlace.dataset.capitulo = p.corto;
      fila.appendChild(enlace);
      li.appendChild(fila);
      if (!p.h2) {
        enlace.addEventListener('click', function (e) { e.preventDefault(); irCapitulo(n); });
      }
      var titulos = p.el.querySelectorAll('h3[id], h4[id]');
      if (titulos.length) {
        var sub = crear('ol', 'movil-indice-sub');
        sub.hidden = true;
        Array.prototype.forEach.call(titulos, function (h) {
          var hijo = crear('li', h.nodeName === 'H3' ? 'nivel-2' : 'nivel-3');
          var a = crear('a', '', h.textContent.trim());
          a.setAttribute('href', '#' + h.id);
          hijo.appendChild(a);
          sub.appendChild(hijo);
        });
        var plegar = boton('movil-plegar', '', 'Apartados de ' + p.titulo, function () {
          sub.hidden = !sub.hidden;
          plegar.setAttribute('aria-expanded', String(!sub.hidden));
        });
        plegar.setAttribute('aria-expanded', 'false');
        fila.appendChild(plegar);
        li.appendChild(sub);
      }
      lista.appendChild(li);
    });
    nav.appendChild(lista);
    cajon.append(cabecera, nav);
    velo.hidden = cajon.hidden = true;
    velo.addEventListener('click', function () { cerrarCajon(true); });
    cajon.addEventListener('keydown', function (e) {
      if (e.key !== 'Tab') return;
      // El foco no sale del cajón mientras está abierto.
      var f = Array.prototype.filter.call(cajon.querySelectorAll('a, button'), function (x) { return x.offsetParent !== null; });
      var i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    });

    arrastrarCajon(cajon, cabecera);

    libro.append(velo, cajon);
    m.velo = velo; m.cajon = cajon;
  }

  function fondoInerte(si) {
    [m.barra, escena, m.nav].forEach(function (e) { e.inert = si; });
    raiz.classList.toggle('movil-cajon-abierto', si);
  }

  var CURVA = 'cubic-bezier(.22, .75, .25, 1)';   // la del muelle, para lo que no gira

  function apaisado() { return window.matchMedia('(orientation: landscape)').matches; }

  /* El cajón sube desde abajo (o entra por la derecha en horizontal). */
  function fueraDelCajon() { return apaisado() ? 'translate3d(100%,0,0)' : 'translate3d(0,100%,0)'; }

  function abrirCajon() {
    if (m.cierre) m.cierre.acabar();
    m.velo.hidden = m.cajon.hidden = false;
    m.abridor.setAttribute('aria-expanded', 'true');
    fondoInerte(true);
    if (reducido.matches) {
      m.cajon.animate([{ opacity: 0 }, { opacity: 1 }], 150);
      m.velo.animate([{ opacity: 0 }, { opacity: 1 }], 150);
    } else {
      m.cajon.animate([{ transform: fueraDelCajon() }, { transform: 'translate3d(0,0,0)' }], { duration: 320, easing: CURVA });
      m.velo.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: CURVA });
    }
    var entradas = m.cajon.querySelectorAll('.movil-indice-capitulo');
    Array.prototype.forEach.call(entradas, function (li, i) {
      li.classList.toggle('actual', i === actual);
      var a = li.querySelector('.separador');
      if (i === actual) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
      var sub = li.querySelector('.movil-indice-sub');
      if (sub) {
        sub.hidden = i !== actual;
        li.querySelector('.movil-plegar').setAttribute('aria-expanded', String(i === actual));
      }
    });
    var marcado = entradas[actual].querySelector('.separador');
    marcado.scrollIntoView({ block: 'center' });
    marcado.focus({ preventScroll: true });
  }

  /* `ya`: sin animación (se va a otro capítulo). */
  function cerrarCajon(devolverFoco, ya) {
    if (!m || m.cajon.hidden) return;
    if (m.cierre) { if (ya) m.cierre.acabar(); return; }
    var cajon = m.cajon, velo = m.velo, actualM = m;
    var desde = cajon.style.transform || 'translate3d(0,0,0)';
    var opacidad = velo.style.opacity || 1;
    m.abridor.setAttribute('aria-expanded', 'false');
    fondoInerte(false);
    if (devolverFoco) m.abridor.focus({ preventScroll: true });
    var anims = [];
    function acabar() {
      actualM.cierre = null;
      velo.hidden = cajon.hidden = true;
      cajon.style.transform = velo.style.opacity = '';
      anims.forEach(function (a) { a.cancel(); });
    }
    if (ya) { acabar(); return; }
    var tiempo = { duration: reducido.matches ? 150 : 260, easing: CURVA, fill: 'forwards' };
    anims = [
      cajon.animate(reducido.matches ? [{ opacity: 1 }, { opacity: 0 }]
        : [{ transform: desde }, { transform: fueraDelCajon() }], tiempo),
      velo.animate([{ opacity: opacidad }, { opacity: 0 }], tiempo)
    ];
    m.cierre = { acabar: acabar };
    anims[0].onfinish = function () { if (actualM.cierre && anims.length) acabar(); };
  }

  /* El cajón sigue al dedo: hacia abajo desde la cabecera, o hacia un lado. Al soltar, cierra o vuelve. */
  function arrastrarCajon(cajon, cabecera) {
    var g = null;
    cajon.addEventListener('pointerdown', function (e) {
      g = e.pointerType === 'mouse' || e.isPrimary === false ? null
        : { id: e.pointerId, x: e.clientX, y: e.clientY, arriba: cabecera.contains(e.target), eje: '', d: 0, v: 0, t: e.timeStamp };
    });
    function colocar() {
      if (!m) return;
      g.pedido = 0;
      cajon.style.transform = g.eje === 'x' ? 'translate3d(' + g.d + 'px,0,0)' : 'translate3d(0,' + g.d + 'px,0)';
      m.velo.style.opacity = Math.max(0, 1 - Math.abs(g.d) / g.largo);
    }
    cajon.addEventListener('pointermove', function (e) {
      if (!g || e.pointerId !== g.id) return;
      var dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.eje) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (g.arriba && dy > Math.abs(dx)) g.eje = 'y';
        else if (Math.abs(dx) > Math.abs(dy)) g.eje = 'x';
        else { g = null; return; }
        g.largo = (g.eje === 'x' ? cajon.offsetWidth : cajon.offsetHeight) || 1;
        try { cajon.setPointerCapture(g.id); } catch (err) { /* puntero ya suelto */ }
      }
      var d = g.eje === 'x' ? dx : Math.max(0, dy);
      if (e.timeStamp > g.t) g.v = (d - g.d) / (e.timeStamp - g.t);
      g.d = d;
      g.t = e.timeStamp;
      if (!reducido.matches && !g.pedido) g.pedido = requestAnimationFrame(colocar);
    }, { passive: true });
    function soltar(e) {
      var s = g;
      g = null;
      if (!s || !s.eje || e.pointerId !== s.id) return;
      cancelAnimationFrame(s.pedido);
      var rapido = e.timeStamp - s.t < 80 && s.v * s.d > 0 && Math.abs(s.v) > 0.5;
      if (e.type === 'pointerup' && (rapido || Math.abs(s.d) > (s.eje === 'x' ? 80 : 90))) {
        // La animación sale de donde esté el dedo.
        if (!reducido.matches) cajon.style.transform = s.eje === 'x' ? 'translate3d(' + s.d + 'px,0,0)' : 'translate3d(0,' + s.d + 'px,0)';
        cerrarCajon(true);
        return;
      }
      var desde = cajon.style.transform;
      cajon.style.transform = m.velo.style.opacity = '';
      if (desde) cajon.animate([{ transform: desde }, { transform: 'translate3d(0,0,0)' }], { duration: 260, easing: CURVA });
    }
    cajon.addEventListener('pointerup', soltar);
    cajon.addEventListener('pointercancel', soltar);
  }

  function medirAviso() {
    var aviso = document.querySelector('.aviso-no-oficial');
    raiz.style.setProperty('--aviso-alto', (aviso ? aviso.offsetHeight : 0) + 'px');
  }

  function progreso() {
    if (!m) return;
    var recorrido = raiz.scrollHeight - window.innerHeight;
    var p = recorrido > 0 ? Math.max(0, Math.min(1, window.scrollY / recorrido)) : 1;
    m.relleno.style.transform = 'scaleX(' + p.toFixed(4) + ')';
    m.medidor.setAttribute('aria-valuenow', String(Math.round(p * 100)));
  }

  /* Primer elemento que se ve bajo la barra, para volver a él tras girar o cambiar de modo. */
  function sitioDeLectura() {
    var p = paginas[actual];
    if (!p) return null;
    var lista = p.el.querySelectorAll('h2, h3, h4, p, li, tr, img');
    for (var i = 0; i < lista.length; i++) {
      var r = lista[i].getBoundingClientRect();
      if (r.height && r.bottom > 60) return { nodo: lista[i], top: r.top, alto: r.height, y: window.scrollY, pagina: actual };
    }
    return null;
  }

  function bajarA(el, top) {
    window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - top), behavior: 'instant' });
    m.ultimoY = window.scrollY;
    m.barra.classList.remove('oculta');
  }

  function irCapitulo(n, opciones) {
    opciones = opciones || {};
    n = Math.max(0, Math.min(paginas.length - 1, n));
    cerrarCajon(false, true);
    if (m.soltarGesto) m.soltarGesto();
    if (fin) fin();
    var desde = actual;
    var nueva = paginas[n];
    var objetivo = opciones.id ? document.getElementById(opciones.id) : null;
    var vieja = desde >= 0 && desde !== n ? paginas[desde] : null;
    var yVieja = window.scrollY;
    actual = n;
    nueva.seccion.hidden = false;
    if (vieja) vieja.seccion.hidden = true;
    if (objetivo && opciones.id !== (nueva.h2 && nueva.h2.id)) {
      m.limpiarBusqueda();
      bajarA(objetivo, 60);
    } else if (opciones.nodo) {
      bajarA(opciones.nodo, opciones.top === undefined ? 60 : opciones.top);
    } else if (desde !== n || objetivo) {
      window.scrollTo({ top: 0, behavior: 'instant' });
      m.ultimoY = 0;
      m.barra.classList.remove('oculta');
    }
    Array.prototype.forEach.call(nueva.seccion.querySelectorAll('.movil-tabla'), pistaDeTabla);
    m.rotulo.textContent = nueva.corto;
    m.nav.querySelector('.movil-anterior').disabled = n === 0;
    m.nav.querySelector('.movil-siguiente').disabled = n === paginas.length - 1;
    progreso();
    if (opciones.url !== false) escribirUrl(opciones.id !== undefined ? opciones.id : (nueva.h2 ? nueva.h2.id : ''));
    m.sitio = sitioDeLectura();

    function terminar() {
      if (opciones.foco !== false) (objetivo || nueva.el).focus({ preventScroll: true });
    }
    if (objetivo && !objetivo.hasAttribute('tabindex')) {
      objetivo.tabIndex = -1;
      deshacer.push(function () { objetivo.removeAttribute('tabindex'); });
    }
    if (!vieja || opciones.animar === false) { terminar(); return; }
    if (reducido.matches) {
      escena.classList.remove('fundido');
      void escena.offsetWidth;
      escena.classList.add('fundido');
      terminar();
      return;
    }
    // Paso de hoja: la vieja se queda donde se estaba leyendo y una de las dos gira.
    var adelante = n > desde;
    var par = opciones.par || montarPar(vieja, nueva, adelante);
    // La vieja sale del flujo, a la altura a la que se estaba leyendo; la nueva ocupa su sitio.
    vieja.seccion.classList.add('flota');
    nueva.seccion.classList.remove('flota');
    nueva.seccion.style.top = '';
    vieja.seccion.style.top = -yVieja + window.scrollY + 'px';
    situarPar(par, adelante ? yVieja : 0);
    var r = opciones.r !== undefined ? opciones.r : (adelante ? 0 : 1);
    animarPar(par, r, adelante ? 1 : 0, opciones.velocidad, function () {
      progreso();
      terminar();
    });
  }

  /* ---------- Paso de hoja en el móvil: r = 0 (plana) … 1 (girada 96°) ---------- */

  function montarPar(vieja, nueva, adelante) {
    var par = { vieja: vieja, nueva: nueva, mueve: adelante ? vieja : nueva, quieta: adelante ? nueva : vieja,
                proyeccion: crear('div', 'libro-proyeccion'), ancho: escena.clientWidth || window.innerWidth };
    nueva.seccion.hidden = false;
    vieja.seccion.hidden = false;
    vieja.seccion.inert = true;
    vieja.seccion.classList.add(adelante ? 'sale-sig' : 'sale-ant');
    nueva.seccion.classList.add(adelante ? 'entra-sig' : 'entra-ant');
    par.mueve.seccion.classList.add('gira');
    par.sombra = par.mueve.seccion.querySelector('.hoja-sombra');
    escena.appendChild(par.proyeccion);
    escena.classList.add('pasando');
    return par;
  }

  /* Sombras y punto de fuga, a la altura de lo que se ve. `corte` = cuánto de la que gira queda por encima. */
  function situarPar(par, corte) {
    escena.style.perspectiveOrigin = '50% ' + Math.round(window.scrollY + window.innerHeight * 0.4) + 'px';
    par.sombra.style.top = corte + 'px';
    par.proyeccion.style.top = window.scrollY + 'px';
  }

  function estilosDePar(par) {
    var giro = 96 * Math.PI / 180;
    return [
      function (r) { return { transform: 'rotateY(' + (-96 * r).toFixed(2) + 'deg)' }; },
      function (r) { return { opacity: acotar(r * 0.85, 0, 1) }; },
      function (r) { return proyectada(Math.max(0, borde(par.ancho, giro * r, 1400, par.ancho / 2)), giro * r, 0.9); }
    ];
  }

  function piezas(par) { return [par.mueve.seccion, par.sombra, par.proyeccion]; }

  function colocarPar(par, r) {
    par.r = r;
    estilosDePar(par).forEach(function (f, i) {
      var estilo = f(r);
      for (var k in estilo) piezas(par)[i].style[k] = estilo[k];
    });
  }

  function limpiarPar(par) {
    par.mueve.seccion.classList.remove('gira');
    [par.vieja, par.nueva].forEach(function (p) {
      p.seccion.classList.remove('sale-sig', 'sale-ant', 'entra-sig', 'entra-ant', 'flota');
      p.seccion.style.top = p.seccion.style.transform = '';
      p.seccion.inert = false;
    });
    par.sombra.style.opacity = par.sombra.style.top = '';
    par.proyeccion.remove();
    escena.style.perspectiveOrigin = '';
    escena.classList.remove('pasando');
  }

  /* Lleva el par de r0 a r1 y lo desmonta. `fin` permite cerrarlo antes de tiempo. */
  function animarPar(par, r0, r1, velocidad, despues) {
    var falta = Math.abs(r1 - r0);
    var dur = Math.round(160 + 400 * Math.min(1, falta));
    var v0 = falta > 0.01 ? acotar((velocidad || 0) * (r1 > r0 ? 1 : -1) * dur / falta, 0, MUELLE) : 0;
    var anims = estilosDePar(par).map(function (f, i) {
      return piezas(par)[i].animate(fotogramas(r0, r1, v0, f), { duration: dur, fill: 'both' });
    });
    par.mueve.seccion.style.transform = '';
    par.sombra.style.opacity = '';
    fin = function () {
      fin = null;
      var fuera = par.nueva === paginas[actual] ? par.vieja : par.nueva;
      limpiarPar(par);
      anims.forEach(function (a) { a.cancel(); });
      fuera.seccion.hidden = true;
      despues();
    };
    var este = fin;
    anims[0].onfinish = function () { if (fin === este) fin(); };
  }

  /* La hoja sigue al dedo en horizontal, sin estorbar al scroll ni a las tablas anchas. */
  function gestos() {
    var g = null;
    escena.addEventListener('pointerdown', function (e) {
      if (g || e.pointerType === 'mouse' || e.isPrimary === false) return;
      if (e.target.closest('.movil-tabla.desplaza, pre, input, button, .movil-buscador')) return;
      g = { id: e.pointerId, x: e.clientX, y: e.clientY, activo: false, muestras: [] };
    });

    function empezar(dx) {
      if (fin) fin();
      g.activo = true;
      g.d = dx < 0 ? 1 : -1;
      try { escena.setPointerCapture(g.id); } catch (err) { /* puntero ya suelto */ }
      if (reducido.matches) return;
      var otra = paginas[actual + g.d];
      g.ancho = escena.clientWidth || window.innerWidth;
      g.radio = Math.max(g.ancho * 0.5, g.d > 0 ? g.x : g.ancho - g.x);
      if (!otra) { g.tope = paginas[actual].seccion; return; }
      g.par = montarPar(paginas[actual], otra, g.d > 0);
      // La vecina se enseña desde su principio, a la altura de la pantalla.
      otra.seccion.classList.add('flota');
      otra.seccion.style.top = window.scrollY + 'px';
      situarPar(g.par, g.d > 0 ? window.scrollY : 0);
    }

    function segun(gesto, dx) {
      var c = gesto.d > 0 ? 1 + dx / gesto.radio : dx / gesto.radio;
      return Math.acos(acotar(c, Math.cos(96 * Math.PI / 180), 1)) / (96 * Math.PI / 180);
    }

    /* En el primer y el último capítulo cede poco y cada vez menos. */
    function elastico(dx) { return (dx < 0 ? -1 : 1) * 56 * (1 - Math.exp(-Math.abs(dx) / 180)); }

    function pintar() {
      g.pedido = 0;
      if (g.par) colocarPar(g.par, segun(g, g.dx));
      else if (g.tope) g.tope.style.transform = 'translate3d(' + elastico(g.dx).toFixed(1) + 'px,0,0)';
    }

    escena.addEventListener('pointermove', function (e) {
      if (!g || e.pointerId !== g.id) return;
      var dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.activo) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (Math.abs(dy) * 1.2 > Math.abs(dx) || String(window.getSelection())) { g = null; return; }
        empezar(dx);
      }
      g.dx = dx;
      g.muestras.push({ t: e.timeStamp, x: e.clientX });
      if (g.muestras.length > 5) g.muestras.shift();
      if ((g.par || g.tope) && !g.pedido) g.pedido = requestAnimationFrame(pintar);
    }, { passive: true });

    function soltar(e) {
      var s = g;
      if (!s || e.pointerId !== s.id) return;
      g = null;
      if (!s.activo) return;
      cancelAnimationFrame(s.pedido);
      var cancelado = e.type === 'pointercancel';
      var dx = cancelado ? s.dx || 0 : e.clientX - s.x;
      var m0 = s.muestras[0], m1 = s.muestras[s.muestras.length - 1];
      var v = m0 && m1.t > m0.t && e.timeStamp - m1.t < 80 ? (m1.x - m0.x) / (m1.t - m0.t) : 0;   // px por ms
      var sigue = !cancelado && -s.d * v > -0.2 && (-s.d * v > 0.45 || -s.d * dx > s.ancho * 0.33);
      if (s.tope) {
        var desde = s.tope.style.transform;
        s.tope.style.transform = '';
        if (desde) s.tope.animate([{ transform: desde }, { transform: 'translate3d(0,0,0)' }], { duration: 300, easing: CURVA });
        return;
      }
      if (!s.par) {   // movimiento reducido: cambia al soltar
        if (!cancelado && -s.d * dx > 70) paso(s.d);
        return;
      }
      var r = segun(s, dx);
      colocarPar(s.par, r);
      var vr = -v / s.radio;
      if (sigue) { irCapitulo(actual + s.d, { par: s.par, r: r, velocidad: vr }); return; }
      animarPar(s.par, r, s.d > 0 ? 0 : 1, vr, function () {});
    }
    escena.addEventListener('pointerup', soltar);
    escena.addEventListener('pointercancel', soltar);
    // Si algo externo cambia de capítulo a mitad del gesto, se abandona.
    m.soltarGesto = function () {
      if (!g) return;
      cancelAnimationFrame(g.pedido);
      if (g.par) { g.par.nueva.seccion.hidden = true; limpiarPar(g.par); }
      if (g.tope) g.tope.style.transform = '';
      g = null;
    };
  }

  var porPintar = 0;
  window.addEventListener('scroll', function () {
    if (!m || !libro || porPintar) return;
    porPintar = requestAnimationFrame(function () {
      porPintar = 0;
      if (!m || !libro) return;
      var y = window.scrollY;
      if (y > m.ultimoY + 6 && y > 80) m.barra.classList.add('oculta');
      else if (y < m.ultimoY - 6 || y <= 80) m.barra.classList.remove('oculta');
      m.ultimoY = y;
      progreso();
      clearTimeout(m.anota);
      var actualM = m;
      m.anota = setTimeout(function () {
        if (m === actualM && window.innerWidth === m.anchoVisto) m.sitio = sitioDeLectura();
      }, 120);
    });
  }, { passive: true });

  /* Al girar el teléfono cambia el ancho y el texto se recoloca: se vuelve al mismo sitio. */
  function recolocarMovil() {
    if (!m) return;
    medirAviso();
    if (window.innerWidth !== m.anchoVisto) {
      m.anchoVisto = window.innerWidth;
      var s = m.sitio;
      // Si el bloque estaba cortado por arriba, se conserva la parte ya leída, no los píxeles.
      if (s && s.pagina === actual && s.y > 0) {
        bajarA(s.nodo, s.top >= 0 ? Math.min(s.top, 60) : s.top / s.alto * s.nodo.getBoundingClientRect().height);
      }
      Array.prototype.forEach.call(paginas[actual].seccion.querySelectorAll('.movil-tabla'), pistaDeTabla);
      m.sitio = sitioDeLectura();
    }
    progreso();
  }

  /* ---------- Arranque y repaginado ---------- */

  function paginar(ancla) {
    var t = performance.now();
    try {
      restaurar();
      if (modoActual() === 'movil') {
        situarMovil(ancla);
        libro.dataset.ms = Math.round(performance.now() - t);
        return;
      }
      construir();
      var n = -1;
      if (ancla && ancla.nodo) {
        var p = (ancla.nodo.nodeType === 1 ? ancla.nodo : ancla.nodo.parentElement).closest('.pagina');
        if (p && libro.contains(p)) n = Number(p.dataset.pagina) - 1;
      }
      if (ancla && n < 0) n = Math.min(paginas.length - 1, ancla.pagina);
      actual = 0;
      if (ancla && ancla.id && irId(ancla.id, { animar: false, foco: false })) n = -1;
      else if (n >= 0) irVista(vistaDe(n), { animar: false, foco: false });
      else if (!irId(idDeHash(location.hash), { animar: false, foco: false })) {
        irVista(0, { animar: false, foco: false, url: false });
      }
      libro.dataset.ms = Math.round(performance.now() - t);
    } catch (err) {
      // Nunca dejar la página rota: vuelve la guía continua.
      restaurar();
      raiz.classList.remove('modo-libro');
      console.error('libro.js:', err);
    }
  }

  function situarMovil(ancla) {
    construirMovil();
    m.anchoVisto = window.innerWidth;
    m.ultimoY = 0;
    history.scrollRestoration = 'manual';
    var base = { animar: false, foco: false };
    if (ancla && ancla.id && irId(ancla.id, base)) return;
    var hoja = ancla && ancla.nodo && (ancla.nodo.nodeType === 1 ? ancla.nodo : ancla.nodo.parentElement).closest('.pagina');
    if (hoja && libro.contains(hoja)) {
      irCapitulo(Number(hoja.dataset.pagina) - 1, { animar: false, foco: false, nodo: ancla.nodo.nodeType === 1 ? ancla.nodo : ancla.nodo.parentElement });
      return;
    }
    if (!irId(idDeHash(location.hash), { animar: false, foco: false })) irCapitulo(0, { animar: false, foco: false, url: false });
  }

  /* El primer bloque de la página que se está leyendo. En el índice o la portada basta el número. */
  function anclaActual() {
    if (!libro) return null;
    if (m) {
      var s = m.sitio && m.sitio.pagina === actual ? m.sitio : sitioDeLectura();
      // Al principio de un capítulo basta con su título.
      if (!s || window.scrollY < 40) {
        var p = paginas[actual];
        return p.h2 ? { id: p.h2.id, nodo: p.h2, pagina: 0 } : { nodo: null, pagina: 0 };
      }
      return { nodo: s.nodo, pagina: 0 };
    }
    var ver = visibles(actual);
    var n = ver[0];
    // Si lo último que se pidió sigue a la vista (quizá en la página derecha), ese es el sitio.
    if (ver.indexOf(paginaDeId(destino)) >= 0) return { id: destino, pagina: paginaDeId(destino) };
    var a = paginas[n].atomos[0];
    return { nodo: articulo && a.grupo !== 'indice' ? a.nodo : null, pagina: n };
  }

  function cargarImagenes() {
    var espera = Array.prototype.map.call(articulo.querySelectorAll('img'), function (img) {
      img.loading = 'eager';
      return img.decode().catch(function () {});
    });
    return Promise.race([Promise.all(espera), new Promise(function (r) { setTimeout(r, 4000); })]);
  }

  // Todas las caras del dossier antes de medir (incluidas negrita, cursiva y latin-ext).
  var fuentes = [];
  document.fonts.forEach(function (f) {
    if (/Courier Prime|Caveat|Stencil|Black Ops/.test(f.family)) fuentes.push(f.load().catch(function () {}));
  });

  Promise.all(fuentes)
    .then(function () { return document.fonts.ready; })
    .then(cargarImagenes)
    .then(function () {
      paginar(null);
      if (!libro) return;
      var medida = window.innerWidth + 'x' + window.innerHeight;
      var reloj = 0;
      function alCambiar() {
        clearTimeout(reloj);
        reloj = setTimeout(function () {
          var nueva = window.innerWidth + 'x' + window.innerHeight;
          if (nueva === medida || !libro) return;
          medida = nueva;
          // En móvil el alto cambia solo (barra del navegador, teclado): no se reconstruye.
          if (m && modoActual() === 'movil') { recolocarMovil(); return; }
          rematar();
          paginar(anclaActual());
        }, 250);
      }
      new ResizeObserver(alCambiar).observe(raiz);
      window.addEventListener('resize', alCambiar);
    });
})();
