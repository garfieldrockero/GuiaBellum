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
  var fin = null;            // cierra la animación en curso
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
    controles.append(antes, indicador, despues);
    antes.addEventListener('click', function () { paso(-1); });
    despues.addEventListener('click', function () { paso(1); });
    if (doble) libro.append(escena, nav, controles);
    else libro.append(nav, escena, controles);

    raiz.classList.add('modo-libro');
    document.querySelector('.main').after(libro);
    window.scrollTo(0, 0);

    // Tamaño de página: que el libro entero quepa en la ventana.
    var arriba = libro.getBoundingClientRect().top;
    var reserva = doble ? 96 : 144;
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
      hoja.append(anverso, reverso);
      hojas.push(hoja);
      escena.appendChild(hoja);
    }
    montaje.remove();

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

  /* Deja las hojas en su sitio para la vista k y esconde las lejanas. */
  function asentar(k) {
    hojas.forEach(function (h, i) {
      var pasada = i < k;
      h.classList.toggle('pasada', pasada);
      h.classList.remove('girando');
      h.hidden = i < k - 2 || i > k + 1;
      h.style.zIndex = pasada ? i + 1 : hojas.length - i;
    });
    var ver = visibles(k);
    paginas.forEach(function (p, n) { p.el.inert = ver.indexOf(n) < 0; });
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
    if (fin) fin();
    var desde = actual;
    actual = k;
    function terminar() {
      asentar(k);
      if (opciones.foco !== false) {
        var n = opciones.pagina !== undefined ? opciones.pagina : visibles(k)[0];
        paginas[n].el.focus({ preventScroll: true });
      }
    }
    if (k !== desde) escena.classList.remove('fundido');
    anunciar();
    if (opciones.url !== false) escribirUrl(opciones.id !== undefined ? opciones.id : idDeVista());
    if (k === desde || opciones.animar === false || reducido.matches) {
      terminar();
      if (k !== desde && reducido.matches) {
        void escena.offsetWidth;
        escena.classList.add('fundido');
      }
      return;
    }
    // Un solo giro, también en saltos largos.
    var adelante = k > desde;
    var i = adelante ? k - 1 : k;
    var hoja = hojas[i];
    var ms = Math.abs(k - desde) > 1 ? 420 : 700;
    [desde - 1, desde, k - 1, k].forEach(function (j) { if (hojas[j]) hojas[j].hidden = false; });
    hojas.forEach(function (h, j) {
      if (j === i) return;
      var pasada = adelante ? j < desde : j < k;
      h.classList.toggle('pasada', pasada);
      h.style.zIndex = pasada ? j + 1 : hojas.length - j;
      // En un salto largo se esconden las intermedias, que taparían el destino.
      if (j !== desde - 1 && j !== desde && j !== k - 1 && j !== k) h.hidden = true;
    });
    if (adelante && hojas[k]) { hojas[k].style.zIndex = hojas.length + 1; hojas[k].classList.remove('pasada'); }
    if (!adelante && hojas[k - 1]) { hojas[k - 1].style.zIndex = hojas.length + 1; hojas[k - 1].classList.add('pasada'); }
    hoja.hidden = false;
    hoja.classList.toggle('pasada', !adelante);
    hoja.style.setProperty('--giro', ms + 'ms');
    void hoja.offsetWidth;
    hoja.classList.add('girando');
    hoja.classList.toggle('pasada', adelante);
    var reloj = setTimeout(function () { if (fin) fin(); }, ms + 40);
    fin = function () {
      clearTimeout(reloj);
      fin = null;
      terminar();
    };
  }

  function paso(d) {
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
    if (!libro || m || !escena.contains(e.target) || e.target.closest('a, button, summary, input')) return;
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

  var toque = null;
  window.addEventListener('touchstart', function (e) {
    toque = libro && !m && e.touches.length === 1 && escena.contains(e.target)
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { passive: true });
  window.addEventListener('touchend', function (e) {
    if (!toque || !libro) return;
    var dx = e.changedTouches[0].clientX - toque.x, dy = e.changedTouches[0].clientY - toque.y;
    toque = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) paso(dx < 0 ? 1 : -1);
  }, { passive: true });

  window.addEventListener('hashchange', function () {
    if (libro) irId(idDeHash(location.hash));
  });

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
    nav.append(antes, abrir, despues);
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
      seccion.appendChild(pagina);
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

    // Deslizar hacia abajo desde la cabecera, o hacia un lado, lo cierra.
    var inicio = null;
    cajon.addEventListener('pointerdown', function (e) {
      inicio = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY, arriba: cabecera.contains(e.target) };
    });
    cajon.addEventListener('pointerup', function (e) {
      if (!inicio) return;
      var dx = e.clientX - inicio.x, dy = e.clientY - inicio.y;
      if ((inicio.arriba && dy > 60) || (Math.abs(dx) > 80 && Math.abs(dx) > 2 * Math.abs(dy))) cerrarCajon(true);
      inicio = null;
    });

    libro.append(velo, cajon);
    m.velo = velo; m.cajon = cajon;
  }

  function fondoInerte(si) {
    [m.barra, escena, m.nav].forEach(function (e) { e.inert = si; });
    raiz.classList.toggle('movil-cajon-abierto', si);
  }

  function abrirCajon() {
    m.velo.hidden = m.cajon.hidden = false;
    m.abridor.setAttribute('aria-expanded', 'true');
    fondoInerte(true);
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

  function cerrarCajon(devolverFoco) {
    if (!m || m.cajon.hidden) return;
    m.velo.hidden = m.cajon.hidden = true;
    m.abridor.setAttribute('aria-expanded', 'false');
    fondoInerte(false);
    if (devolverFoco) m.abridor.focus({ preventScroll: true });
  }

  function medirAviso() {
    var aviso = document.querySelector('.aviso-no-oficial');
    raiz.style.setProperty('--aviso-alto', (aviso ? aviso.offsetHeight : 0) + 'px');
  }

  function progreso() {
    if (!m) return;
    var recorrido = raiz.scrollHeight - window.innerHeight;
    var p = recorrido > 0 ? Math.max(0, Math.min(1, window.scrollY / recorrido)) : 1;
    m.relleno.style.width = (p * 100).toFixed(1) + '%';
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
    cerrarCajon(false);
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
    vieja.seccion.hidden = false;
    vieja.seccion.inert = true;
    vieja.seccion.style.top = -yVieja + window.scrollY + 'px';
    vieja.seccion.classList.add(adelante ? 'sale-sig' : 'sale-ant');
    nueva.seccion.classList.add(adelante ? 'entra-sig' : 'entra-ant');
    escena.classList.add('pasando');
    var reloj = setTimeout(function () { if (fin) fin(); }, 420);
    fin = function () {
      clearTimeout(reloj);
      fin = null;
      vieja.seccion.hidden = true;
      vieja.seccion.inert = false;
      vieja.seccion.style.top = '';
      vieja.seccion.classList.remove('sale-sig', 'sale-ant');
      nueva.seccion.classList.remove('entra-sig', 'entra-ant');
      escena.classList.remove('pasando');
      progreso();
      terminar();
    };
  }

  /* Deslizar en horizontal para cambiar de capítulo, sin estorbar al scroll ni a las tablas anchas. */
  function gestos() {
    var inicio = null;
    escena.addEventListener('pointerdown', function (e) {
      inicio = null;
      if (e.pointerType === 'mouse' || e.isPrimary === false) return;
      if (e.target.closest('.movil-tabla.desplaza, pre, input, button, .movil-buscador')) return;
      inicio = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    });
    escena.addEventListener('pointercancel', function () { inicio = null; });
    escena.addEventListener('pointerup', function (e) {
      if (!inicio) return;
      var dx = e.clientX - inicio.x, dy = e.clientY - inicio.y, t = e.timeStamp - inicio.t;
      inicio = null;
      if (t > 900 || Math.abs(dx) < 70 || Math.abs(dx) < 2 * Math.abs(dy) || String(window.getSelection())) return;
      paso(dx < 0 ? 1 : -1);
    });
  }

  window.addEventListener('scroll', function () {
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
          if (fin) fin();
          paginar(anclaActual());
        }, 250);
      }
      new ResizeObserver(alCambiar).observe(raiz);
      window.addEventListener('resize', alCambiar);
    });
})();
