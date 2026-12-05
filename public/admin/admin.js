// Panel privado de ANKARA: ventas, checklist de preparación, inventario y recetas.
(() => {
  'use strict';

  const $vista = document.getElementById('vista');
  const $nav = document.getElementById('nav');
  const $titulo = document.getElementById('titulo');
  const $hoja = document.getElementById('hoja');
  const $aviso = document.getElementById('aviso');

  const ESTADOS = {
    por_preparar: { nombre: 'Por preparar', clase: 'oro' },
    preparada: { nombre: 'Preparada', clase: 'verde' },
    entregada: { nombre: 'Entregada', clase: '' },
  };
  const NOMBRES_BASICOS = { alcohol: 'Alcohol', fijador: 'Fijador', potenciador: 'Potenciador' };

  let catalogo = [];
  let pestanaVentas = 'por_preparar';
  let ordenPerfume = 'n';

  // ---------- Utilidades ----------
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const pesos = n => {
    const v = Math.round(Number(n) || 0);
    return (v < 0 ? '−$' : '$') + Math.abs(v).toLocaleString('es-CO');
  };
  const num = n => (Math.round((Number(n) || 0) * 1000) / 1000).toLocaleString('es-CO', { maximumFractionDigits: 3 });
  const cant = (n, u) => `${num(n)} ${u === 'und' ? 'und' : u}`;
  const hoy = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
  const fechaCorta = f => {
    if (!f) return '';
    const [a, m, d] = f.slice(0, 10).split('-');
    return `${d}/${m}/${a}`;
  };
  const fechaLarga = f => {
    const t = new Date(f.slice(0, 10) + 'T12:00:00').toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short' });
    return f.slice(0, 10) === hoy() ? `Hoy · ${t}` : t.charAt(0).toUpperCase() + t.slice(1);
  };
  const normal = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const nombreEsencia = v => `${v.codigo ? v.codigo + ' · ' : ''}${v.esencia}`;

  function aviso(texto, error = false) {
    $aviso.textContent = texto;
    $aviso.className = 'aviso' + (error ? ' error' : '');
    $aviso.hidden = false;
    clearTimeout(aviso.t);
    aviso.t = setTimeout(() => ($aviso.hidden = true), error ? 4500 : 2500);
  }

  async function api(metodo, ruta, datos) {
    const opciones = { method: metodo, headers: { 'X-Ankara': '1' }, credentials: 'same-origin' };
    if (datos !== undefined) {
      opciones.headers['Content-Type'] = 'application/json';
      opciones.body = JSON.stringify(datos);
    }
    let res;
    try {
      res = await fetch('/api/admin' + ruta, opciones);
    } catch {
      throw Object.assign(new Error('Sin conexión. Revisa tu internet.'), { status: 0 });
    }
    let json = {};
    try {
      json = await res.json();
    } catch {
      /* respuesta vacía */
    }
    if (res.status === 401 && ruta !== '/login' && ruta !== '/configurar' && ruta !== '/cambiar-password') {
      mostrarLogin();
      throw Object.assign(new Error(json.error || 'Tu sesión terminó.'), { status: 401, silencioso: true });
    }
    if (!res.ok) throw Object.assign(new Error(json.error || 'Algo salió mal.'), { status: res.status, datos: json });
    return json;
  }

  function fallo(e) {
    if (!e.silencioso) aviso(e.message, true);
  }

  function pintar(html, titulo) {
    $vista.onclick = null;
    $vista.innerHTML = html;
    if (titulo) $titulo.textContent = titulo;
    window.scrollTo(0, 0);
    if (document.getElementById('proximo')) cargarProximo();
  }

  // ---------- Próximo a comprar (panel desplegable) ----------
  let proximoAbierto = false;
  const PROXIMO = `<details class="proximo" id="proximo">
      <summary><span>🛒 Próximo a comprar</span><span class="sec" id="proximo-n">…</span></summary>
      <div id="proximo-lista"><p class="ayuda">Cargando…</p></div></details>`;

  async function cargarProximo() {
    const $p = document.getElementById('proximo');
    $p.open = proximoAbierto;
    $p.addEventListener('toggle', () => (proximoAbierto = $p.open));
    let d;
    try {
      d = await api('GET', '/proximo-compra');
    } catch {
      document.getElementById('proximo-n').textContent = '';
      return;
    }
    if (!document.body.contains($p)) return;
    const ya = d.items.filter(i => i.nivel === 'ya').length;
    document.getElementById('proximo-n').innerHTML = d.items.length
      ? `${ya ? `<span class="etiqueta rojo">${ya} ya</span> ` : ''}${d.items.length - ya ? `<span class="etiqueta oro">${d.items.length - ya} pronto</span>` : ''}`
      : '<span class="etiqueta verde">Todo bien</span>';
    document.getElementById('proximo-lista').innerHTML = d.items.length ? `
      ${d.items.map(i => `
        <div class="mov">
          <span class="etiqueta ${i.nivel === 'ya' ? 'rojo' : 'oro'}" style="flex:none">${i.nivel === 'ya' ? 'Ya' : 'Pronto'}</span>
          <div class="txt"><div>${esc(nombreInsumo(i))}</div>
            <div class="sec">${i.disponible < 0 ? `Faltan ${cant(-i.disponible, i.unidad)}` : `Quedan ${cant(i.disponible, i.unidad)}`}${i.dias === null || i.dias < 1 || i.dias > 90 ? '' : ` · ~${i.dias} días`}</div></div>
          <div class="der" style="flex-direction:column;align-items:flex-end">
            <strong>${cant(i.sugerido, i.unidad)}</strong>
            ${i.costo_estimado ? `<span class="sec">~${pesos(i.costo_estimado)}</span>` : ''}
          </div>
        </div>`).join('')}
      <div class="mov" style="font-weight:700"><div class="txt">Total aproximado</div>
        <div class="der">${pesos(d.total_estimado)}</div></div>
      ${d.sin_precio ? `<p class="ayuda" style="padding:0 14px">${d.sin_precio} sin precio conocido (aún no tienen compras con valor).</p>` : ''}
      <p class="ayuda" style="padding:0 14px 10px">Cantidades para unos 30 días según lo que se ha vendido.</p>`
      : '<p class="ayuda" style="padding:4px 14px 12px">Nada urgente: todo alcanza para más de un mes.</p>';
  }

  function marcarNav(sec) {
    $nav.querySelectorAll('a').forEach(a => a.classList.toggle('activo', a.dataset.sec === sec));
  }

  function abrirHoja(html) {
    $hoja.innerHTML = `<div class="contenido">${html}</div>`;
    $hoja.hidden = false;
    const primero = $hoja.querySelector('input:not([type=checkbox]), select');
    if (primero) setTimeout(() => primero.focus(), 50);
  }
  function cerrarHoja() {
    $hoja.hidden = true;
    $hoja.innerHTML = '';
  }
  $hoja.addEventListener('click', e => {
    if (e.target === $hoja || e.target.closest('.cerrar')) cerrarHoja();
  });
  // Botón de pago en el detalle de una venta (y en "por cobrar" de Finanzas).
  $vista.addEventListener('click', async e => {
    const b = e.target.closest('[data-pago-venta]');
    if (!b) return;
    e.preventDefault();
    const pagada = b.dataset.pagada !== '1';
    if (!pagada && !confirm('¿Marcar esta venta como pendiente de pago?')) return;
    b.disabled = true;
    try {
      await api('PATCH', `/ventas/${b.dataset.pagoVenta}`, { pagada });
      aviso(pagada ? 'Marcada como pagada' : 'Marcada como pendiente de pago');
      const [sec, id] = location.hash.slice(1).split('/');
      if (sec === 'venta') vistaVenta(id);
      else refrescar();
    } catch (e2) {
      fallo(e2);
      b.disabled = false;
    }
  });

  async function cargarCatalogo() {
    if (catalogo.length) return;
    try {
      const r = await fetch('/admin/catalogo.json', { cache: 'no-cache' });
      if (r.ok) catalogo = await r.json();
    } catch {
      /* sin catálogo se puede escribir el nombre a mano */
    }
  }

  // ---------- Acceso ----------
  async function iniciar() {
    let estado;
    try {
      estado = await api('GET', '/estado');
    } catch (e) {
      $nav.hidden = true;
      pintar(`<div class="acceso"><img src="/img/monograma.png" alt=""><h2>Panel no disponible</h2>
        <p class="vacio">${esc(e.status === 404 ? 'El panel solo funciona en https://ankaraperfumes.shop/admin' : e.message)}</p></div>`, 'Panel ANKARA');
      return;
    }
    if (!estado.configurado) return mostrarConfiguracion();
    if (!estado.autenticado) return mostrarLogin();
    entrar();
  }

  function mostrarConfiguracion() {
    $nav.hidden = true;
    pintar(`
      <div class="acceso">
        <img src="/img/monograma.png" alt="">
        <h2>Crea tu contraseña</h2>
        <p class="ayuda">Es la primera vez que entras. Escribe el código de 6 números que aparece en la
          <strong>consola del servidor</strong> en el panel de Voriam.</p>
        <form id="f">
          <label for="codigo">Código de la consola</label>
          <input id="codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required>
          <label for="p1">Nueva contraseña (mínimo 8 caracteres)</label>
          <input id="p1" type="password" autocomplete="new-password" minlength="8" required>
          <label for="p2">Repite la contraseña</label>
          <input id="p2" type="password" autocomplete="new-password" minlength="8" required>
          <p class="error" id="err" hidden></p>
          <div class="acciones"><button class="btn oro grande">Guardar y entrar</button></div>
        </form>
      </div>`, 'Panel ANKARA');
    const f = document.getElementById('f');
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const err = document.getElementById('err');
      const p1 = f.p1.value;
      if (p1 !== f.p2.value) {
        err.textContent = 'Las contraseñas no coinciden.';
        err.hidden = false;
        return;
      }
      try {
        await api('POST', '/configurar', { codigo: f.codigo.value, password: p1 });
        aviso('¡Listo! Contraseña creada.');
        entrar();
      } catch (e2) {
        err.textContent = e2.message;
        err.hidden = false;
      }
    });
  }

  function mostrarLogin() {
    $nav.hidden = true;
    cerrarHoja();
    pintar(`
      <div class="acceso">
        <img src="/img/monograma.png" alt="">
        <h2>Panel privado</h2>
        <form id="f">
          <label for="p">Contraseña</label>
          <input id="p" type="password" autocomplete="current-password" required>
          <p class="error" id="err" hidden></p>
          <div class="acciones"><button class="btn oro grande">Entrar</button></div>
        </form>
      </div>`, 'Panel ANKARA');
    const f = document.getElementById('f');
    f.p.focus();
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const err = document.getElementById('err');
      try {
        await api('POST', '/login', { password: f.p.value });
        entrar();
      } catch (e2) {
        err.textContent = e2.message;
        err.hidden = false;
        f.p.select();
      }
    });
  }

  function entrar() {
    $nav.hidden = false;
    cargarCatalogo();
    if (!location.hash || location.hash === '#') location.hash = '#ventas';
    else router();
  }

  // ---------- Router ----------
  function router() {
    if ($nav.hidden) return;
    cerrarHoja();
    const [sec, id] = location.hash.slice(1).split('/');
    const vistas = {
      ventas: vistaVentas, nueva: vistaNueva, venta: () => vistaVenta(id), inventario: vistaInventario,
      resumen: () => vistaResumen(id), finanzas: () => vistaFinanzas(id), recetas: vistaRecetas, mas: vistaMas,
    };
    marcarNav(sec === 'nueva' || sec === 'venta' ? 'ventas' : sec === 'recetas' ? 'mas' : sec);
    (vistas[sec] || vistaVentas)();
  }
  // Vuelve a pintar la vista actual sin cerrar nada más (después de guardar algo).
  function refrescar() {
    const [sec, id] = location.hash.slice(1).split('/');
    if (sec === 'inventario') vistaInventario();
    else if (sec === 'finanzas') vistaFinanzas(id);
    else if (sec === 'resumen') vistaResumen(id);
  }
  window.addEventListener('hashchange', router);

  // ---------- Ventas ----------
  async function vistaVentas() {
    pintar('<p class="cargando">Cargando ventas…</p>', 'Ventas');
    let datos;
    try {
      datos = await api('GET', `/ventas?estado=${pestanaVentas}`);
    } catch (e) {
      return fallo(e);
    }
    const c = datos.conteo;
    const filas = datos.ventas.map(v => `
      <a class="fila" href="#venta/${v.id}">
        <div>
          <div class="principal">${esc(nombreEsencia(v))}</div>
          <div class="sec">${v.tamano_ml} ml · ${fechaCorta(v.fecha)}${v.cliente ? ' · ' + esc(v.cliente) : ''}</div>
        </div>
        <div class="der"><div class="cant">${pesos(v.precio)}</div>
          ${v.estado === 'por_preparar'
            ? (v.pagada_en ? '<span class="etiqueta verde">Pagada</span>' : '')
            : `<button class="pago ${v.pagada_en ? 'si' : ''}" data-pago="${v.id}" data-pagada="${v.pagada_en ? 1 : 0}">
                ${v.pagada_en ? '✓ Pagada' : '○ Sin pagar'}</button>`}
        </div>
      </a>`).join('');
    const vacio = {
      por_preparar: 'No hay lociones por preparar. Toca + para registrar una venta.',
      preparada: 'No hay lociones preparadas pendientes de entregar.',
      entregada: 'Aún no hay ventas entregadas.',
    }[pestanaVentas];
    pintar(`
      <div class="pestanas">
        <button data-p="por_preparar" class="${pestanaVentas === 'por_preparar' ? 'activo' : ''}">Por preparar (${c.por_preparar})</button>
        <button data-p="preparada" class="${pestanaVentas === 'preparada' ? 'activo' : ''}">Preparadas (${c.preparada})</button>
        <button data-p="entregada" class="${pestanaVentas === 'entregada' ? 'activo' : ''}">Entregadas (${c.entregada})</button>
      </div>
      <div class="lista">${filas || `<p class="vacio">${vacio}</p>`}</div>
      <button class="flotante" id="nueva" aria-label="Registrar venta">+</button>`, 'Ventas');
    $vista.querySelectorAll('.pestanas button').forEach(b => b.addEventListener('click', () => {
      pestanaVentas = b.dataset.p;
      vistaVentas();
    }));
    // Chulito de pago: marca o desmarca sin abrir la venta.
    $vista.onclick = async e => {
      const b = e.target.closest('[data-pago]');
      if (!b) return;
      e.preventDefault();
      const pagada = b.dataset.pagada !== '1';
      b.disabled = true;
      try {
        await api('PATCH', `/ventas/${b.dataset.pago}`, { pagada });
        b.dataset.pagada = pagada ? '1' : '0';
        b.classList.toggle('si', pagada);
        b.textContent = pagada ? '✓ Pagada' : '○ Sin pagar';
        aviso(pagada ? 'Marcada como pagada' : 'Marcada como pendiente de pago');
      } catch (e2) {
        fallo(e2);
      }
      b.disabled = false;
    };
    const sinPagar = datos.ventas.filter(v => v.estado !== 'por_preparar' && !v.pagada_en);
    if (pestanaVentas !== 'por_preparar' && sinPagar.length) {
      $vista.querySelector('.lista').insertAdjacentHTML('beforebegin',
        `<p class="ayuda" style="margin-top:0">${sinPagar.length} sin pagar · ${pesos(sinPagar.reduce((s, v) => s + v.precio, 0))}. Toca el chulito cuando te paguen.</p>`);
    }
    document.getElementById('nueva').addEventListener('click', () => (location.hash = '#nueva'));
  }

  /** Buscador de esencia: muestra las del inventario y las del catálogo. */
  function buscadorEsencia(contenedor, insumos, alElegir) {
    const esencias = insumos.filter(i => i.tipo === 'esencia');
    let elegida = null;
    const pintarBuscador = () => {
      if (elegida) {
        contenedor.innerHTML = `
          <div class="elegida">
            <div><div class="principal">${esc((elegida.codigo ? elegida.codigo + ' · ' : '') + elegida.nombre)}</div>
            <div class="sec">${elegida.id ? 'En inventario: ' + cant(elegida.cantidad, 'g') : 'Nueva en el inventario (0 g)'}</div></div>
            <button type="button" class="btn" id="cambiarEsencia">Cambiar</button>
          </div>`;
        contenedor.querySelector('#cambiarEsencia').addEventListener('click', () => {
          elegida = null;
          alElegir(null);
          pintarBuscador();
          contenedor.querySelector('input').focus();
        });
        return;
      }
      contenedor.innerHTML = `
        <input id="buscaEsencia" placeholder="Busca por nombre o código (ej. M24, Sauvage)" autocomplete="off">
        <div class="sugerencias" id="sug" hidden></div>`;
      const input = contenedor.querySelector('input');
      const sug = contenedor.querySelector('#sug');
      input.addEventListener('input', () => {
        const t = normal(input.value.trim());
        if (!t) {
          sug.hidden = true;
          return;
        }
        const coincide = x => normal(x.nombre).includes(t) || normal(x.codigo) === t || normal(x.codigo).startsWith(t) || normal(x.casa).includes(t);
        const propias = esencias.filter(coincide);
        const yaEstan = new Set(esencias.map(e => normal(e.codigo || e.nombre)));
        const delCatalogo = catalogo.filter(f => coincide(f) && !yaEstan.has(normal(f.codigo || f.nombre)));
        const opciones = [
          ...propias.slice(0, 6).map(e => ({ ...e, origen: 'inv' })),
          ...delCatalogo.slice(0, 8 - Math.min(propias.length, 6)).map(f => ({ ...f, origen: 'cat' })),
        ];
        const texto = input.value.trim();
        sug.innerHTML = opciones.map((o, i) => `
          <button type="button" data-i="${i}">
            <span>${esc((o.codigo ? o.codigo + ' · ' : '') + o.nombre)}${o.casa ? ` <span class="sec">${esc(o.casa)}</span>` : ''}</span>
            <span class="sec">${o.origen === 'inv' ? cant(o.cantidad, 'g') : 'catálogo'}</span>
          </button>`).join('') +
          `<button type="button" data-i="nuevo"><span>Usar “${esc(texto)}”</span><span class="sec">nueva</span></button>`;
        sug.hidden = false;
        sug.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
          const o = b.dataset.i === 'nuevo' ? { nombre: texto, codigo: null } : opciones[Number(b.dataset.i)];
          elegida = o.origen === 'inv' ? o : { nombre: o.nombre, codigo: o.codigo || null };
          alElegir(elegida);
          pintarBuscador();
        }));
      });
    };
    pintarBuscador();
  }

  async function vistaNueva() {
    pintar('<p class="cargando">Cargando…</p>', 'Nueva venta');
    let insumos;
    let recetas;
    try {
      [{ insumos }, { recetas }] = await Promise.all([api('GET', '/insumos'), api('GET', '/recetas'), cargarCatalogo()]);
    } catch (e) {
      return fallo(e);
    }
    const precioDe = ml => recetas.find(r => r.tamano_ml === ml)?.precio || 0;
    let esencia = null;
    let tamano = 50;
    pintar(`
      <form id="f">
        <label>Esencia</label>
        <div id="esencia"></div>
        <label>Tamaño del frasco</label>
        <div class="chips">${[30, 50, 100].map(ml => `<button type="button" data-ml="${ml}" class="${ml === tamano ? 'activo' : ''}">${ml} ml</button>`).join('')}</div>
        <div class="grid2">
          <div><label for="precio">Precio</label><input id="precio" inputmode="numeric" value="${precioDe(tamano)}"></div>
          <div><label for="fecha">Fecha</label><input id="fecha" type="date" value="${hoy()}"></div>
        </div>
        <label for="cliente">Cliente (opcional)</label>
        <input id="cliente" autocomplete="off" maxlength="120">
        <label for="nota">Nota (opcional)</label>
        <textarea id="nota" maxlength="500"></textarea>
        <p class="error" id="err" hidden></p>
        <div class="acciones">
          <button class="btn oro grande" id="guardar">Registrar venta</button>
          <a class="btn" href="#ventas">Cancelar</a>
        </div>
      </form>`, 'Nueva venta');
    const f = document.getElementById('f');
    buscadorEsencia(document.getElementById('esencia'), insumos, e => (esencia = e));
    f.querySelectorAll('.chips button').forEach(b => b.addEventListener('click', () => {
      tamano = Number(b.dataset.ml);
      f.querySelectorAll('.chips button').forEach(x => x.classList.toggle('activo', x === b));
      f.precio.value = precioDe(tamano);
    }));
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const err = document.getElementById('err');
      if (!esencia) {
        err.textContent = 'Elige la esencia.';
        err.hidden = false;
        return;
      }
      const datos = {
        tamano_ml: tamano,
        precio: f.precio.value.replace(/[^\d.,]/g, ''),
        fecha: f.fecha.value,
        cliente: f.cliente.value,
        nota: f.nota.value,
        ...(esencia.id ? { esencia_id: esencia.id } : { esencia_nombre: esencia.nombre, esencia_codigo: esencia.codigo }),
      };
      document.getElementById('guardar').disabled = true;
      try {
        const { venta } = await api('POST', '/ventas', datos);
        aviso('Venta registrada');
        pestanaVentas = 'por_preparar';
        location.hash = `#venta/${venta.id}`;
      } catch (e2) {
        err.textContent = e2.message;
        err.hidden = false;
        document.getElementById('guardar').disabled = false;
      }
    });
  }

  async function vistaVenta(id) {
    pintar('<p class="cargando">Cargando…</p>', 'Venta');
    let venta;
    let lista;
    try {
      ({ venta, checklist: lista } = await api('GET', `/ventas/${Number(id)}`));
    } catch (e) {
      if (e.status === 404) location.hash = '#ventas';
      return fallo(e);
    }
    const est = ESTADOS[venta.estado];
    const cabecera = `
      <div class="tarjeta">
        <div class="resumen-venta">
          <div>
            <div class="grande">${esc(nombreEsencia(venta))}</div>
            <div class="meta">${venta.tamano_ml} ml · ${fechaCorta(venta.fecha)}${venta.cliente ? ' · ' + esc(venta.cliente) : ''}</div>
            ${venta.nota ? `<div class="meta">📝 ${esc(venta.nota)}</div>` : ''}
          </div>
          <div style="text-align:right"><div class="precio">${pesos(venta.precio)}</div>
          <span class="etiqueta ${est.clase}">${est.nombre}</span></div>
        </div>
        ${bloqueCostos(venta, lista)}
        <button class="pago bloque ${venta.pagada_en ? 'si' : ''}" data-pago-venta="${venta.id}" data-pagada="${venta.pagada_en ? 1 : 0}">
          ${venta.pagada_en ? `✓ Pagada el ${fechaCorta(new Date(Date.parse(venta.pagada_en) - 5 * 3600 * 1000).toISOString())}` : '○ Sin pagar · tocar cuando te paguen'}</button>
      </div>`;

    if (venta.estado === 'por_preparar') {
      const items = lista.items.filter(i => i.necesita > 0);
      const alertas = [];
      if (lista.recetaIncompleta) {
        alertas.push(`<div class="alerta info">La receta de ${venta.tamano_ml} ml está incompleta.
          <a href="#recetas">Configura cuánto lleva cada tamaño</a> para que se descuente bien del inventario.</div>`);
      }
      if (lista.faltan.length) {
        alertas.push(`<div class="alerta">No alcanza: ${lista.faltan.map(i => esc(i.nombre)).join(', ')}.
          Revisa el inventario o registra la compra antes de preparar.</div>`);
      }
      pintar(`${cabecera}
        <h2>Checklist de preparación</h2>
        ${alertas.join('')}
        <div id="checks">${items.map((i, n) => `
          <label class="check ${i.alcanza ? '' : 'falta'}">
            <input type="checkbox" data-n="${n}">
            <div class="txt">
              <div class="nombre">${esc(i.nombre)}</div>
              <div class="sec">Tienes ${cant(i.disponible, i.unidad)} → quedarán <span class="${i.alcanza ? '' : 'cant baja'}">${cant(i.disponible - i.necesita, i.unidad)}</span></div>
              ${i.merma > 0 ? `<div class="sec">+ ${cant(i.merma, i.unidad)} de merma (${i.tipo === 'alcohol' ? 'limpieza y evaporación' : 'evaporación'})</div>` : ''}
            </div>
            <div class="necesita">${cant(i.pone ?? i.necesita, i.unidad)}</div>
          </label>`).join('') || '<p class="vacio">La receta de este tamaño está vacía.</p>'}
        </div>
        <div class="acciones">
          <button class="btn oro grande" id="lista" disabled>✓ Loción lista</button>
          <p class="ayuda" style="text-align:center">Marca cada insumo a medida que lo usas. Al terminar se descuenta todo del inventario, merma incluida.</p>
        </div>
        <h2>Opciones</h2>
        <div class="acciones fila2">
          <button class="btn" id="editar">Editar</button>
          <button class="btn peligro" id="borrar">Borrar</button>
        </div>`, 'Preparar');
      const boton = document.getElementById('lista');
      const checks = [...$vista.querySelectorAll('#checks input')];
      const actualizar = () => {
        checks.forEach(c => c.closest('.check').classList.toggle('marcado', c.checked));
        boton.disabled = checks.length > 0 && !checks.every(c => c.checked);
      };
      checks.forEach(c => c.addEventListener('change', actualizar));
      actualizar();
      boton.addEventListener('click', async () => {
        let forzar = false;
        if (lista.faltan.length) {
          forzar = confirm('No alcanza el inventario de: ' + lista.faltan.map(i => i.nombre).join(', ') +
            '.\n\n¿Marcarla como lista de todas formas? Esos insumos quedarán en negativo hasta que registres la compra.');
          if (!forzar) return;
        }
        boton.disabled = true;
        try {
          await api('POST', `/ventas/${venta.id}/preparar`, { forzar });
          aviso('¡Loción lista! Inventario actualizado.');
          vistaVenta(venta.id);
        } catch (e) {
          fallo(e);
          boton.disabled = false;
        }
      });
      document.getElementById('editar').addEventListener('click', () => hojaEditarVenta(venta));
      document.getElementById('borrar').addEventListener('click', async () => {
        if (!confirm('¿Borrar esta venta? No se puede deshacer.')) return;
        try {
          await api('DELETE', `/ventas/${venta.id}`);
          aviso('Venta borrada');
          location.hash = '#ventas';
        } catch (e) {
          fallo(e);
        }
      });
      return;
    }

    // Preparada o entregada
    const usados = lista.items.filter(i => i.necesita > 0);
    pintar(`${cabecera}
      <div class="tarjeta">
        <div class="sec">Preparada el ${fechaCorta(venta.preparada_en)}${venta.entregada_en ? ` · entregada el ${fechaCorta(venta.entregada_en)}` : ''}</div>
        <div class="historial" style="margin-top:8px">${usados.map(i => `<div><span>${esc(i.nombre)}</span><span>−${cant(i.necesita, i.unidad)}</span></div>`).join('')}</div>
      </div>
      <div class="acciones">
        ${venta.estado === 'preparada'
          ? '<button class="btn oro grande" id="entregar">Marcar como entregada</button>'
          : '<button class="btn" id="noEntregada">Volver a “preparada”</button>'}
        <button class="btn" id="editar">Editar precio, cliente o nota</button>
        <button class="btn peligro" id="deshacer">Deshacer preparación (devuelve el inventario)</button>
      </div>`, venta.estado === 'preparada' ? 'Preparada' : 'Entregada');
    document.getElementById('editar').addEventListener('click', () => hojaEditarVenta(venta));
    const cambiarEstado = async estado => {
      try {
        await api('PATCH', `/ventas/${venta.id}`, { estado });
        aviso(estado === 'entregada' ? 'Marcada como entregada' : 'Listo');
        vistaVenta(venta.id);
      } catch (e) {
        fallo(e);
      }
    };
    document.getElementById('entregar')?.addEventListener('click', () => cambiarEstado('entregada'));
    document.getElementById('noEntregada')?.addEventListener('click', () => cambiarEstado('preparada'));
    document.getElementById('deshacer').addEventListener('click', async () => {
      if (!confirm('¿Deshacer la preparación? Los insumos vuelven al inventario y la venta queda “por preparar”.')) return;
      try {
        await api('POST', `/ventas/${venta.id}/deshacer`);
        aviso('Preparación deshecha. Inventario devuelto.');
        vistaVenta(venta.id);
      } catch (e) {
        fallo(e);
      }
    });
  }

  /** Precio, costo de producción y ganancia de una venta. */
  function bloqueCostos(venta, lista) {
    const preparada = venta.estado !== 'por_preparar';
    const costo = preparada ? venta.costo || 0 : lista.costo;
    const ganancia = venta.precio - costo;
    const incompleto = !preparada && lista.sinCosto.length;
    return `
      <div class="costos">
        <div><div class="t">Precio</div><div class="v">${pesos(venta.precio)}</div></div>
        <div><div class="t">${preparada ? 'Costo' : 'Costo aprox.'}</div><div class="v">${costo ? pesos(costo) : '—'}</div></div>
        <div><div class="t">Ganancia</div><div class="v ${ganancia < 0 ? 'neg' : ''}" style="color:${ganancia < 0 ? 'var(--rojo)' : 'var(--verde)'}">${costo ? pesos(ganancia) : '—'}</div></div>
      </div>
      ${!preparada && lista.empaque ? `<p class="ayuda">Incluye ${pesos(lista.empaque.total)} de empaque (bolsa, logos, etiqueta, tarjeta…)${lista.empaque.faltan.length ? `. Sin precio: ${lista.empaque.faltan.map(esc).join(', ')} — complétalo en Más → Recetas` : ''}.</p>` : ''}
      ${incompleto ? `<p class="ayuda">Sin costo registrado: ${lista.sinCosto.map(esc).join(', ')}. Agrégalo en Inventario para ver la ganancia exacta.</p>` : ''}
      ${preparada && !venta.costo ? '<p class="ayuda">Esta loción se preparó antes de registrar costos.</p>' : ''}`;
  }

  function hojaEditarVenta(venta) {
    const puedeCambiarTamano = venta.estado === 'por_preparar';
    abrirHoja(`
      <button class="cerrar" aria-label="Cerrar">×</button>
      <h3>Editar venta</h3>
      <form id="fe">
        ${puedeCambiarTamano ? `<label>Tamaño</label>
          <div class="chips">${[30, 50, 100].map(ml => `<button type="button" data-ml="${ml}" class="${ml === venta.tamano_ml ? 'activo' : ''}">${ml} ml</button>`).join('')}</div>` : ''}
        <div class="grid2">
          <div><label for="precio">Precio</label><input id="precio" inputmode="numeric" value="${venta.precio}"></div>
          <div><label for="fecha">Fecha</label><input id="fecha" type="date" value="${esc(venta.fecha)}"></div>
        </div>
        <label for="cliente">Cliente</label><input id="cliente" maxlength="120" value="${esc(venta.cliente || '')}">
        <label for="nota">Nota</label><textarea id="nota" maxlength="500">${esc(venta.nota || '')}</textarea>
        <div class="acciones"><button class="btn oro">Guardar cambios</button></div>
      </form>`);
    const f = document.getElementById('fe');
    let tamano = venta.tamano_ml;
    f.querySelectorAll('.chips button').forEach(b => b.addEventListener('click', () => {
      tamano = Number(b.dataset.ml);
      f.querySelectorAll('.chips button').forEach(x => x.classList.toggle('activo', x === b));
    }));
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const datos = { precio: f.precio.value.replace(/[^\d.,]/g, ''), fecha: f.fecha.value, cliente: f.cliente.value, nota: f.nota.value };
      if (puedeCambiarTamano && tamano !== venta.tamano_ml) datos.tamano_ml = tamano;
      try {
        await api('PATCH', `/ventas/${venta.id}`, datos);
        cerrarHoja();
        aviso('Cambios guardados');
        vistaVenta(venta.id);
      } catch (e2) {
        fallo(e2);
      }
    });
  }

  // ---------- Inventario ----------
  let filtroEsencias = '';
  const nombreInsumo = i => (i.codigo ? i.codigo + ' · ' : '') + i.nombre;
  const porUnidad = u => (u === 'und' ? 'unidad' : u);
  const costoTxt = i => (i.costo_unitario > 0 ? `${pesos(i.costo_unitario)} por ${porUnidad(i.unidad)}` : 'sin costo');

  async function vistaInventario() {
    pintar('<p class="cargando">Cargando inventario…</p>', 'Inventario');
    let insumos;
    try {
      ({ insumos } = await api('GET', '/insumos'));
    } catch (e) {
      return fallo(e);
    }
    const alcanzaTxt = i => {
      if (!i.alcanza) return '';
      const partes = Object.entries(i.alcanza).filter(([, n]) => n !== null).map(([ml, n]) => `${ml}ml: ${n}`);
      return partes.length ? `Alcanza · ${partes.join(' · ')}` : '';
    };
    const fila = i => `
      <div class="fila" data-id="${i.id}" role="button" tabindex="0">
        <div>
          <div class="principal">${esc(nombreInsumo(i))} ${i.por_reponer ? '<span class="etiqueta rojo">Reponer</span>' : ''}</div>
          <div class="sec">${[alcanzaTxt(i), costoTxt(i)].filter(Boolean).join(' · ')}</div>
        </div>
        <div class="der"><div class="cant ${i.cantidad < 0 || i.por_reponer ? 'baja' : ''}">${cant(i.cantidad, i.unidad)}</div>
          <button type="button" class="mini" data-compra="${i.id}">+ Compra</button></div>
      </div>`;
    const basicos = insumos.filter(i => NOMBRES_BASICOS[i.tipo]);
    const frascos = insumos.filter(i => i.tipo === 'frasco');
    const esencias = insumos.filter(i => i.tipo === 'esencia');
    const reponer = insumos.filter(i => i.por_reponer || i.cantidad < 0);
    pintar(`
      ${PROXIMO}
      <div class="acciones" style="margin-top:12px"><button class="btn oro grande" id="compra">+ Registrar compra</button></div>
      ${reponer.length ? `<div class="alerta" style="margin-top:12px">Por reponer: ${reponer.map(i => esc(i.nombre)).join(', ')}</div>` : ''}
      <h2>Alcohol, fijador y potenciador</h2>
      <div class="lista">${basicos.map(fila).join('')}</div>
      <h2>Frascos</h2>
      <div class="lista">${frascos.map(fila).join('')}</div>
      <h2>Esencias (${esencias.length})</h2>
      <div class="acciones" style="margin:0 0 10px"><button class="btn" id="cargar">+ Cargar esencias que ya tengo</button></div>
      <input id="filtro" placeholder="Buscar esencia…" value="${esc(filtroEsencias)}" autocomplete="off">
      <div class="lista" id="esencias" style="margin-top:8px"></div>`, 'Inventario');
    const $esencias = document.getElementById('esencias');
    const pintarEsencias = () => {
      const t = normal(filtroEsencias);
      const vis = esencias.filter(e => !t || normal(e.nombre).includes(t) || normal(e.codigo).includes(t));
      $esencias.innerHTML = vis.map(fila).join('') ||
        `<p class="vacio">${esencias.length ? 'Ninguna coincide.' : 'Aún no hay esencias. Cárgalas con el botón de arriba.'}</p>`;
    };
    pintarEsencias();
    document.getElementById('filtro').addEventListener('input', e => {
      filtroEsencias = e.target.value;
      pintarEsencias();
    });
    const porId = id => insumos.find(i => i.id === Number(id));
    $vista.onclick = e => {
      const compra = e.target.closest('[data-compra]');
      if (compra) return hojaCompra(insumos, { insumo: porId(compra.dataset.compra) });
      const f = e.target.closest('.fila[data-id]');
      if (f) hojaInsumo(porId(f.dataset.id), insumos);
    };
    document.getElementById('compra').addEventListener('click', () => hojaCompra(insumos));
    document.getElementById('cargar').addEventListener('click', () => hojaCompra(insumos, { soloEsencia: true }));
  }

  /**
   * Registrar una compra (o cargar lo que ya se tenía). Con "Guardar y agregar otra"
   * el formulario se queda abierto para seguir cargando, conservando el proveedor.
   */
  async function hojaCompra(insumos, { insumo = null, soloEsencia = false, proveedor = '' } = {}) {
    await cargarCatalogo();
    let elegido = insumo;
    const fijos = insumos.filter(i => i.tipo !== 'esencia');
    abrirHoja(`
      <button class="cerrar" aria-label="Cerrar">×</button>
      <h3>${soloEsencia ? 'Cargar esencia que ya tengo' : 'Registrar compra'}</h3>
      <form id="fcomp">
        <label>${soloEsencia ? 'Esencia' : '¿Qué compraste?'}</label>
        ${insumo
          ? `<div class="elegida"><div class="principal">${esc(nombreInsumo(insumo))}</div><div class="sec">Tienes ${cant(insumo.cantidad, insumo.unidad)}</div></div>`
          : `${soloEsencia ? '' : `<div class="chips" id="fijos">${fijos.map(i => `<button type="button" data-id="${i.id}">${esc(i.nombre.replace('Frasco ', 'Frasco '))}</button>`).join('')}</div>
             <p class="ayuda" style="margin:12px 0 6px">o una esencia:</p>`}
             <div id="busc"></div>`}
        <div class="grid2">
          <div><label for="cantidad">Cantidad (<span id="uni">${insumo ? insumo.unidad : 'g'}</span>)</label>
            <input id="cantidad" inputmode="decimal" required placeholder="Ej. 100"></div>
          <div><label for="costo">${soloEsencia ? 'Cuánto pagaste (opcional)' : 'Cuánto pagaste en total'}</label>
            <input id="costo" inputmode="numeric" placeholder="$"></div>
        </div>
        <label for="proveedor">Proveedor (opcional)</label>
        <input id="proveedor" maxlength="120" value="${esc(proveedor)}" autocomplete="off">
        <p class="error" id="err" hidden></p>
        <div class="acciones">
          ${insumo ? '' : '<button class="btn oro" value="otra">Guardar y agregar otra</button>'}
          <button class="btn ${insumo ? 'oro' : ''}" value="fin">Guardar${insumo ? '' : ' y cerrar'}</button>
        </div>
      </form>`);
    const f = document.getElementById('fcomp');
    const $uni = document.getElementById('uni');
    const $busc = document.getElementById('busc');
    const $fijos = document.getElementById('fijos');
    const montarBuscador = () => buscadorEsencia($busc, insumos, e => {
      elegido = e;
      if (e) {
        $uni.textContent = 'g';
        $fijos?.querySelectorAll('button').forEach(b => b.classList.remove('activo'));
      }
    });
    if ($busc) montarBuscador();
    $fijos?.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      elegido = insumos.find(i => i.id === Number(b.dataset.id));
      $fijos.querySelectorAll('button').forEach(x => x.classList.toggle('activo', x === b));
      $uni.textContent = elegido.unidad;
      montarBuscador();
      f.cantidad.focus();
    }));
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const accion = e.submitter?.value || 'fin';
      const err = document.getElementById('err');
      const mostrar = m => {
        err.textContent = m;
        err.hidden = false;
      };
      if (!elegido) return mostrar(soloEsencia ? 'Elige o escribe la esencia.' : 'Elige qué compraste.');
      if (!f.cantidad.value.trim()) return mostrar('Escribe la cantidad.');
      const datos = {
        cantidad: f.cantidad.value.trim(),
        costo: f.costo.value.replace(/[^\d]/g, ''),
        proveedor: f.proveedor.value,
      };
      f.querySelectorAll('button').forEach(b => (b.disabled = true));
      try {
        if (elegido.id) {
          await api('POST', `/insumos/${elegido.id}/movimiento`, { tipo: 'compra', ...datos });
        } else {
          await api('POST', '/insumos', { nombre: elegido.nombre, codigo: elegido.codigo, ...datos });
        }
        aviso(`${elegido.nombre}: +${cant(datos.cantidad, elegido.unidad || 'g')}`);
        if (accion === 'otra') {
          const { insumos: nuevos } = await api('GET', '/insumos');
          refrescar();
          hojaCompra(nuevos, { soloEsencia, proveedor: datos.proveedor });
        } else {
          cerrarHoja();
          refrescar();
        }
      } catch (e2) {
        mostrar(e2.message);
        f.querySelectorAll('button').forEach(b => (b.disabled = false));
      }
    });
  }

  async function hojaInsumo(i, insumos) {
    const esEsencia = i.tipo === 'esencia';
    const esBasico = !!NOMBRES_BASICOS[i.tipo];
    abrirHoja(`
      <button class="cerrar" aria-label="Cerrar">×</button>
      <h3>${esc(nombreInsumo(i))}</h3>
      <div class="sec">Tienes <strong class="cant ${i.cantidad < 0 ? 'baja' : ''}">${cant(i.cantidad, i.unidad)}</strong> · Costo promedio: <strong>${costoTxt(i)}</strong></div>
      <div class="acciones"><button class="btn oro" id="comprar">+ Registrar compra</button></div>

      <form id="fa">
        <label for="real">Corregir: cantidad real que tienes (${i.unidad})</label>
        <div class="grid2"><input id="real" inputmode="decimal" placeholder="${num(i.cantidad)}"><button class="btn">Corregir</button></div>
      </form>

      <form id="fd">
        <h2>Datos</h2>
        ${esEsencia ? `<div class="grid2">
          <div><label for="codigo">Código</label><input id="codigo" maxlength="20" value="${esc(i.codigo || '')}"></div>
          <div><label for="nombre">Nombre</label><input id="nombre" maxlength="120" value="${esc(i.nombre)}"></div></div>` : ''}
        ${esBasico ? `<label for="unidad">Unidad</label>
          <select id="unidad"><option value="ml" ${i.unidad === 'ml' ? 'selected' : ''}>Mililitros (ml)</option>
          <option value="g" ${i.unidad === 'g' ? 'selected' : ''}>Gramos (g)</option></select>` : ''}
        <div class="grid2">
          <div><label for="minimo">Avisar con (${i.unidad}) o menos</label>
            <input id="minimo" inputmode="decimal" value="${i.minimo || ''}" placeholder="0 = sin aviso"></div>
          <div><label for="cu">Costo por ${porUnidad(i.unidad)} ($)</label>
            <input id="cu" inputmode="decimal" value="${i.costo_unitario ? Math.round(i.costo_unitario * 100) / 100 : ''}" placeholder="0"></div>
        </div>
        <p class="ayuda">El costo se calcula solo con cada compra. Cámbialo a mano solo si lo que ya tenías no tiene costo.</p>
        <div class="acciones"><button class="btn">Guardar datos</button>
        ${esEsencia ? '<button type="button" class="btn peligro" id="quitar">Quitar esencia del inventario</button>' : ''}</div>
      </form>
      <h2>Últimos movimientos</h2>
      <div class="historial" id="hist">Cargando…</div>`);

    const recargar = async msg => {
      cerrarHoja();
      aviso(msg);
      await vistaInventario();
    };
    document.getElementById('comprar').addEventListener('click', () => hojaCompra(insumos, { insumo: i }));
    document.getElementById('fa').addEventListener('submit', async e => {
      e.preventDefault();
      if (e.target.real.value === '') return;
      try {
        await api('POST', `/insumos/${i.id}/movimiento`, { tipo: 'corregir', cantidad: e.target.real.value });
        recargar('Cantidad corregida');
      } catch (e2) {
        fallo(e2);
      }
    });
    document.getElementById('fd').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target;
      const datos = { minimo: f.minimo.value || 0, costo_unitario: f.cu.value.trim() || 0 };
      if (esEsencia) Object.assign(datos, { codigo: f.codigo.value, nombre: f.nombre.value });
      if (esBasico) datos.unidad = f.unidad.value;
      try {
        await api('PATCH', `/insumos/${i.id}`, datos);
        recargar('Datos guardados');
      } catch (e2) {
        fallo(e2);
      }
    });
    document.getElementById('quitar')?.addEventListener('click', async () => {
      if (!confirm(`¿Quitar ${i.nombre} del inventario? Su historial y ventas se conservan.`)) return;
      try {
        await api('DELETE', `/insumos/${i.id}`);
        recargar('Esencia quitada');
      } catch (e2) {
        fallo(e2);
      }
    });

    try {
      const { movimientos } = await api('GET', `/insumos/${i.id}/historial`);
      const motivos = { preparacion: 'Preparación', deshacer: 'Deshacer', compra: 'Compra', ajuste: 'Corrección' };
      const $h = document.getElementById('hist');
      if ($h) {
        $h.innerHTML = movimientos.map(m => {
          const detalle = [
            m.tamano_ml ? `${m.tamano_ml} ml` : '',
            m.motivo === 'compra' && m.costo !== null ? pesos(m.costo) : '',
            m.proveedor ? esc(m.proveedor) : '',
            m.nota ? esc(m.nota) : '',
          ].filter(Boolean).join(' · ');
          return `<div><span>${fechaCorta(m.fecha)} · ${motivos[m.motivo]}${detalle ? ' · ' + detalle : ''}</span>
            <span class="${m.delta < 0 ? 'cant baja' : 'cant'}">${m.delta > 0 ? '+' : ''}${cant(m.delta, i.unidad)}</span></div>`;
        }).join('') || 'Sin movimientos todavía.';
      }
    } catch {
      /* el historial es opcional */
    }
  }

  // ---------- Resumen ----------
  const nombreMes = m => {
    const [a, mm] = m.split('-').map(Number);
    const t = new Date(a, mm - 1, 15).toLocaleDateString('es-CO', { month: 'long', year: 'numeric' });
    return t.charAt(0).toUpperCase() + t.slice(1);
  };

  const CATEGORIAS = {
    gasto: ['Bolsas / tela', 'Cinta', 'Hilo', 'Papel y etiquetas', 'Tinta', 'Envíos', 'Publicidad'],
    ingreso: ['Ventas anteriores', 'Saldo inicial'],
  };

  // Registrar un gasto (empaques, envíos…) o un ingreso que no es una venta del panel.
  async function hojaCaja(tipo, { categoria = '', fecha = hoy() } = {}) {
    let usadas = [];
    try {
      usadas = (await api('GET', `/caja?tipo=${tipo}&mes=${hoy().slice(0, 7)}`)).categorias; // todas las usadas
    } catch {
      /* sin sugerencias */
    }
    const base = CATEGORIAS[tipo];
    const extra = usadas.filter(c => c.tipo === tipo && !base.includes(c.categoria)).map(c => c.categoria);
    const opciones = [...base, ...extra];
    const esGasto = tipo === 'gasto';
    abrirHoja(`
      <button class="cerrar" aria-label="Cerrar">×</button>
      <h3>${esGasto ? 'Registrar gasto' : 'Registrar ingreso'}</h3>
      <p class="ayuda" style="margin-top:0">${esGasto
        ? 'Lo que no es esencia, alcohol, fijador, potenciador ni frascos: bolsas, tela, cinta, papel, tinta, envíos…'
        : 'Dinero que entró y no está como venta en el panel, por ejemplo lo que vendiste antes de empezar a usarlo.'}</p>
      <form id="fcaja">
        <label>Categoría</label>
        <div class="chips" id="cats">
          ${opciones.map(c => `<button type="button" data-c="${esc(c)}" class="${c === categoria ? 'activo' : ''}">${esc(c)}</button>`).join('')}
          <button type="button" data-c="" class="${categoria && !opciones.includes(categoria) ? 'activo' : ''}">Otro…</button>
        </div>
        <input id="catotra" maxlength="60" placeholder="Escribe la categoría" ${categoria && !opciones.includes(categoria) ? `value="${esc(categoria)}"` : 'hidden'} style="margin-top:8px">
        <div class="grid2">
          <div><label for="monto">${esGasto ? 'Cuánto pagaste' : 'Cuánto entró'}</label>
            <input id="monto" inputmode="numeric" required placeholder="$"></div>
          <div><label for="fecha">Fecha</label><input id="fecha" type="date" value="${esc(fecha)}" max="${hoy()}" required></div>
        </div>
        <label for="descripcion">Detalle (opcional)</label>
        <input id="descripcion" maxlength="200" placeholder="${esGasto ? 'Ej. 2 metros de tela, 50 etiquetas' : 'Ej. ventas de noviembre'}">
        ${esGasto ? '<label for="proveedor">Proveedor (opcional)</label><input id="proveedor" maxlength="120" autocomplete="off">' : ''}
        <p class="error" id="err" hidden></p>
        <div class="acciones">
          <button class="btn oro" value="otra">Guardar y agregar otro</button>
          <button class="btn" value="fin">Guardar y cerrar</button>
        </div>
      </form>`);
    const f = document.getElementById('fcaja');
    const $otra = document.getElementById('catotra');
    let elegida = categoria;
    document.getElementById('cats').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      document.querySelectorAll('#cats button').forEach(x => x.classList.toggle('activo', x === b));
      elegida = b.dataset.c;
      $otra.hidden = !!elegida;
      (elegida ? f.monto : $otra).focus();
    });
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const accion = e.submitter?.value || 'fin';
      const err = document.getElementById('err');
      const mostrar = m => {
        err.textContent = m;
        err.hidden = false;
      };
      const cat = elegida || $otra.value.trim();
      if (!cat) return mostrar('Elige o escribe la categoría.');
      const monto = f.monto.value.replace(/[^\d]/g, '');
      if (!monto || Number(monto) <= 0) return mostrar('Escribe el valor.');
      f.querySelectorAll('button').forEach(b => (b.disabled = true));
      try {
        await api('POST', '/caja', {
          tipo, categoria: cat, monto, fecha: f.fecha.value,
          descripcion: f.descripcion.value, proveedor: f.proveedor?.value,
        });
        aviso(`${esGasto ? 'Gasto' : 'Ingreso'} guardado: ${pesos(monto)}`);
        refrescar();
        if (accion === 'otra') hojaCaja(tipo, { categoria: cat, fecha: f.fecha.value });
        else cerrarHoja();
      } catch (e2) {
        mostrar(e2.message);
        f.querySelectorAll('button').forEach(b => (b.disabled = false));
      }
    });
  }

  // Selector de mes compartido por Resumen y Finanzas.
  const selectorMes = (meses, mes) => `
      <div class="selector-mes">
        <button class="${mes ? '' : 'activo'}" data-mes="">General</button>
        ${meses.map(m => `<button class="${m.mes === mes ? 'activo' : ''}" data-mes="${m.mes}">${nombreMes(m.mes)}</button>`).join('')}
      </div>`;

  async function vistaResumen(mesParam) {
    const mes = mesParam && /^\d{4}-\d{2}$/.test(mesParam) ? mesParam : null;
    pintar('<p class="cargando">Calculando…</p>', 'Resumen');
    let d;
    try {
      d = await api('GET', `/resumen${mes ? '?mes=' + mes : ''}`);
    } catch (e) {
      return fallo(e);
    }
    const v = d.ventas;
    const o = d.otros;
    const margen = v.total > 0 ? Math.round((v.ganancia / v.total) * 100) : 0;
    const listaPerfumes = lista => {
      const orden = [...lista].sort((a, b) => ordenPerfume === 'ganancia'
        ? b.ganancia - a.ganancia || b.n - a.n
        : b.n - a.n || b.ganancia - a.ganancia);
      const max = Math.max(1, ...orden.map(e => (ordenPerfume === 'ganancia' ? Math.max(e.ganancia, 0) : e.n)));
      return orden.map((e, i) => {
        const tam = [[30, e.n30], [50, e.n50], [100, e.n100]].filter(t => t[1]).map(t => `${t[0]} ml ×${t[1]}`).join(' · ');
        const valor = ordenPerfume === 'ganancia' ? Math.max(e.ganancia, 0) : e.n;
        return `
        <div class="tarjeta" style="margin:0;padding:11px 14px">
          <div style="display:flex;justify-content:space-between;gap:10px">
            <div><strong>${i + 1}.</strong> ${esc(nombreInsumo(e))}
              <div class="sec">${e.n} ${e.n === 1 ? 'vendida' : 'vendidas'} · ${tam}</div></div>
            <div class="der" style="text-align:right">
              <div style="font-weight:700;color:var(--${e.ganancia < 0 ? 'rojo' : 'verde'})">${pesos(e.ganancia)}</div>
              <div class="sec">de ${pesos(e.total)}${e.margen !== null ? ` · ${e.margen}%` : ''}</div></div>
          </div>
          <div class="barra-top" style="width:${Math.max(2, Math.round((valor / max) * 100))}%"></div>
          ${e.sin_costo ? `<div class="sec" style="margin-top:4px">${e.sin_costo} sin costo registrado: la ganancia real es menor</div>` : ''}
        </div>`;
      }).join('');
    };
    const NIVELES = { ya: ['rojo', 'Comprar ya'], pronto: ['oro', 'Pronto'], bien: ['verde', 'Alcanza'] };
    const tarjetaPrioridad = e => {
      const [clase, texto] = NIVELES[e.nivel];
      const queda = e.disponible < 0
        ? `<span style="color:var(--rojo)">Faltan ${num(-e.disponible)} g para lo pendiente</span>`
        : `Quedan ${num(e.disponible)} g${e.alcanza !== null ? ` · alcanza para ${e.alcanza} de 50 ml` : ''}${e.dias === null ? '' : e.dias > 90 ? ' · más de 3 meses' : ` · ~${e.dias} días`}`;
      return `
        <div class="tarjeta" style="margin:0;padding:11px 14px">
          <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
            <strong>${esc(nombreInsumo(e))}</strong><span class="etiqueta ${clase}">${texto}</span>
          </div>
          <div class="sec" style="margin-top:4px">${queda}</div>
          <div class="sec">Vendidas en 60 días: ${e.vendidas}${e.pendientes ? ` · por preparar: ${e.pendientes}` : ''}</div>
          ${e.sugerido ? `<div style="margin-top:4px">Comprar unos <strong>${num(e.sugerido)} g</strong>${e.costo_estimado ? ` <span class="sec">(~${pesos(e.costo_estimado)})</span>` : ''}</div>` : ''}
        </div>`;
    };
    const tamanos = [30, 50, 100].map(ml => d.porTamano.find(t => t.tamano_ml === ml) || { tamano_ml: ml, n: 0, total: 0 });
    pintar(`
      ${selectorMes(d.porMes, mes)}
      <h2>${mes ? nombreMes(mes) : 'Todo el tiempo'}</h2>
      <div class="kpis">
        <div class="kpi destacado"><div class="t">Ganancia</div>
          <div class="v ${v.ganancia < 0 ? 'neg' : ''}">${pesos(v.ganancia)}</div>
          <div class="s">${v.total > 0 ? `Margen ${margen}% · ventas − costo de lo vendido − otros gastos` : 'Aún no hay lociones preparadas en este período'}</div></div>
        <div class="kpi"><div class="t">Ventas preparadas</div><div class="v">${pesos(v.total)}</div><div class="s">${v.n} ${v.n === 1 ? 'loción' : 'lociones'}</div></div>
        <div class="kpi"><div class="t">Costo de lo vendido</div><div class="v">${pesos(v.costo)}</div><div class="s">esencias, insumos, frascos y merma</div></div>
        <div class="kpi"><div class="t">Otros gastos</div><div class="v">${pesos(o.gastos)}</div><div class="s">publicidad, envíos… (el empaque va en el costo)</div></div>
        <div class="kpi"><div class="t">Pendientes</div><div class="v">${d.pendientes.n}</div><div class="s">por preparar · ${pesos(d.pendientes.total)}</div></div>
      </div>
      ${v.sin_costo ? `<p class="ayuda">${v.sin_costo} ${v.sin_costo === 1 ? 'loción no tiene' : 'lociones no tienen'} costo registrado (se prepararon sin costos en el inventario), así que la ganancia real es algo menor.</p>` : ''}
      <a class="fila" href="#finanzas${mes ? '/' + mes : ''}" style="margin-top:10px">
        <div><div class="principal">💰 Entradas y salidas de dinero</div><div class="sec">Todo lo que entró y salió, en Finanzas</div></div>
        <div class="der">›</div></a>

      <h2>Ganancia por perfume</h2>
      ${d.porPerfume.length ? `
        <div class="pestanas" style="grid-template-columns:1fr 1fr">
          <button data-orden="n" class="${ordenPerfume === 'n' ? 'activo' : ''}">Más vendidos</button>
          <button data-orden="ganancia" class="${ordenPerfume === 'ganancia' ? 'activo' : ''}">Más ganancia</button>
        </div>
        <div class="lista" id="perfumes">${listaPerfumes(d.porPerfume)}</div>`
        : '<p class="vacio">Sin lociones preparadas en este período.</p>'}

      <h2>Qué comprar primero</h2>
      ${d.prioridad.length ? `<div class="lista">${d.prioridad.slice(0, 25).map(tarjetaPrioridad).join('')}</div>
        <p class="ayuda">Según lo que se vendió en los últimos 60 días, lo que queda en bodega y las lociones por preparar.
        Lo sugerido alcanza para unos 30 días (mínimo 3 lociones de 50 ml).</p>`
        : '<p class="vacio">Cuando registres ventas, aquí verás qué esencias conviene comprar primero.</p>'}

      <h2>Por tamaño</h2>
      <div class="kpis" style="grid-template-columns:repeat(3,1fr)">
        ${tamanos.map(t => `<div class="kpi"><div class="t">${t.tamano_ml} ml</div><div class="v">${t.n}</div><div class="s">${pesos(t.total)}</div></div>`).join('')}
      </div>

      <h2>Inventario</h2>
      <div class="kpi"><div class="t">Valor de lo que tienes en bodega</div><div class="v">${pesos(d.inventario.valor)}</div>
        <div class="s">según el costo promedio de cada insumo</div></div>
      ${d.inventario.reponer.length ? `<div class="alerta" style="margin-top:10px"><strong>Por reponer:</strong>
        ${d.inventario.reponer.map(r => `${esc(nombreInsumo(r))} (${cant(r.cantidad, r.unidad)})`).join(', ')}</div>` : ''}

      ${mes ? '' : `
        <h2>Ganancia mes a mes</h2>
        <div class="tarjeta" style="overflow-x:auto">
          <table class="tabla">
            <thead><tr><th>Mes</th><th>Ventas</th><th>Costo</th><th>Otros gastos</th><th>Ganancia</th></tr></thead>
            <tbody>${d.porMes.map(m => `<tr data-mes="${m.mes}" style="cursor:pointer">
              <td>${nombreMes(m.mes)}<div class="sec">${m.n} lociones</div></td>
              <td>${pesos(m.total)}</td><td>${pesos(m.costo)}</td><td>${pesos(m.gastos)}</td>
              <td style="color:${m.ganancia < 0 ? 'var(--rojo)' : 'var(--verde)'}">${pesos(m.ganancia)}</td></tr>`).join('')}</tbody>
          </table>
        </div>`}`, 'Resumen');
    $vista.onclick = e => {
      const ord = e.target.closest('[data-orden]');
      if (ord) {
        ordenPerfume = ord.dataset.orden;
        ord.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('activo', b === ord));
        document.getElementById('perfumes').innerHTML = listaPerfumes(d.porPerfume);
        return;
      }
      const b = e.target.closest('[data-mes]');
      if (b) location.hash = b.dataset.mes ? `#resumen/${b.dataset.mes}` : '#resumen';
    };
  }

  // ---------- Finanzas ----------
  let filtroFinanzas = 'todo';

  async function vistaFinanzas(mesParam) {
    const mes = mesParam && /^\d{4}-\d{2}$/.test(mesParam) ? mesParam : null;
    pintar('<p class="cargando">Cargando finanzas…</p>', 'Finanzas');
    let d;
    try {
      d = await api('GET', `/finanzas${mes ? '?mes=' + mes : ''}`);
    } catch (e) {
      return fallo(e);
    }
    const desglose = (c, total, color) => `
      <div class="tarjeta" style="margin:0;padding:11px 14px">
        <div style="display:flex;justify-content:space-between;gap:8px">
          <span>${esc(c.categoria)} <span class="sec">· ${c.n}</span></span>
          <strong style="color:var(--${color})">${pesos(c.total)}
            <span class="sec" style="font-weight:400">${total > 0 ? Math.round((c.total / total) * 100) : 0}%</span></strong>
        </div>
        <div class="barra-top" style="background:var(--${color});width:${total > 0 ? Math.max(2, Math.round((c.total / total) * 100)) : 0}%"></div>
      </div>`;
    const ICONOS = { venta: '🧾', compra: '🧪', gasto: '📦', ingreso: '💵' };
    // Movimientos agrupados por día, con el neto de cada día.
    const libro = () => {
      const lista = d.movimientos.filter(m => filtroFinanzas === 'todo' || (filtroFinanzas === 'entradas') === m.entra);
      if (!lista.length) return '<p class="vacio">Nada en este período.</p>';
      const dias = [];
      for (const m of lista) {
        if (!dias.length || dias[dias.length - 1].fecha !== m.fecha) dias.push({ fecha: m.fecha, items: [] });
        dias[dias.length - 1].items.push(m);
      }
      return dias.map(dia => {
        const neto = dia.items.reduce((s, m) => s + (m.entra ? m.monto : -m.monto), 0);
        return `
        <div class="dia">
          <div class="dia-cab"><span>${fechaLarga(dia.fecha)}</span>
            <span style="color:var(--${neto < 0 ? 'rojo' : 'verde'})">${neto > 0 ? '+' : ''}${pesos(neto)}</span></div>
          ${dia.items.map(m => `
            <div class="mov">
              <span class="ico">${ICONOS[m.clase]}</span>
              <div class="txt"><div>${esc(m.titulo)}</div>${m.detalle ? `<div class="sec">${esc(m.detalle)}</div>` : ''}</div>
              <div class="der">
                <strong style="color:var(--${m.entra ? 'verde' : 'rojo'})">${m.entra ? '+' : '−'}${pesos(m.monto)}</strong>
                ${m.clase === 'gasto' || m.clase === 'ingreso' ? `<button class="mini-borrar" data-borrar="${m.id}" aria-label="Borrar">×</button>` : ''}
                ${m.clase === 'venta' ? `<a class="mini-ir" href="#venta/${m.id}" aria-label="Ver venta">›</a>` : ''}
              </div>
            </div>`).join('')}
        </div>`;
      }).join('');
    };

    pintar(`
      ${selectorMes(d.porMes, mes)}
      ${PROXIMO}
      <div class="kpis" style="margin-top:12px">
        <div class="kpi"><div class="t">Entró</div><div class="v" style="color:var(--verde)">${pesos(d.entro)}</div></div>
        <div class="kpi"><div class="t">Salió</div><div class="v" style="color:var(--rojo)">${pesos(d.salio)}</div></div>
        <div class="kpi destacado"><div class="t">${mes ? `Quedó en ${nombreMes(mes).split(' ')[0].toLowerCase()}` : 'Saldo total'}</div>
          <div class="v ${d.saldo < 0 ? 'neg' : ''}">${pesos(d.saldo)}</div>
          <div class="s">${mes ? `Caja acumulada al final del mes: <strong>${pesos(d.acumulado)}</strong>` : 'todo lo que entró menos todo lo que salió'}</div></div>
      </div>
      <div class="acciones" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px">
        <button class="btn" data-caja="ingreso">+ Ingreso</button>
        <button class="btn" data-caja="gasto">− Gasto</button>
        <button class="btn" data-compra style="grid-column:span 2">🧪 Compra de insumos (esencias, frascos, alcohol…)</button>
      </div>
      ${d.pedidos.n ? `<a class="fila" href="#ventas" style="margin-top:12px">
        <div><div class="principal">📋 ${d.pedidos.n} ${d.pedidos.n === 1 ? 'pedido' : 'pedidos'} por preparar</div>
          <div class="sec">Sin pagar todavía: no se cuentan como ingreso</div></div>
        <div class="der" style="color:var(--oro-claro);font-weight:700">${pesos(d.pedidos.total)}</div></a>` : ''}
      ${d.porCobrar.length ? `<details class="proximo" style="margin-top:12px">
        <summary><span>💳 Por cobrar</span>
          <span class="etiqueta oro">${d.porCobrar.length} · ${pesos(d.porCobrar.reduce((s, v) => s + v.precio, 0))}</span></summary>
        ${d.porCobrar.map(v => `
          <div class="mov">
            <div class="txt"><div>${esc(nombreEsencia({ ...v, esencia: v.nombre }))} ${v.tamano_ml} ml</div>
              <div class="sec">${fechaCorta(v.fecha)} · ${v.estado === 'entregada' ? 'entregada' : 'preparada'}${v.cliente ? ' · ' + esc(v.cliente) : ''}</div></div>
            <div class="der" style="flex-direction:column;align-items:flex-end">
              <strong>${pesos(v.precio)}</strong>
              <button class="pago" data-pago-venta="${v.id}" data-pagada="0">○ Sin pagar</button>
            </div>
          </div>`).join('')}
        <p class="ayuda" style="padding:0 14px 10px">Lociones preparadas o entregadas que aún no te pagan. Toca el chulito cuando te paguen y pasa a "Entró".</p>
      </details>` : ''}
      ${d.sinCosto.length ? `<div class="alerta info" style="margin-top:12px">
        <strong>${d.sinCosto.length} ${d.sinCosto.length === 1 ? 'compra no tiene' : 'compras no tienen'} valor</strong> y no se cuentan como salida. Toca para ponerle lo que pagaste:
        <div class="lista" style="margin-top:8px">${d.sinCosto.map(c => `
          <button class="fila" data-sincosto="${c.id}" style="padding:10px 12px">
            <div><div>${esc(nombreInsumo(c))}</div><div class="sec">${fechaCorta(c.fecha)} · ${cant(c.cantidad, c.unidad)}${c.proveedor ? ' · ' + esc(c.proveedor) : ''}</div></div>
            <div class="der" style="color:var(--oro-claro)">Poner valor</div></button>`).join('')}</div></div>` : ''}

      <h2>¿De dónde entró?</h2>
      ${d.entradas.length ? `<div class="lista">${d.entradas.map(c => desglose(c, d.entro, 'verde')).join('')}</div>`
        : '<p class="vacio">No ha entrado dinero en este período.</p>'}

      <h2>¿En qué se gastó?</h2>
      ${d.salidas.length ? `<div class="lista">${d.salidas.map(c => desglose(c, d.salio, 'rojo')).join('')}</div>`
        : '<p class="vacio">No hay salidas con valor en este período.</p>'}

      <h2>Movimientos</h2>
      <div class="pestanas">
        <button data-filtro="todo" class="${filtroFinanzas === 'todo' ? 'activo' : ''}">Todo</button>
        <button data-filtro="entradas" class="${filtroFinanzas === 'entradas' ? 'activo' : ''}">Entradas</button>
        <button data-filtro="salidas" class="${filtroFinanzas === 'salidas' ? 'activo' : ''}">Salidas</button>
      </div>
      <div id="libro">${libro()}</div>

      ${mes ? '' : `
        <h2>Mes a mes</h2>
        <div class="tarjeta" style="overflow-x:auto">
          <table class="tabla">
            <thead><tr><th>Mes</th><th>Entró</th><th>Salió</th><th>Quedó</th><th>Caja</th></tr></thead>
            <tbody>${d.porMes.map(m => `<tr data-mes="${m.mes}" style="cursor:pointer">
              <td>${nombreMes(m.mes)}</td>
              <td style="color:var(--verde)">${pesos(m.entro)}</td><td style="color:var(--rojo)">${pesos(m.salio)}</td>
              <td style="color:var(--${m.saldo < 0 ? 'rojo' : 'verde'})">${pesos(m.saldo)}</td>
              <td>${pesos(m.acumulado)}</td></tr>`).join('')}</tbody>
          </table>
          <p class="ayuda">Caja = lo acumulado desde el comienzo hasta el final de ese mes.</p>
        </div>`}`, 'Finanzas');

    $vista.onclick = async e => {
      const caja = e.target.closest('[data-caja]');
      if (caja) return hojaCaja(caja.dataset.caja);
      if (e.target.closest('[data-compra]')) {
        try {
          const { insumos } = await api('GET', '/insumos');
          hojaCompra(insumos);
        } catch (e2) {
          fallo(e2);
        }
        return;
      }
      const filtro = e.target.closest('[data-filtro]');
      if (filtro) {
        filtroFinanzas = filtro.dataset.filtro;
        filtro.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('activo', b === filtro));
        document.getElementById('libro').innerHTML = libro();
        return;
      }
      const sc = e.target.closest('[data-sincosto]');
      if (sc) return hojaValorCompra(d.sinCosto.find(c => c.id === Number(sc.dataset.sincosto)));
      const borrar = e.target.closest('[data-borrar]');
      if (borrar) {
        const r = d.movimientos.find(x => (x.clase === 'gasto' || x.clase === 'ingreso') && x.id === Number(borrar.dataset.borrar));
        if (!r || !confirm(`¿Borrar ${r.clase === 'gasto' ? 'el gasto' : 'el ingreso'} "${r.titulo}" de ${pesos(r.monto)}?`)) return;
        try {
          await api('DELETE', `/caja/${r.id}`);
          aviso('Registro borrado');
          vistaFinanzas(mes);
        } catch (e2) {
          fallo(e2);
        }
        return;
      }
      const b = e.target.closest('[data-mes]');
      if (b) location.hash = b.dataset.mes ? `#finanzas/${b.dataset.mes}` : '#finanzas';
    };
  }

  function hojaValorCompra(c) {
    if (!c) return;
    abrirHoja(`
      <button class="cerrar" aria-label="Cerrar">×</button>
      <h3>¿Cuánto pagaste?</h3>
      <div class="sec">${esc(nombreInsumo(c))} · ${cant(c.cantidad, c.unidad)} · ${fechaCorta(c.fecha)}</div>
      <form id="fvc">
        <label for="costo">Valor total de esa compra</label>
        <input id="costo" inputmode="numeric" required placeholder="$">
        <p class="ayuda">También se actualiza el costo promedio del insumo.</p>
        <div class="acciones"><button class="btn oro">Guardar</button></div>
      </form>`);
    document.getElementById('fvc').addEventListener('submit', async e => {
      e.preventDefault();
      const costo = e.target.costo.value.replace(/[^\d]/g, '');
      if (!costo) return;
      try {
        await api('PATCH', `/movimientos/${c.id}`, { costo });
        cerrarHoja();
        aviso('Valor guardado');
        refrescar();
      } catch (e2) {
        fallo(e2);
      }
    });
  }

  // ---------- Recetas ----------
  async function vistaRecetas() {
    pintar('<p class="cargando">Cargando recetas…</p>', 'Recetas');
    let datos;
    try {
      datos = await api('GET', '/recetas');
    } catch (e) {
      return fallo(e);
    }
    const u = datos.unidades;
    const campo = (r, c, etiqueta, unidad) => `
      <div><label for="${c}-${r.tamano_ml}">${etiqueta} (${unidad})</label>
      <input id="${c}-${r.tamano_ml}" data-ml="${r.tamano_ml}" data-c="${c}" inputmode="decimal" value="${r[c] || ''}" placeholder="0"></div>`;
    pintar(`
      <p class="ayuda">Cuánto lleva cada loción según el tamaño del frasco. Esto es lo que aparece en el checklist y se descuenta del inventario al preparar.</p>
      <p class="ayuda">La <strong>merma</strong> también se descuenta y entra en el costo de la loción: el alcohol que usas para limpiar los implementos y el % que se evapora o se pierde al mezclar y envasar (se aplica a esencia, fijador, potenciador y alcohol).</p>
      <form id="fr">
        ${datos.recetas.map(r => `
          <div class="tarjeta">
            <h2>Frasco de ${r.tamano_ml} ml</h2>
            <div class="grid2">
              ${campo(r, 'esencia', 'Esencia', 'g')}
              ${campo(r, 'alcohol', 'Alcohol', u.alcohol)}
              ${campo(r, 'fijador', 'Fijador', u.fijador)}
              ${campo(r, 'potenciador', 'Potenciador', u.potenciador)}
            </div>
            <div class="sec" style="margin-top:14px;color:var(--oro-claro)">Merma (no va en el frasco, pero se gasta)</div>
            <div class="grid2">
              ${campo(r, 'merma_alcohol', 'Alcohol para limpiar', u.alcohol)}
              ${campo(r, 'merma_pct', 'Evaporación / pérdida', '%')}
            </div>
            <label for="precio-${r.tamano_ml}">Precio de venta</label>
            <input id="precio-${r.tamano_ml}" data-ml="${r.tamano_ml}" data-c="precio" inputmode="numeric" value="${r.precio || ''}">
          </div>`).join('')}
        <div class="acciones"><button class="btn oro grande">Guardar recetas</button></div>
      </form>

      <h2 id="empaque">Empaque por loción</h2>
      <p class="ayuda">Bolsa, cinta, hilo, logos, etiqueta, tarjeta, tinta… Pon <strong>lo que pagas</strong> (el metro, la hoja, el tubo)
        y <strong>para cuántas lociones rinde</strong>. Se suma al costo de cada loción que prepares.</p>
      <div id="empaques"><p class="cargando">Cargando…</p></div>`, 'Recetas');
    cargarEmpaques();
    document.getElementById('fr').addEventListener('submit', async e => {
      e.preventDefault();
      const porTamano = {};
      e.target.querySelectorAll('input[data-ml]').forEach(inp => {
        const ml = Number(inp.dataset.ml);
        porTamano[ml] = porTamano[ml] || { tamano_ml: ml };
        porTamano[ml][inp.dataset.c] = inp.value.trim();
      });
      try {
        await api('PUT', '/recetas', { recetas: Object.values(porTamano) });
        aviso('Recetas guardadas');
      } catch (e2) {
        fallo(e2);
      }
    });
  }

  async function cargarEmpaques() {
    const $e = document.getElementById('empaques');
    let d;
    try {
      d = await api('GET', '/empaques');
    } catch (e) {
      return fallo(e);
    }
    let lista = d.empaques.map(e => ({ nombre: e.nombre, costo: e.costo || '', rinde: e.rinde || '', tamanos: e.tamanos }));
    const porLocion = e => (Number(e.costo) > 0 && Number(e.rinde) > 0 ? Number(e.costo) / Number(e.rinde) : 0);
    const totales = () => [30, 50, 100].map(ml => ({
      ml, total: lista.filter(e => e.tamanos.includes(ml)).reduce((s, e) => s + porLocion(e), 0),
    }));
    const pintarTotales = () => {
      document.getElementById('emp-total').innerHTML = totales()
        .map(t => `<div class="kpi"><div class="t">${t.ml} ml</div><div class="v">${pesos(t.total)}</div></div>`).join('');
      lista.forEach((e, i) => {
        const $c = document.getElementById(`emp-c-${i}`);
        if ($c) $c.innerHTML = porLocion(e) ? `${pesos(porLocion(e))} por loción` : '<span style="color:var(--rojo)">Falta precio o rinde</span>';
      });
    };
    const pintarLista = () => {
      $e.innerHTML = `
        <div class="kpis" id="emp-total" style="grid-template-columns:repeat(3,1fr)"></div>
        <p class="ayuda" style="margin-top:6px">Costo de empaque por loción según el tamaño.</p>
        <div class="lista" style="margin-top:10px">${lista.map((e, i) => `
          <div class="tarjeta" style="margin:0">
            <div style="display:flex;gap:8px;align-items:center">
              <input data-i="${i}" data-c="nombre" value="${esc(e.nombre)}" maxlength="80" style="flex:1">
              <button type="button" class="mini-borrar" data-quitar="${i}" aria-label="Quitar">×</button>
            </div>
            <div class="grid2">
              <div><label>Lo que pagas ($)</label><input data-i="${i}" data-c="costo" inputmode="numeric" value="${e.costo}" placeholder="$"></div>
              <div><label>Rinde para (lociones)</label><input data-i="${i}" data-c="rinde" inputmode="decimal" value="${e.rinde}" placeholder="0"></div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;gap:8px">
              <div class="chips" style="grid-template-columns:repeat(3,52px);gap:6px">${[30, 50, 100].map(ml => `
                <button type="button" data-i="${i}" data-ml="${ml}" class="${e.tamanos.includes(ml) ? 'activo' : ''}" style="padding:7px 0;font-size:.8rem">${ml}</button>`).join('')}</div>
              <div class="sec" id="emp-c-${i}" style="text-align:right"></div>
            </div>
          </div>`).join('')}</div>
        <div class="acciones">
          <button type="button" class="btn" id="emp-agregar">+ Agregar otro empaque</button>
          <button type="button" class="btn oro grande" id="emp-guardar">Guardar empaque</button>
        </div>`;
      pintarTotales();
    };
    pintarLista();
    $e.addEventListener('input', ev => {
      const t = ev.target;
      if (t.dataset.i === undefined || !t.dataset.c) return;
      lista[Number(t.dataset.i)][t.dataset.c] = t.dataset.c === 'costo' ? t.value.replace(/[^\d]/g, '') : t.value;
      pintarTotales();
    });
    $e.addEventListener('click', async ev => {
      const chip = ev.target.closest('[data-ml]');
      if (chip) {
        const e = lista[Number(chip.dataset.i)];
        const ml = Number(chip.dataset.ml);
        e.tamanos = e.tamanos.includes(ml) ? e.tamanos.filter(x => x !== ml) : [...e.tamanos, ml];
        chip.classList.toggle('activo', e.tamanos.includes(ml));
        return pintarTotales();
      }
      const quitar = ev.target.closest('[data-quitar]');
      if (quitar) {
        lista.splice(Number(quitar.dataset.quitar), 1);
        return pintarLista();
      }
      if (ev.target.id === 'emp-agregar') {
        lista.push({ nombre: '', costo: '', rinde: '', tamanos: [30, 50, 100] });
        pintarLista();
        $e.querySelector(`[data-i="${lista.length - 1}"][data-c="nombre"]`).focus();
        return;
      }
      if (ev.target.id === 'emp-guardar') {
        try {
          const r = await api('PUT', '/empaques', { empaques: lista.filter(e => e.nombre.trim()) });
          lista = r.empaques.map(e => ({ nombre: e.nombre, costo: e.costo || '', rinde: e.rinde || '', tamanos: e.tamanos }));
          pintarLista();
          aviso('Empaque guardado');
        } catch (e2) {
          fallo(e2);
        }
      }
    });
  }

  // ---------- Más ----------
  function vistaMas() {
    pintar(`
      <h2>Recetas</h2>
      <a class="fila" href="#recetas">
        <div><div class="principal">⚖️ Recetas, merma y empaque</div><div class="sec">Fórmula de cada tamaño, merma, empaque y precio de venta</div></div>
        <div class="der">›</div></a>

      <h2>Copia de seguridad</h2>
      <p class="ayuda">Descarga todos tus datos (ventas, inventario y recetas). Guárdala en tu Drive o correo de vez en cuando.</p>
      <div class="acciones"><a class="btn" href="/api/admin/respaldo" download>⬇️ Descargar copia de seguridad</a></div>

      <h2>Cambiar contraseña</h2>
      <form id="fp">
        <label for="actual">Contraseña actual</label><input id="actual" type="password" autocomplete="current-password" required>
        <label for="nueva">Nueva contraseña (mínimo 8)</label><input id="nueva" type="password" autocomplete="new-password" minlength="8" required>
        <label for="nueva2">Repite la nueva</label><input id="nueva2" type="password" autocomplete="new-password" minlength="8" required>
        <div class="acciones"><button class="btn">Cambiar contraseña</button></div>
      </form>

      <div class="acciones" style="margin-top:28px"><button class="btn peligro" id="salir">Cerrar sesión</button></div>`, 'Más');
    document.getElementById('fp').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target;
      if (f.nueva.value !== f.nueva2.value) return aviso('Las contraseñas nuevas no coinciden.', true);
      try {
        await api('POST', '/cambiar-password', { actual: f.actual.value, nueva: f.nueva.value });
        f.reset();
        aviso('Contraseña cambiada');
      } catch (e2) {
        fallo(e2);
      }
    });
    document.getElementById('salir').addEventListener('click', async () => {
      try {
        await api('POST', '/logout');
      } catch {
        /* igual se sale */
      }
      location.hash = '';
      mostrarLogin();
    });
  }

  iniciar();
})();
