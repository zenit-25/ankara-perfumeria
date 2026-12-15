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
  const marcaHtml = x => (x.casa ? ` <span class="marca">${esc(x.casa)}</span>` : '');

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
      res = await fetch('/nk-system2/api' + ruta, opciones);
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
    $vista.oninput = null;
    $vista.innerHTML = html;
    if (titulo) $titulo.textContent = titulo;
    window.scrollTo(0, 0);
  }

  // ---------- Qué comprar ----------
  /** Cuánto queda o cuánto falta de un insumo, en palabras simples. */
  const estadoCompra = i => {
    if (i.falta > 0 && !(i.pendiente_g > 0)) return '<span class="rojo">Agotado</span>';
    if (i.falta > 0) {
      const para = i.tipo === 'esencia' && i.pendientes
        ? `${i.pendientes} ${i.pendientes === 1 ? 'pedido' : 'pedidos'}` : 'los pedidos';
      return `<span class="rojo">Faltan ${cant(i.falta, i.unidad)} para ${para}</span>`;
    }
    const libre = Math.max(i.disponible, 0);
    const partes = [`Quedan ${cant(libre, i.unidad)}${i.pendiente_g > 0 ? ' después de los pedidos' : ''}`];
    if (i.tipo === 'esencia' && i.alcanza !== null) partes.push(i.alcanza ? `para ${i.alcanza} de 50 ml` : 'no alcanza para una loción');
    return partes.join(' · ');
  };
  const filaCompra = i => `
    <div class="mov">
      <div class="txt"><div>${esc(nombreInsumo(i))}${marcaHtml(i)}</div><div class="sec">${estadoCompra(i)}</div></div>
      <div class="der col">
        ${i.sugerido ? `<strong>${cant(i.sugerido, i.unidad)}</strong>${i.costo_estimado ? `<span class="sec">~${pesos(i.costo_estimado)}</span>` : ''}` : ''}
        <button type="button" class="mini" data-comprar="${i.id}">+ Compra</button>
      </div>
    </div>`;

  /** Recuadro "Comprar ya" (rojo). Completo: también muestra "Casi agotado" (amarillo). */
  function bloqueComprar(d, completo) {
    const ya = d.items.filter(i => i.nivel === 'ya');
    const casi = d.items.filter(i => i.nivel === 'casi');
    return `
      <div class="caja-compra ${ya.length ? '' : 'ok'}">
        <div class="cab"><span>🛒 Comprar ya</span>
          <span class="etiqueta ${ya.length ? 'rojo' : 'verde'}">${ya.length ? ya.length : 'Todo bien'}</span></div>
        ${ya.length ? ya.map(filaCompra).join('') : '<p class="ayuda pad">Nada urgente: todo alcanza para los pedidos.</p>'}
        ${ya.length && d.total_estimado ? `<div class="mov total"><div class="txt">Total aproximado${d.sin_precio ? ` <span class="sec">· ${d.sin_precio} sin precio</span>` : ''}</div>
          <div class="der">${pesos(d.total_estimado)}</div></div>` : ''}
        ${completo
          ? (casi.length ? `<details class="sub"><summary>🟡 Casi agotado (${casi.length})</summary>${casi.map(filaCompra).join('')}
              <p class="ayuda pad">Alcanzan para los pedidos, pero quedan para 1 o 2 lociones.</p></details>` : '')
          : `<a class="ver-mas" href="#inventario">${casi.length ? `Ver ${casi.length} casi ${casi.length === 1 ? 'agotada' : 'agotadas'} e inventario completo` : 'Ver inventario completo'} ›</a>`}
      </div>`;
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
  // "+ Compra" de cualquier insumo y "Registrar compra o gasto", desde cualquier vista.
  $vista.addEventListener('click', e => {
    const c = e.target.closest('[data-comprar]');
    if (c) {
      e.preventDefault();
      return hojaRegistrar({ insumoId: c.dataset.comprar });
    }
    if (e.target.closest('[data-registrar]')) {
      e.preventDefault();
      hojaRegistrar();
    }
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
      const r = await fetch('/nk-system2/catalogo.json', { cache: 'no-cache' });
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
        <p class="vacio">${esc(e.status === 404 ? 'El panel solo funciona en https://ankaraperfumes.shop/nk-system2/' : e.message)}</p></div>`, 'Panel ANKARA');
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
      resumen: () => vistaResumen(id), finanzas: () => vistaFinanzas(id), recetas: vistaRecetas, empaque: vistaEmpaque, avisos: vistaAvisos, mas: vistaMas, clientes: vistaClientes,
    };
    marcarNav(sec === 'nueva' || sec === 'venta' || sec === 'clientes' ? 'ventas' : sec === 'recetas' || sec === 'empaque' || sec === 'avisos' ? 'mas' : sec);
    (vistas[sec] || vistaVentas)();
  }
  // Vuelve a pintar la vista actual sin cerrar nada más (después de guardar algo).
  function refrescar() {
    const [sec, id] = location.hash.slice(1).split('/');
    if (sec === 'inventario') vistaInventario();
    else if (sec === 'ventas' || !sec) vistaVentas();
    else if (sec === 'finanzas') vistaFinanzas(id);
    else if (sec === 'resumen') vistaResumen(id);
  }
  window.addEventListener('hashchange', router);

  // ---------- Ventas ----------
  const diasHasta = f => Math.round((Date.parse(f + 'T12:00:00') - Date.parse(hoy() + 'T12:00:00')) / 86400000);
  /** Etiqueta de la fecha de entrega: [color, texto]. */
  const entregaTxt = f => {
    const d = diasHasta(f);
    if (d < 0) return ['rojo', `Atrasada ${-d} ${d === -1 ? 'día' : 'días'}`];
    if (d === 0) return ['rojo', 'Entregar hoy'];
    if (d === 1) return ['oro', 'Entregar mañana'];
    return [d <= 3 ? 'oro' : '', `Entregar ${fechaLarga(f).toLowerCase()}`];
  };
  const botonPago = v => `<button class="pago ${v.pagada_en ? 'si' : ''}" data-pago="${v.id}" data-pagada="${v.pagada_en ? 1 : 0}">
    ${v.pagada_en ? '✓ Pagada' : '○ Sin pagar'}</button>`;

  async function vistaVentas() {
    pintar('<p class="cargando">Cargando ventas…</p>', 'Ventas');
    let datos;
    try {
      datos = await api('GET', `/ventas?estado=${pestanaVentas}`);
      api('GET', '/clientes').then(c => {
        const el = document.getElementById('accClientes');
        if (el) el.innerHTML = c.paraEscribir ? `<span class="etiqueta rojo">${c.paraEscribir} para escribir</span>` : '';
      }).catch(() => {});
    } catch (e) {
      return fallo(e);
    }
    const c = datos.conteo;
    const filas = datos.ventas.map(v => {
      const [clase, txt] = v.entrega && v.estado === 'por_preparar' ? entregaTxt(v.entrega) : [];
      const accion = {
        por_preparar: `${v.pagada_en ? '<span class="etiqueta verde">Pagada</span>' : ''}<span class="mini">Preparar ›</span>`,
        preparada: `<button class="mini" data-entregar="${v.id}">Entregada ✓</button>${botonPago(v)}`,
        entregada: botonPago(v),
      }[v.estado];
      return `
      <a class="fila" href="#venta/${v.id}">
        <div>
          <div class="principal">${esc(nombreEsencia(v))} <span class="sec">${v.tamano_ml} ml</span></div>
          <div class="sec">${[v.casa, v.cliente].filter(Boolean).map(esc).join(' · ')}${v.casa || v.cliente ? ' · ' : ''}${fechaCorta(v.fecha)}</div>
          ${txt ? `<span class="etiqueta ${clase}" style="margin-top:5px">📅 ${txt}</span>` : ''}
        </div>
        <div class="der col"><div class="cant">${pesos(v.precio)}</div>${accion}</div>
      </a>`;
    }).join('');
    const vacio = {
      por_preparar: 'No hay lociones por preparar. Toca + para registrar una venta.',
      preparada: 'No hay lociones preparadas pendientes de entregar.',
      entregada: 'Aún no hay ventas entregadas.',
    }[pestanaVentas];
    const sinPagar = datos.ventas.filter(v => v.estado !== 'por_preparar' && !v.pagada_en);
    pintar(`
      <a class="fila delgada" href="#clientes" style="margin-bottom:10px">
        <div><div class="principal">👥 Clientes</div><div class="sec">Recargas y pagos pendientes por WhatsApp</div></div>
        <div class="der"><span id="accClientes"></span> ›</div></a>
      <div class="pestanas">
        <button data-p="por_preparar" class="${pestanaVentas === 'por_preparar' ? 'activo' : ''}">Por preparar (${c.por_preparar})</button>
        <button data-p="preparada" class="${pestanaVentas === 'preparada' ? 'activo' : ''}">Preparadas (${c.preparada})</button>
        <button data-p="entregada" class="${pestanaVentas === 'entregada' ? 'activo' : ''}">Entregadas (${c.entregada})</button>
      </div>
      ${pestanaVentas !== 'por_preparar' && sinPagar.length
        ? `<p class="ayuda" style="margin-top:0">💳 ${sinPagar.length} sin pagar · <strong>${pesos(sinPagar.reduce((s, v) => s + v.precio, 0))}</strong></p>` : ''}
      <div class="lista">${filas || `<p class="vacio">${vacio}</p>`}</div>
      <button class="flotante" id="nueva" aria-label="Registrar venta">+</button>`, 'Ventas');
    $vista.querySelectorAll('.pestanas button').forEach(b => b.addEventListener('click', () => {
      pestanaVentas = b.dataset.p;
      vistaVentas();
    }));
    $vista.onclick = async e => {
      // Marcar entregada sin abrir la venta.
      const ent = e.target.closest('[data-entregar]');
      if (ent) {
        e.preventDefault();
        ent.disabled = true;
        try {
          await api('PATCH', `/ventas/${ent.dataset.entregar}`, { estado: 'entregada' });
          aviso('Marcada como entregada');
          vistaVentas();
        } catch (e2) {
          fallo(e2);
          ent.disabled = false;
        }
        return;
      }
      // Chulito de pago: marca o desmarca sin abrir la venta.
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
    document.getElementById('nueva').addEventListener('click', () => (location.hash = '#nueva'));
  }

  /** Buscador de esencia: muestra las del inventario y las del catálogo. */
  function buscadorEsencia(contenedor, insumos, alElegir, inicial = null) {
    const esencias = insumos.filter(i => i.tipo === 'esencia');
    let elegida = inicial;
    const pintarBuscador = () => {
      if (elegida) {
        contenedor.innerHTML = `
          <div class="elegida">
            <div><div class="principal">${esc((elegida.codigo ? elegida.codigo + ' · ' : '') + elegida.nombre)}${marcaHtml(elegida)}</div>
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
        <input id="buscaEsencia" placeholder="Busca por código, nombre o marca (ej. M24, Sauvage, Dior)" autocomplete="off">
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
          elegida = o.origen === 'inv' ? o : { nombre: o.nombre, codigo: o.codigo || null, casa: o.casa || null };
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
    let conocidos = [];
    try {
      [{ insumos }, { recetas }] = await Promise.all([api('GET', '/insumos'), api('GET', '/recetas'), cargarCatalogo()]);
      conocidos = (await api('GET', '/clientes').catch(() => ({ clientes: [] }))).clientes;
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
        <div class="grid2">
          <div><label for="cliente">Cliente (opcional)</label><input id="cliente" autocomplete="off" maxlength="120" list="conocidos">
            <datalist id="conocidos">${conocidos.map(c => `<option value="${esc(c.nombre)}">`).join('')}</datalist></div>
          <div><label for="telefono">WhatsApp (opcional)</label><input id="telefono" type="tel" inputmode="tel" maxlength="20" placeholder="3001234567"></div>
        </div>
        <label for="entrega">Para entregar el (opcional)</label><input id="entrega" type="date" min="${hoy()}">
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
    // Si el cliente ya compró antes, se trae su teléfono.
    f.cliente.addEventListener('change', () => {
      const c = conocidos.find(x => normal(x.nombre).trim() === normal(f.cliente.value).trim());
      if (c && c.telefono && !f.telefono.value) f.telefono.value = telTxt(c.telefono);
    });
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
        telefono: f.telefono.value,
        nota: f.nota.value,
        entrega: f.entrega.value,
        ...(esencia.id ? { esencia_id: esencia.id } : { esencia_nombre: esencia.nombre, esencia_codigo: esencia.codigo, esencia_casa: esencia.casa }),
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
            ${venta.casa ? `<div class="meta">${esc(venta.casa)}</div>` : ''}
            <div class="meta">${venta.tamano_ml} ml · ${fechaCorta(venta.fecha)}${venta.cliente ? ' · ' + esc(venta.cliente) : ''}${venta.telefono ? ' · 📱 ' + telTxt(venta.telefono) : ''}</div>
            ${venta.entrega && venta.estado === 'por_preparar' ? (([c, t]) => `<span class="etiqueta ${c}" style="margin-top:6px">📅 ${t}</span>`)(entregaTxt(venta.entrega)) : ''}
            ${venta.nota ? `<div class="meta">📝 ${esc(venta.nota)}</div>` : ''}
          </div>
          <div style="text-align:right"><div class="precio">${pesos(venta.precio)}</div>
          <span class="etiqueta ${est.clase}">${est.nombre}</span></div>
        </div>
        ${bloqueCostos(venta, lista)}
        ${venta.cliente || venta.telefono ? botonWa(venta.telefono, msgPedido(venta), null, 'Enviar resumen al cliente') : ''}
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
        <button class="btn" id="editar">Editar precio, cliente, entrega o nota</button>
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
      ${!preparada && lista.empaque ? `<p class="ayuda">Incluye ${pesos(lista.empaque.total)} de empaque (bolsa, logos, etiqueta, tarjeta…)${lista.empaque.faltan.length ? `. Sin precio: ${lista.empaque.faltan.map(esc).join(', ')} — <a href="#empaque">complétalo aquí</a>` : ''}.</p>` : ''}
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
        <div class="grid2">
          <div><label for="cliente">Cliente</label><input id="cliente" maxlength="120" value="${esc(venta.cliente || '')}"></div>
          <div><label for="telefono">WhatsApp</label><input id="telefono" type="tel" inputmode="tel" maxlength="20" value="${esc(telTxt(venta.telefono))}" placeholder="3001234567"></div>
        </div>
        <label for="entrega">Para entregar el</label><input id="entrega" type="date" value="${esc(venta.entrega || '')}">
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
      const datos = { precio: f.precio.value.replace(/[^\d.,]/g, ''), fecha: f.fecha.value, cliente: f.cliente.value, telefono: f.telefono.value, nota: f.nota.value, entrega: f.entrega.value };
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
  let filtroInv = '';
  let tipoInv = 'todo';
  const nombreInsumo = i => (i.codigo ? i.codigo + ' · ' : '') + i.nombre;
  const porUnidad = u => (u === 'und' ? 'unidad' : u);
  const costoTxt = i => (i.costo_unitario > 0 ? `${pesos(i.costo_unitario)} por ${porUnidad(i.unidad)}` : 'sin costo');
  const TIPOS_INV = [['todo', 'Todo'], ['esencia', 'Esencias'], ['insumo', 'Insumos'], ['frasco', 'Frascos']];
  const grupoInv = i => (i.tipo === 'esencia' || i.tipo === 'frasco' ? i.tipo : 'insumo');

  async function vistaInventario() {
    pintar('<p class="cargando">Cargando inventario…</p>', 'Inventario');
    let insumos;
    let compra;
    try {
      [{ insumos }, compra] = await Promise.all([api('GET', '/insumos'), api('GET', '/proximo-compra')]);
    } catch (e) {
      return fallo(e);
    }
    // "Quedan para…" en palabras simples.
    const queda = i => {
      if (i.tipo === 'frasco') return '';
      if (i.cantidad <= 0) return '<span class="rojo">Agotado</span>';
      const a = i.alcanza || {};
      if (a[50] > 0) return `para ${a[50]} de 50 ml`;
      if (a[30] > 0) return `para ${a[30]} de 30 ml`;
      return '<span class="rojo">no alcanza para una loción</span>';
    };
    const fila = i => `
      <div class="fila" data-id="${i.id}" role="button" tabindex="0">
        <div>
          <div class="principal">${esc(nombreInsumo(i))}</div>
          <div class="sec">${[i.casa ? esc(i.casa) : '', queda(i), i.costo_unitario > 0 ? '' : 'sin costo'].filter(Boolean).join(' · ')}</div>
        </div>
        <div class="der col"><div class="cant ${i.cantidad < 0 ? 'baja' : ''}">${cant(i.cantidad, i.unidad)}</div>
          <button type="button" class="mini" data-comprar="${i.id}">+ Compra</button></div>
      </div>`;
    pintar(`
      ${bloqueComprar(compra, true)}
      <div class="acciones"><button class="btn oro grande" data-registrar>+ Registrar compra o gasto</button></div>
      <h2>Lo que tienes</h2>
      <input id="filtro" type="search" placeholder="Buscar por código, nombre o marca…" value="${esc(filtroInv)}" autocomplete="off">
      <div class="chips-scroll" id="tipos">${TIPOS_INV.map(([id, n]) => `<button data-t="${id}" class="${tipoInv === id ? 'activo' : ''}">${n}</button>`).join('')}</div>
      <div class="lista" id="inv"></div>
      <p class="ayuda" style="text-align:center;margin-top:16px"><a href="#" id="cargar">¿Tienes esencias que no están aquí? Cárgalas</a></p>`, 'Inventario');
    const $inv = document.getElementById('inv');
    const pintarLista = () => {
      const t = normal(filtroInv);
      const vis = insumos.filter(i => (tipoInv === 'todo' || grupoInv(i) === tipoInv)
        && (!t || normal(i.nombre).includes(t) || normal(i.codigo).includes(t) || normal(i.casa).includes(t)));
      if (!vis.length) {
        $inv.innerHTML = '<p class="vacio">Nada coincide.</p>';
        return;
      }
      // En "Todo" se separa por grupos.
      const titulos = { insumo: 'Alcohol, fijador y potenciador', frasco: 'Frascos', esencia: 'Esencias' };
      let previo = null;
      $inv.innerHTML = vis.map(i => {
        const g = grupoInv(i);
        const cab = tipoInv === 'todo' && g !== previo ? `<div class="sub-titulo">${titulos[g]}${g === 'esencia' ? ` (${vis.filter(x => x.tipo === 'esencia').length})` : ''}</div>` : '';
        previo = g;
        return cab + fila(i);
      }).join('');
    };
    pintarLista();
    document.getElementById('filtro').addEventListener('input', e => {
      filtroInv = e.target.value;
      pintarLista();
    });
    document.getElementById('tipos').addEventListener('click', e => {
      const b = e.target.closest('[data-t]');
      if (!b) return;
      tipoInv = b.dataset.t;
      document.querySelectorAll('#tipos button').forEach(x => x.classList.toggle('activo', x === b));
      pintarLista();
    });
    document.getElementById('cargar').addEventListener('click', e => {
      e.preventDefault();
      hojaRegistrar({ cargar: true });
    });
    $vista.onclick = e => {
      if (e.target.closest('[data-comprar], [data-registrar]')) return; // los maneja el listener general
      const f = e.target.closest('.fila[data-id]');
      if (f) hojaInsumo(insumos.find(i => i.id === Number(f.dataset.id)), insumos);
    };
  }

  // ---------- Registrar compra o gasto (un solo lugar para todo lo que sale) ----------
  const SECCIONES = [
    { id: 'esencias', ico: '🧴', nombre: 'Esencias' },
    { id: 'insumos', ico: '⚗️', nombre: 'Insumos' },
    { id: 'frascos', ico: '🫙', nombre: 'Frascos' },
    { id: 'empaque', ico: '🎁', nombre: 'Empaque' },
    { id: 'publicidad', ico: '📣', nombre: 'Publicidad' },
    { id: 'otros', ico: '📦', nombre: 'Otros' },
  ];
  const ICONO_SECCION = { ventas: '🧾', ingresos: '💵', esencias: '🧴', insumos: '⚗️', frascos: '🫙', empaque: '🎁', publicidad: '📣', otros: '📦' };
  const CATS_EMPAQUE = ['Bolsas ya hechas', 'Tarjetas impresas', 'Bolsas / tela', 'Cinta', 'Hilo', 'Papel y etiquetas', 'Tinta'];
  const CATS_OTROS = ['Envíos', 'Transporte'];
  const seccionDe = i => (i.tipo === 'esencia' ? 'esencias' : i.tipo === 'frasco' ? 'frascos' : 'insumos');
  const ONZA = 28.35;

  /**
   * Hoja única para registrar todo lo que se compra o se paga: esencias, insumos y frascos
   * (suman al inventario) y empaque, publicidad u otros (gastos). Con "Guardar y otra"
   * se queda abierta para seguir registrando, conservando la sección y el proveedor.
   */
  async function hojaRegistrar({ seccion = null, insumoId = null, cargar = false, proveedor = '', cantidad = '', costo = '' } = {}) {
    let insumos;
    try {
      [{ insumos }] = await Promise.all([api('GET', '/insumos'), cargarCatalogo()]);
    } catch (e) {
      return fallo(e);
    }
    let elegido = insumoId ? insumos.find(i => i.id === Number(insumoId)) || null : null;
    if (elegido) seccion = seccionDe(elegido);
    if (cargar) seccion = 'esencias';
    let categoria = null;
    let enOnzas = false;
    abrirHoja(`
      <button class="cerrar" aria-label="Cerrar">×</button>
      <h3>${cargar ? 'Cargar esencia que ya tengo' : 'Registrar compra o gasto'}</h3>
      ${cargar ? '<p class="ayuda" style="margin-top:0">Para esencias que ya tenías antes de usar el panel. El valor es opcional.</p>'
        : `<div class="secciones" id="secs">${SECCIONES.map(s => `
          <button type="button" data-s="${s.id}" class="${s.id === seccion ? 'activo' : ''}"><span class="ico">${s.ico}</span>${s.nombre}</button>`).join('')}</div>`}
      <form id="freg" ${seccion ? '' : 'hidden'}></form>`);
    const f = document.getElementById('freg');
    const esInventario = () => ['esencias', 'insumos', 'frascos'].includes(seccion);

    const pintarForm = () => {
      let que = '';
      if (seccion === 'esencias') {
        que = '<label>Esencia</label><div id="busc"></div>';
      } else if (seccion === 'insumos' || seccion === 'frascos') {
        const ops = insumos.filter(i => seccionDe(i) === seccion);
        que = `<label>¿Cuál?</label><div class="chips" id="ops">${ops.map(i => `
          <button type="button" data-id="${i.id}" class="${elegido && elegido.id === i.id ? 'activo' : ''}">${esc(i.nombre)}</button>`).join('')}</div>`;
      } else if (seccion === 'empaque' || seccion === 'otros') {
        const cats = seccion === 'empaque' ? CATS_EMPAQUE : CATS_OTROS;
        que = `<label>¿Qué fue?</label><div class="chips chips-2" id="cats">${cats.map(c => `
          <button type="button" data-c="${esc(c)}" class="${c === categoria ? 'activo' : ''}">${esc(c)}</button>`).join('')}
          ${seccion === 'otros' ? '<button type="button" data-c="">Otro…</button>' : ''}</div>
          <input id="catotra" maxlength="60" placeholder="Escribe qué fue" hidden style="margin-top:8px">`;
      }
      const unidad = elegido ? elegido.unidad : seccion === 'esencias' ? 'g' : '';
      const ejemplo = { empaque: 'Ej. 50 bolsas, 2 hojas adhesivas', publicidad: 'Ej. anuncio en Instagram', otros: 'Ej. domicilio de un pedido' }[seccion];
      f.innerHTML = `
        ${que}
        ${esInventario() ? `
          <div class="grid2">
            <div><label for="cantidad">Cantidad${seccion === 'esencias' ? '' : ` (<span id="uni">${unidad || '—'}</span>)`}</label>
              <div class="con-unidad"><input id="cantidad" inputmode="decimal" placeholder="${seccion === 'frascos' ? 'Ej. 12' : 'Ej. 100'}">
                ${seccion === 'esencias' ? `<button type="button" id="gOz" class="unidad" aria-label="Cambiar unidad">${enOnzas ? 'oz' : 'g'}</button>` : ''}</div>
              <div class="sec" id="conv"></div></div>
            <div><label for="costo">Cuánto pagaste${cargar ? ' (opcional)' : ''}</label><input id="costo" inputmode="numeric" placeholder="$"></div>
          </div>` : `
          <div class="grid2">
            <div><label for="monto">Cuánto pagaste</label><input id="monto" inputmode="numeric" placeholder="$"></div>
            <div><label for="fecha">Fecha</label><input id="fecha" type="date" value="${hoy()}" max="${hoy()}"></div>
          </div>
          <label for="descripcion">Detalle (opcional)</label>
          <input id="descripcion" maxlength="200" placeholder="${ejemplo}">`}
        <label for="proveedor">Proveedor (opcional)</label>
        <input id="proveedor" maxlength="120" value="${esc(proveedor)}" autocomplete="off">
        <p class="error" id="err" hidden></p>
        <div class="acciones fila2">
          <button class="btn" value="otra">Guardar y otra</button>
          <button class="btn oro" value="fin">Guardar</button>
        </div>`;
      if (seccion === 'esencias') {
        buscadorEsencia(document.getElementById('busc'), insumos, e => (elegido = e), elegido);
        const $conv = document.getElementById('conv');
        const convertir = () => {
          const n = Number(String(f.cantidad.value).replace(',', '.'));
          $conv.textContent = enOnzas && n > 0 ? `= ${num(n * ONZA)} g` : '';
        };
        f.cantidad.addEventListener('input', convertir);
        document.getElementById('gOz').addEventListener('click', e => {
          enOnzas = !enOnzas;
          e.target.textContent = enOnzas ? 'oz' : 'g';
          convertir();
        });
      }
      document.getElementById('ops')?.addEventListener('click', e => {
        const b = e.target.closest('[data-id]');
        if (!b) return;
        elegido = insumos.find(i => i.id === Number(b.dataset.id));
        document.querySelectorAll('#ops button').forEach(x => x.classList.toggle('activo', x === b));
        document.getElementById('uni').textContent = elegido.unidad;
        f.cantidad.focus();
      });
      document.getElementById('cats')?.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b) return;
        document.querySelectorAll('#cats button').forEach(x => x.classList.toggle('activo', x === b));
        categoria = b.dataset.c;
        const $otra = document.getElementById('catotra');
        $otra.hidden = !!categoria;
        (categoria ? f.monto : $otra).focus();
      });
    };
    if (seccion) {
      pintarForm();
      // Repetir una compra: llega con cantidad y valor de la anterior.
      if (cantidad && f.cantidad) f.cantidad.value = String(cantidad).replace('.', ',');
      if (costo && f.costo) f.costo.value = costo;
    }

    document.getElementById('secs')?.addEventListener('click', e => {
      const b = e.target.closest('[data-s]');
      if (!b) return;
      seccion = b.dataset.s;
      elegido = null;
      categoria = null;
      document.querySelectorAll('#secs button').forEach(x => x.classList.toggle('activo', x === b));
      f.hidden = false;
      pintarForm();
    });

    f.addEventListener('submit', async e => {
      e.preventDefault();
      const accion = e.submitter?.value || 'fin';
      const err = document.getElementById('err');
      const mostrar = m => {
        err.textContent = m;
        err.hidden = false;
      };
      const prov = f.proveedor.value;
      try {
        if (esInventario()) {
          if (!elegido) return mostrar(seccion === 'esencias' ? 'Busca y elige la esencia.' : 'Elige cuál compraste.');
          let cantidad = Number(String(f.cantidad.value).replace(',', '.'));
          if (!(cantidad > 0)) return mostrar('Escribe la cantidad.');
          if (seccion === 'esencias' && enOnzas) cantidad = Math.round(cantidad * ONZA * 100) / 100;
          const datos = { cantidad, costo: f.costo.value.replace(/[^\d]/g, ''), proveedor: prov };
          f.querySelectorAll('button').forEach(b => (b.disabled = true));
          if (elegido.id) await api('POST', `/insumos/${elegido.id}/movimiento`, { tipo: 'compra', ...datos });
          else await api('POST', '/insumos', { nombre: elegido.nombre, codigo: elegido.codigo, casa: elegido.casa, ...datos });
          aviso(`${elegido.nombre}: +${cant(cantidad, elegido.unidad || 'g')}`);
        } else {
          const cat = seccion === 'publicidad' ? 'Publicidad' : categoria || document.getElementById('catotra')?.value.trim();
          if (!cat) return mostrar('Elige qué fue.');
          const monto = f.monto.value.replace(/[^\d]/g, '');
          if (!monto || Number(monto) <= 0) return mostrar('Escribe cuánto pagaste.');
          f.querySelectorAll('button').forEach(b => (b.disabled = true));
          await api('POST', '/caja', {
            tipo: 'gasto', categoria: cat, monto, fecha: f.fecha.value, descripcion: f.descripcion.value, proveedor: prov,
          });
          aviso(`Gasto guardado: ${pesos(monto)}`);
        }
        refrescar();
        if (accion === 'otra') hojaRegistrar({ seccion, cargar, proveedor: prov });
        else cerrarHoja();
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
      <h3>${esc(nombreInsumo(i))}</h3>${i.casa ? `<div class="sec">${esc(i.casa)}</div>` : ''}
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
          <div><label for="nombre">Nombre</label><input id="nombre" maxlength="120" value="${esc(i.nombre)}"></div></div>
          <label for="casa">Marca</label><input id="casa" maxlength="80" value="${esc(i.casa || '')}">` : ''}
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
    document.getElementById('comprar').addEventListener('click', () => hojaRegistrar({ insumoId: i.id }));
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
      if (esEsencia) Object.assign(datos, { codigo: f.codigo.value, nombre: f.nombre.value, casa: f.casa.value });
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
      const ultCompra = movimientos.find(m => m.motivo === 'compra' && m.delta > 0);
      if (ultCompra && document.getElementById('comprar')) {
        const b = document.createElement('button');
        b.className = 'btn';
        b.textContent = `🔁 Repetir: ${cant(ultCompra.delta, i.unidad)}${ultCompra.costo ? ' · ' + pesos(ultCompra.costo) : ''}${ultCompra.proveedor ? ' · ' + ultCompra.proveedor : ''}`;
        b.addEventListener('click', () => hojaRegistrar({ insumoId: i.id, cantidad: ultCompra.delta, costo: ultCompra.costo || '', proveedor: ultCompra.proveedor || '' }));
        document.getElementById('comprar').after(b);
      }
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

  // Registrar un ingreso que no es una venta del panel (ventas anteriores, saldo inicial…).
  async function hojaIngreso({ categoria = '', fecha = hoy() } = {}) {
    let usadas = [];
    try {
      usadas = (await api('GET', `/caja?tipo=ingreso&mes=${hoy().slice(0, 7)}`)).categorias;
    } catch {
      /* sin sugerencias */
    }
    const base = ['Ventas anteriores', 'Saldo inicial'];
    const opciones = [...base, ...usadas.filter(c => c.tipo === 'ingreso' && !base.includes(c.categoria)).map(c => c.categoria)];
    abrirHoja(`
      <button class="cerrar" aria-label="Cerrar">×</button>
      <h3>Registrar ingreso</h3>
      <p class="ayuda" style="margin-top:0">Dinero que entró y no es una venta del panel. Las ventas entran solas al marcarlas como pagadas.</p>
      <form id="fcaja">
        <label>¿De dónde?</label>
        <div class="chips chips-2" id="cats">
          ${opciones.map(c => `<button type="button" data-c="${esc(c)}" class="${c === categoria ? 'activo' : ''}">${esc(c)}</button>`).join('')}
          <button type="button" data-c="">Otro…</button>
        </div>
        <input id="catotra" maxlength="60" placeholder="Escribe de dónde" hidden style="margin-top:8px">
        <div class="grid2">
          <div><label for="monto">Cuánto entró</label><input id="monto" inputmode="numeric" required placeholder="$"></div>
          <div><label for="fecha">Fecha</label><input id="fecha" type="date" value="${esc(fecha)}" max="${hoy()}" required></div>
        </div>
        <label for="descripcion">Detalle (opcional)</label>
        <input id="descripcion" maxlength="200" placeholder="Ej. ventas de noviembre">
        <p class="error" id="err" hidden></p>
        <div class="acciones"><button class="btn oro">Guardar</button></div>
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
      const err = document.getElementById('err');
      const cat = elegida || $otra.value.trim();
      const monto = f.monto.value.replace(/[^\d]/g, '');
      if (!cat || !monto) {
        err.textContent = !cat ? 'Elige de dónde entró.' : 'Escribe el valor.';
        err.hidden = false;
        return;
      }
      try {
        await api('POST', '/caja', { tipo: 'ingreso', categoria: cat, monto, fecha: f.fecha.value, descripcion: f.descripcion.value });
        aviso(`Ingreso guardado: ${pesos(monto)}`);
        cerrarHoja();
        refrescar();
      } catch (e2) {
        err.textContent = e2.message;
        err.hidden = false;
      }
    });
  }

  // Selector de mes compartido por Resumen y Finanzas.
  const selectorMes = (meses, mes) => `
      <div class="selector-mes">
        <button class="${mes ? '' : 'activo'}" data-mes="">Todo</button>
        ${meses.map(m => `<button class="${m.mes === mes ? 'activo' : ''}" data-mes="${m.mes}">${nombreMes(m.mes)}</button>`).join('')}
      </div>`;

  async function vistaResumen(mesParam) {
    const mes = mesParam && /^\d{4}-\d{2}$/.test(mesParam) ? mesParam : null;
    pintar('<p class="cargando">Calculando…</p>', 'Resumen');
    let d;
    try {
      // Lo de caja (Entró / Salió / Saldo) sale de Finanzas para que los números coincidan.
      let caja;
      [d, caja] = await Promise.all([
        api('GET', `/resumen${mes ? '?mes=' + mes : ''}`),
        api('GET', `/finanzas${mes ? '?mes=' + mes : ''}`),
      ]);
      d.caja = caja;
    } catch (e) {
      return fallo(e);
    }
    const v = d.ventas;
    const o = d.otros;
    const margen = v.total > 0 ? Math.round((v.ganancia / v.total) * 100) : null;
    let verTodos = false;
    const listaPerfumes = () => {
      const orden = [...d.porPerfume].sort((a, b) => ordenPerfume === 'ganancia'
        ? b.ganancia - a.ganancia || b.n - a.n
        : b.n - a.n || b.ganancia - a.ganancia);
      const max = Math.max(1, ...orden.map(e => (ordenPerfume === 'ganancia' ? Math.max(e.ganancia, 0) : e.n)));
      const vis = verTodos ? orden : orden.slice(0, 8);
      return vis.map((e, i) => {
        const tam = [[30, e.n30], [50, e.n50], [100, e.n100]].filter(t => t[1]).map(t => `${t[0]}ml ×${t[1]}`).join(' · ');
        const valor = ordenPerfume === 'ganancia' ? Math.max(e.ganancia, 0) : e.n;
        return `
        <div class="perfume">
          <div class="linea">
            <div><span class="rank">${i + 1}</span> ${esc(nombreInsumo(e))}${marcaHtml(e)}
              <div class="sec">${e.n} ${e.n === 1 ? 'vendida' : 'vendidas'} · ${tam}${e.sin_costo ? ' · ⚠️ sin costo' : ''}</div></div>
            <div class="der"><strong style="color:var(--${e.ganancia < 0 ? 'rojo' : 'verde'})">${pesos(e.ganancia)}</strong>
              <div class="sec">${e.margen !== null ? `${e.margen}%` : ''}</div></div>
          </div>
          <div class="barra-top" style="width:${Math.max(2, Math.round((valor / max) * 100))}%"></div>
        </div>`;
      }).join('') + (!verTodos && orden.length > 8 ? `<button class="btn" data-ver-todos>Ver los ${orden.length}</button>` : '');
    };
    api('GET', '/clientes').then(c => {
      const el = document.getElementById('paraEscribir');
      if (!el || !c.paraEscribir) return;
      const deben = c.deben.filter(x => x.mostrar);
      el.innerHTML = `<a class="fila" href="#clientes" style="margin-top:14px">
        <div><div class="principal">👥 ${c.paraEscribir} ${c.paraEscribir === 1 ? 'cliente' : 'clientes'} para escribir</div>
        <div class="sec">${[c.recargas.length ? `${c.recargas.length} recarga${c.recargas.length === 1 ? '' : 's'}` : '', deben.length ? `${deben.length} por cobrar (${pesos(deben.reduce((s, x) => s + x.total, 0))})` : ''].filter(Boolean).join(' · ')}</div></div>
        <div class="der">›</div></a>`;
    }).catch(() => {});
    const tamanos = [30, 50, 100].map(ml => d.porTamano.find(t => t.tamano_ml === ml) || { tamano_ml: ml, n: 0, total: 0 });
    pintar(`
      ${selectorMes(d.porMes, mes)}
      <div class="kpis tres">
        <div class="kpi destacado-suave"><div class="t">Ganancia</div><div class="v ${v.ganancia < 0 ? 'neg' : 'pos'}">${pesos(v.ganancia)}</div></div>
        <div class="kpi"><div class="t">Vendido</div><div class="v">${pesos(v.total)}</div><div class="s">${v.n} ${v.n === 1 ? 'loción' : 'lociones'}</div></div>
        <div class="kpi"><div class="t">Margen</div><div class="v">${margen === null ? '—' : margen + '%'}</div></div>
      </div>
      ${v.sin_costo ? `<p class="ayuda">⚠️ ${v.sin_costo} ${v.sin_costo === 1 ? 'loción sin costo registrado' : 'lociones sin costo registrado'}: la ganancia real es algo menor.</p>` : ''}

      <a class="dinero" href="#finanzas${mes ? '/' + mes : ''}">
        <div class="sub-titulo"><span>💰 Dinero</span><span class="ir">Ver en Finanzas ›</span></div>
        <div class="kpis tres">
          <div class="kpi"><div class="t">Entró</div><div class="v pos">${pesos(d.caja.entro)}</div></div>
          <div class="kpi"><div class="t">Salió</div><div class="v neg">${pesos(d.caja.salio)}</div></div>
          <div class="kpi destacado-suave"><div class="t">${mes ? 'Quedó' : 'Saldo'}</div><div class="v ${d.caja.saldo < 0 ? 'neg' : ''}">${pesos(d.caja.saldo)}</div></div>
        </div>
      </a>

      <div id="paraEscribir"></div>
      <div style="margin-top:14px">${bloqueComprar(d.comprar, false)}</div>

      <h2>Perfumes</h2>
      ${d.porPerfume.length ? `
        <div class="pestanas dos">
          <button data-orden="n" class="${ordenPerfume === 'n' ? 'activo' : ''}">Más vendidos</button>
          <button data-orden="ganancia" class="${ordenPerfume === 'ganancia' ? 'activo' : ''}">Más ganancia</button>
        </div>
        <div class="lista tarjeta compacta" id="perfumes">${listaPerfumes()}</div>`
        : '<p class="vacio">Sin lociones preparadas en este período.</p>'}

      <details class="mas-info">
        <summary>Ver más detalles</summary>
        <div class="kpis" style="margin-top:10px">
          <div class="kpi"><div class="t">Costo de lo vendido</div><div class="v">${pesos(v.costo)}</div><div class="s">insumos, frascos, merma y empaque</div></div>
          <div class="kpi"><div class="t">Otros gastos</div><div class="v">${pesos(o.gastos)}</div><div class="s">publicidad, envíos…</div></div>
          <div class="kpi"><div class="t">Por preparar</div><div class="v">${d.pendientes.n}</div><div class="s">${pesos(d.pendientes.total)}</div></div>
          <div class="kpi"><div class="t">Valor en bodega</div><div class="v">${pesos(d.inventario.valor)}</div><div class="s">según costo promedio</div></div>
        </div>
        <div class="sub-titulo">Por tamaño</div>
        <div class="kpis" style="grid-template-columns:repeat(3,1fr)">
          ${tamanos.map(t => `<div class="kpi"><div class="t">${t.tamano_ml} ml</div><div class="v">${t.n}</div><div class="s">${pesos(t.total)}</div></div>`).join('')}
        </div>
        ${mes ? '' : `
          <div class="sub-titulo">Ganancia mes a mes</div>
          <div class="tarjeta" style="overflow-x:auto">
            <table class="tabla">
              <thead><tr><th>Mes</th><th>Ventas</th><th>Costo</th><th>Gastos</th><th>Ganancia</th></tr></thead>
              <tbody>${d.porMes.map(m => `<tr data-mes="${m.mes}" style="cursor:pointer">
                <td>${nombreMes(m.mes)}<div class="sec">${m.n} lociones</div></td>
                <td>${pesos(m.total)}</td><td>${pesos(m.costo)}</td><td>${pesos(m.gastos)}</td>
                <td style="color:${m.ganancia < 0 ? 'var(--rojo)' : 'var(--verde)'}">${pesos(m.ganancia)}</td></tr>`).join('')}</tbody>
            </table>
          </div>`}
        <a class="fila" href="#finanzas${mes ? '/' + mes : ''}" style="margin-top:10px">
          <div><div class="principal">💰 Entradas y salidas de dinero</div><div class="sec">En Finanzas</div></div><div class="der">›</div></a>
      </details>`, 'Resumen');
    $vista.onclick = e => {
      const ord = e.target.closest('[data-orden]');
      if (ord) {
        ordenPerfume = ord.dataset.orden;
        ord.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('activo', b === ord));
        document.getElementById('perfumes').innerHTML = listaPerfumes();
        return;
      }
      if (e.target.closest('[data-ver-todos]')) {
        verTodos = true;
        document.getElementById('perfumes').innerHTML = listaPerfumes();
        return;
      }
      const b = e.target.closest('[data-mes]');
      if (b) location.hash = b.dataset.mes ? `#resumen/${b.dataset.mes}` : '#resumen';
    };
  }

  // ---------- Finanzas ----------
  let filtroFinanzas = 'todo';
  const FILTROS_FIN = [
    ['todo', 'Todo'], ['entradas', 'Entradas'], ['esencias', '🧴 Esencias'], ['insumos', '⚗️ Insumos'],
    ['frascos', '🫙 Frascos'], ['empaque', '🎁 Empaque'], ['publicidad', '📣 Publicidad'], ['otros', '📦 Otros'],
  ];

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
      <div class="perfume">
        <div class="linea"><span>${esc(c.categoria)} <span class="sec">· ${c.n}</span></span>
          <strong style="color:var(--${color})">${pesos(c.total)} <span class="sec" style="font-weight:400">${total > 0 ? Math.round((c.total / total) * 100) : 0}%</span></strong></div>
        <div class="barra-top" style="background:var(--${color});width:${total > 0 ? Math.max(2, Math.round((c.total / total) * 100)) : 0}%"></div>
      </div>`;
    const pasa = m => filtroFinanzas === 'todo' || (filtroFinanzas === 'entradas' ? m.entra : m.seccion === filtroFinanzas);
    // Movimientos agrupados por día, con el neto de cada día.
    const libro = () => {
      const lista = d.movimientos.filter(pasa);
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
            <${m.clase === 'venta' ? `a href="#venta/${m.id}"` : `button type="button" data-mov="${m.clase}:${m.id}"`} class="mov toca">
              <span class="ico">${ICONO_SECCION[m.seccion] || '•'}</span>
              <div class="txt"><div>${esc(m.titulo)}</div>${m.detalle ? `<div class="sec">${esc(m.detalle)}</div>` : ''}</div>
              <div class="der"><strong style="color:var(--${m.entra ? 'verde' : 'rojo'})">${m.entra ? '+' : '−'}${pesos(m.monto)}</strong>
                <span class="flecha">›</span></div>
            </${m.clase === 'venta' ? 'a' : 'button'}>`).join('')}
        </div>`;
      }).join('');
    };
    const sec = d.porSeccion || {};
    const filtros = FILTROS_FIN.filter(([id]) => id === 'todo' || id === 'entradas' || sec[id]);
    if (!filtros.some(([id]) => id === filtroFinanzas)) filtroFinanzas = 'todo';
    const porCobrar = d.porCobrar.reduce((s, v) => s + v.precio, 0);

    pintar(`
      ${selectorMes(d.porMes, mes)}
      <div class="kpis tres">
        <div class="kpi"><div class="t">Entró</div><div class="v pos">${pesos(d.entro)}</div></div>
        <div class="kpi"><div class="t">Salió</div><div class="v neg">${pesos(d.salio)}</div></div>
        <div class="kpi destacado-suave"><div class="t">${mes ? 'Quedó' : 'Saldo'}</div><div class="v ${d.saldo < 0 ? 'neg' : ''}">${pesos(d.saldo)}</div></div>
      </div>
      ${mes ? `<p class="ayuda">Caja acumulada al final del mes: <strong>${pesos(d.acumulado)}</strong></p>` : ''}
      <div class="acciones fila2">
        <button class="btn oro" data-registrar>+ Compra o gasto</button>
        <button class="btn" data-ingreso>+ Ingreso</button>
      </div>

      ${d.porCobrar.length || d.pedidos.n || d.sinCosto.length ? '<div class="avisos">' : ''}
      ${d.porCobrar.length ? `<details class="proximo">
        <summary><span>💳 Por cobrar</span><span class="etiqueta oro">${d.porCobrar.length} · ${pesos(porCobrar)}</span></summary>
        ${d.porCobrar.map(v => `
          <div class="mov">
            <div class="txt"><div>${esc(nombreEsencia({ ...v, esencia: v.nombre }))} ${v.tamano_ml} ml</div>
              <div class="sec">${fechaCorta(v.fecha)} · ${v.estado === 'entregada' ? 'entregada' : 'preparada'}${v.cliente ? ' · ' + esc(v.cliente) : ''}</div></div>
            <div class="der col"><strong>${pesos(v.precio)}</strong>
              <button class="pago" data-pago-venta="${v.id}" data-pagada="0">○ Sin pagar</button></div>
          </div>`).join('')}
      </details>` : ''}
      ${d.pedidos.n ? `<a class="fila delgada" href="#ventas">
        <div><span>📋 ${d.pedidos.n} ${d.pedidos.n === 1 ? 'pedido' : 'pedidos'} por preparar</span> <span class="sec">· aún no es ingreso</span></div>
        <div class="der">${pesos(d.pedidos.total)}</div></a>` : ''}
      ${d.sinCosto.length ? `<details class="proximo alerta-borde">
        <summary><span>⚠️ ${d.sinCosto.length} ${d.sinCosto.length === 1 ? 'compra sin valor' : 'compras sin valor'}</span><span class="sec">Poner valor</span></summary>
        ${d.sinCosto.map(c => `
          <button type="button" class="mov toca" data-sincosto="${c.id}">
            <div class="txt"><div>${esc(nombreInsumo(c))}</div><div class="sec">${fechaCorta(c.fecha)} · ${cant(c.cantidad, c.unidad)}${c.proveedor ? ' · ' + esc(c.proveedor) : ''}</div></div>
            <div class="der" style="color:var(--oro-claro)">Poner valor ›</div></button>`).join('')}
      </details>` : ''}
      ${d.porCobrar.length || d.pedidos.n || d.sinCosto.length ? '</div>' : ''}

      <h2>Movimientos</h2>
      <div class="chips-scroll" id="filtros">${filtros.map(([id, n]) => `
        <button data-filtro="${id}" class="${filtroFinanzas === id ? 'activo' : ''}">${n}${sec[id] ? ` <span class="sec">${pesos(sec[id])}</span>` : ''}</button>`).join('')}</div>
      <div id="libro">${libro()}</div>

      <details class="mas-info">
        <summary>Ver más: por categoría${mes ? '' : ' y mes a mes'}</summary>
        <div class="sub-titulo">¿De dónde entró?</div>
        ${d.entradas.length ? `<div class="tarjeta compacta">${d.entradas.map(c => desglose(c, d.entro, 'verde')).join('')}</div>` : '<p class="vacio">Nada todavía.</p>'}
        <div class="sub-titulo">¿En qué se gastó?</div>
        ${d.salidas.length ? `<div class="tarjeta compacta">${d.salidas.map(c => desglose(c, d.salio, 'rojo')).join('')}</div>` : '<p class="vacio">Nada todavía.</p>'}
        ${mes ? '' : `
          <div class="sub-titulo">Mes a mes</div>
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
          </div>`}
      </details>`, 'Finanzas');

    $vista.onclick = e => {
      if (e.target.closest('[data-ingreso]')) return hojaIngreso();
      const filtro = e.target.closest('[data-filtro]');
      if (filtro) {
        filtroFinanzas = filtro.dataset.filtro;
        filtro.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('activo', b === filtro));
        document.getElementById('libro').innerHTML = libro();
        return;
      }
      const sc = e.target.closest('[data-sincosto]');
      if (sc) {
        const c = d.sinCosto.find(x => x.id === Number(sc.dataset.sincosto));
        return hojaEditarMov({ clase: 'compra', id: c.id, titulo: nombreInsumo(c), cantidad: c.cantidad, unidad: c.unidad, monto: null, proveedor: c.proveedor, fecha: c.fecha });
      }
      const mov = e.target.closest('[data-mov]');
      if (mov) {
        const [clase, id] = mov.dataset.mov.split(':');
        return hojaEditarMov(d.movimientos.find(x => x.clase === clase && x.id === Number(id)));
      }
      const b = e.target.closest('[data-mes]');
      if (b) location.hash = b.dataset.mes ? `#finanzas/${b.dataset.mes}` : '#finanzas';
    };
  }

  /** Corregir o borrar una compra, un gasto o un ingreso mal registrado. */
  function hojaEditarMov(m) {
    if (!m) return;
    const esCompra = m.clase === 'compra';
    abrirHoja(`
      <button class="cerrar" aria-label="Cerrar">×</button>
      <h3>${esCompra ? 'Corregir compra' : m.clase === 'gasto' ? 'Corregir gasto' : 'Corregir ingreso'}</h3>
      <div class="sec">${esc(m.titulo)} · ${fechaCorta(m.fecha)}</div>
      <form id="fmov">
        ${esCompra ? `
          <div class="grid2">
            <div><label for="cantidad">Cantidad (${esc(m.unidad)})</label><input id="cantidad" inputmode="decimal" value="${num(m.cantidad).replace(/\./g, '')}"></div>
            <div><label for="monto">Valor total</label><input id="monto" inputmode="numeric" value="${m.monto || ''}" placeholder="$"></div>
          </div>
          <p class="ayuda">Si cambias la cantidad, el inventario se ajusta solo.</p>` : `
          <label for="categoria">Categoría</label><input id="categoria" maxlength="60" value="${esc(m.categoria)}">
          <div class="grid2">
            <div><label for="monto">Valor</label><input id="monto" inputmode="numeric" value="${m.monto}"></div>
            <div><label for="fecha">Fecha</label><input id="fecha" type="date" value="${esc(m.fecha)}" max="${hoy()}"></div>
          </div>
          <label for="descripcion">Detalle</label><input id="descripcion" maxlength="200" value="${esc(m.descripcion || '')}">`}
        ${m.clase === 'ingreso' ? '' : `<label for="proveedor">Proveedor</label><input id="proveedor" maxlength="120" value="${esc(m.proveedor || '')}">`}
        <p class="error" id="err" hidden></p>
        <div class="acciones fila2">
          <button type="button" class="btn peligro" id="borrarMov">Borrar</button>
          <button class="btn oro">Guardar</button>
        </div>
        ${esCompra && m.insumo_id ? '<div class="acciones"><button type="button" class="btn" id="repetirMov">🔁 Repetir esta compra hoy</button></div>' : ''}
      </form>`);
    document.getElementById('repetirMov')?.addEventListener('click', () =>
      hojaRegistrar({ insumoId: m.insumo_id, cantidad: m.cantidad, costo: m.monto || '', proveedor: m.proveedor || '' }));
    const f = document.getElementById('fmov');
    const err = document.getElementById('err');
    const ruta = esCompra ? `/movimientos/${m.id}` : `/caja/${m.id}`;
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const datos = esCompra
        ? { cantidad: f.cantidad.value.replace(',', '.'), costo: f.monto.value, proveedor: f.proveedor.value }
        : { categoria: f.categoria.value, monto: f.monto.value, fecha: f.fecha.value, descripcion: f.descripcion.value, proveedor: f.proveedor?.value };
      try {
        await api('PATCH', ruta, datos);
        cerrarHoja();
        aviso('Corregido');
        refrescar();
      } catch (e2) {
        err.textContent = e2.message;
        err.hidden = false;
      }
    });
    document.getElementById('borrarMov').addEventListener('click', async () => {
      const txt = esCompra
        ? `¿Borrar esta compra? Se restan ${cant(m.cantidad, m.unidad)} del inventario.`
        : `¿Borrar este ${m.clase} de ${pesos(m.monto)}?`;
      if (!confirm(txt)) return;
      try {
        await api('DELETE', ruta);
        cerrarHoja();
        aviso('Borrado');
        refrescar();
      } catch (e2) {
        err.textContent = e2.message;
        err.hidden = false;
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
    const g = await api('GET', '/ganancias').catch(() => null);
    const ganancias = g ? `
      <h2 style="margin-top:0">💰 Ganancia por tamaño</h2>
      <div class="kpis tres">${g.tamanos.map(t => `
        <div class="kpi"><div class="t">${t.tamano_ml} ml · ${pesos(t.precio)}</div>
          <div class="v ${t.ganancia < 0 ? 'neg' : 'pos'}">${pesos(t.ganancia)}</div>
          <div class="s">costo ${pesos(t.costo)} · ${t.margen}%</div>
          ${t.real ? `<div class="s">real: ${pesos(t.real.ganancia)} (${t.real.n} vendidas)</div>` : ''}</div>`).join('')}</div>
      <details class="mas-info"><summary>¿De dónde sale el costo?</summary>
        ${g.tamanos.map(t => `<div class="historial" style="margin-top:8px"><div><strong>${t.tamano_ml} ml</strong><span></span></div>
          ${t.partes.map(p => `<div><span>${esc(p.nombre)}</span><span>${p.costo ? pesos(p.costo) : 'sin costo'}</span></div>`).join('')}</div>`).join('')}
        <p class="ayuda">La esencia se calcula con el costo promedio de tus esencias (${pesos(g.costoEsencia)} por g). "Real" es el promedio de las lociones ya preparadas, con su costo exacto.</p>
      </details>
      ${g.tamanos.some(t => t.incompleto) ? '<p class="ayuda">⚠️ Algunos insumos no tienen costo: la ganancia real es algo menor. Complétalos en Inventario y Empaque.</p>' : ''}` : '';
    pintar(`${ganancias}
      <h2>⚖️ Recetas</h2>
      <p class="ayuda" style="margin-top:0">Lo que lleva cada loción. Es lo que sale en el checklist y se descuenta del inventario.
        La <strong>merma</strong> (alcohol para limpiar y lo que se evapora) también se descuenta y suma al costo.</p>
      <form id="fr">
        ${datos.recetas.map(r => `
          <div class="tarjeta">
            <h2>Frasco de ${r.tamano_ml} ml</h2>
            <div class="grid2">
              ${campo(r, 'esencia', 'Esencia', 'g')}
              ${campo(r, 'alcohol', 'Alcohol', u.alcohol)}
              ${campo(r, 'fijador', 'Fijador', u.fijador)}
              ${campo(r, 'potenciador', 'Potenciador', u.potenciador)}
              ${campo(r, 'merma_alcohol', 'Alcohol para limpiar', u.alcohol)}
              ${campo(r, 'merma_pct', 'Evaporación', '%')}
            </div>
            <label for="precio-${r.tamano_ml}">Precio de venta</label>
            <input id="precio-${r.tamano_ml}" data-ml="${r.tamano_ml}" data-c="precio" inputmode="numeric" value="${r.precio || ''}">
          </div>`).join('')}
        <div class="acciones"><button class="btn oro grande">Guardar recetas</button></div>
      </form>`, 'Recetas');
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
        vistaRecetas();
      } catch (e2) {
        fallo(e2);
      }
    });
  }

  // ---------- Empaque por loción ----------
  async function vistaEmpaque() {
    pintar('<p class="cargando">Cargando empaque…</p>', 'Empaque');
    let d;
    try {
      d = await api('GET', '/empaques');
    } catch (e) {
      return fallo(e);
    }
    const desde = e => ({ nombre: e.nombre, costo: e.costo || '', rinde: e.rinde || '', tamanos: e.tamanos, activo: !!e.activo });
    let lista = d.empaques.map(desde);
    const porLocion = e => (Number(e.costo) > 0 && Number(e.rinde) > 0 ? Number(e.costo) / Number(e.rinde) : 0);
    const pintarTotales = () => {
      document.getElementById('emp-total').innerHTML = [30, 50, 100].map(ml => {
        const total = lista.filter(e => e.activo && e.tamanos.includes(ml)).reduce((s, e) => s + porLocion(e), 0);
        return `<div class="kpi"><div class="t">${ml} ml</div><div class="v">${pesos(total)}</div></div>`;
      }).join('');
      lista.forEach((e, i) => {
        const $c = document.getElementById(`emp-c-${i}`);
        if ($c) $c.innerHTML = !e.activo ? 'No se usa' : porLocion(e) ? `${pesos(porLocion(e))} por loción` : '<span class="rojo">Falta precio o rinde</span>';
      });
    };
    const pintarLista = () => {
      $vista.innerHTML = `
        <p class="ayuda" style="margin-top:0">Pon <strong>lo que pagas</strong> (el metro, la hoja, el paquete) y <strong>para cuántas lociones rinde</strong>.
          Se suma al costo de cada loción. Lo que no uses, apágalo: por ejemplo, si compras bolsas ya hechas, apaga tela, cinta e hilo.</p>
        <div class="kpis" id="emp-total" style="grid-template-columns:repeat(3,1fr)"></div>
        <p class="ayuda" style="margin-top:6px">Empaque por loción según el tamaño.</p>
        <div class="lista" style="margin-top:10px">${lista.map((e, i) => `
          <div class="tarjeta empaque ${e.activo ? '' : 'inactivo'}" style="margin:0">
            <div style="display:flex;gap:8px;align-items:center">
              <button type="button" class="interruptor ${e.activo ? 'si' : ''}" data-activo="${i}" aria-label="${e.activo ? 'Apagar' : 'Prender'}"></button>
              <input data-i="${i}" data-c="nombre" value="${esc(e.nombre)}" maxlength="80" style="flex:1">
              <button type="button" class="mini-borrar" data-quitar="${i}" aria-label="Quitar">×</button>
            </div>
            ${e.activo ? `
            <div class="grid2">
              <div><label>Lo que pagas ($)</label><input data-i="${i}" data-c="costo" inputmode="numeric" value="${e.costo}" placeholder="$"></div>
              <div><label>Rinde para (lociones)</label><input data-i="${i}" data-c="rinde" inputmode="decimal" value="${e.rinde}" placeholder="0"></div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;gap:8px">
              <div class="chips" style="grid-template-columns:repeat(3,52px);gap:6px">${[30, 50, 100].map(ml => `
                <button type="button" data-i="${i}" data-ml="${ml}" class="${e.tamanos.includes(ml) ? 'activo' : ''}" style="padding:7px 0;font-size:.8rem">${ml}</button>`).join('')}</div>
              <div class="sec" id="emp-c-${i}" style="text-align:right"></div>
            </div>` : `<div class="sec" id="emp-c-${i}" style="margin-top:6px"></div>`}
          </div>`).join('')}</div>
        <div class="acciones">
          <button type="button" class="btn" id="emp-agregar">+ Agregar otro</button>
          <button type="button" class="btn oro grande" id="emp-guardar">Guardar empaque</button>
        </div>`;
      pintarTotales();
    };
    pintar('', 'Empaque');
    pintarLista();
    $vista.oninput = ev => {
      const t = ev.target;
      if (t.dataset.i === undefined || !t.dataset.c) return;
      lista[Number(t.dataset.i)][t.dataset.c] = t.dataset.c === 'costo' ? t.value.replace(/[^\d]/g, '') : t.value;
      pintarTotales();
    };
    $vista.onclick = async ev => {
      const sw = ev.target.closest('[data-activo]');
      if (sw) {
        const e = lista[Number(sw.dataset.activo)];
        e.activo = !e.activo;
        return pintarLista();
      }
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
        if (!confirm(`¿Quitar "${lista[Number(quitar.dataset.quitar)].nombre}"? Si solo no lo usas por ahora, mejor apágalo.`)) return;
        lista.splice(Number(quitar.dataset.quitar), 1);
        return pintarLista();
      }
      if (ev.target.id === 'emp-agregar') {
        lista.push({ nombre: '', costo: '', rinde: '', tamanos: [30, 50, 100], activo: true });
        pintarLista();
        $vista.querySelector(`[data-i="${lista.length - 1}"][data-c="nombre"]`).focus();
        return;
      }
      if (ev.target.id === 'emp-guardar') {
        try {
          const r = await api('PUT', '/empaques', { empaques: lista.filter(e => e.nombre.trim()) });
          lista = r.empaques.map(desde);
          pintarLista();
          aviso('Empaque guardado');
        } catch (e2) {
          fallo(e2);
        }
      }
    };
  }

  // ---------- Recordatorios (notificaciones de este panel) ----------
  const AVISOS = {
    inventario: ['🛒 Inventario', 'Cuando una esencia o insumo ya no alcanza (Comprar ya)'],
    diario: ['📋 Pendientes', 'Entregas de mañana, atrasadas, por preparar y por cobrar'],
    seguridad: ['🔐 Seguridad', 'Intentos fallidos de contraseña o cambio de contraseña'],
    quietas: ['🧴 Esencias quietas', 'El día 1 de cada mes: esencias sin ventas en 60 días'],
    respaldo: ['💾 Copia de seguridad', 'Si la copia diaria falla, y cada semana para descargarla (solo si hubo cambios)'],
  };
  const soportaPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const esIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
  const instalada = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const claveBytes = b64 => {
    const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
    return Uint8Array.from(s, c => c.charCodeAt(0));
  };
  async function suscripcionActual() {
    if (!soportaPush()) return null;
    const reg = await navigator.serviceWorker.getRegistration('/nk-system2/');
    return reg ? reg.pushManager.getSubscription() : null;
  }

  async function vistaAvisos() {
    pintar('<p class="cargando">Cargando…</p>', 'Recordatorios');
    let d;
    let sub = null;
    try {
      [d, sub] = await Promise.all([api('GET', '/avisos'), suscripcionActual().catch(() => null)]);
    } catch (e) {
      return fallo(e);
    }
    const pintarTodo = () => {
      const c = d.config;
      const horas = Array.from({ length: 16 }, (_, i) => i + 5);
      const hora12 = h => `${h % 12 || 12}:00 ${h < 12 ? 'a. m.' : 'p. m.'}`;
      let estado;
      if (!soportaPush() && esIOS() && !instalada()) {
        estado = `<div class="alerta info">En iPhone primero agrega el panel a la pantalla de inicio:
          toca <strong>Compartir</strong> → <strong>Agregar a inicio</strong>, ábrelo desde ese ícono, entra y vuelve aquí. (Necesita iOS 16.4 o más reciente.)</div>`;
      } else if (!soportaPush()) {
        estado = '<div class="alerta">Este navegador no permite notificaciones. En Android usa Chrome.</div>';
      } else if (sub) {
        estado = `<div class="estado-push si"><span>✓ Activadas en este celular</span>
          <button type="button" class="mini" id="desactivar">Desactivar aquí</button></div>`;
      } else if (Notification.permission === 'denied') {
        estado = `<div class="alerta">Las notificaciones están bloqueadas para este sitio. Actívalas en los ajustes del navegador
          (permisos del sitio → Notificaciones) y vuelve a intentar.</div>`;
      } else {
        estado = `<form id="fact" class="tarjeta" style="margin:0">
          <label for="nomdisp" style="margin-top:0">¿De quién es este celular?</label>
          <input id="nomdisp" maxlength="40" placeholder="Ej. Celular de Ana" required>
          <div class="acciones"><button class="btn oro">🔔 Activar notificaciones en este celular</button></div>
        </form>`;
      }
      $vista.innerHTML = `
        ${estado}
        <h2>Celulares que reciben avisos</h2>
        <div class="lista tarjeta compacta">${d.dispositivos.length ? d.dispositivos.map(x => `
          <div class="perfume"><div class="linea"><div>📱 ${esc(x.nombre)}<div class="sec">desde ${fechaCorta(x.creado)}</div></div>
            <button type="button" class="mini" data-quitar-disp="${x.id}">Quitar</button></div></div>`).join('')
          : '<p class="vacio" style="padding:14px">Ninguno todavía. Actívalas en cada celular desde esta pantalla.</p>'}</div>

        <form id="fav">
          <h2>¿Qué avisar?</h2>
          <div class="lista tarjeta compacta">${Object.entries(AVISOS).map(([t, [nombre, desc]]) => `
            <label class="aviso-op"><div><div>${nombre}</div><div class="sec">${desc}</div></div>
              <input type="checkbox" data-t="${t}" ${c.activos.includes(t) ? 'checked' : ''}></label>`).join('')}
            <label class="aviso-op"><div><div>🙈 Ocultar el detalle</div><div class="sec">La notificación solo dice "Recordatorio: tienes un aviso nuevo". El detalle se ve aquí.</div></div>
              <input type="checkbox" id="ocultar" ${c.ocultar ? 'checked' : ''}></label>
          </div>
          <label for="hora">Hora de los avisos diarios (pendientes y esencias quietas)</label>
          <select id="hora">${horas.map(h => `<option value="${h}" ${h === c.hora ? 'selected' : ''}>${hora12(h)}</option>`).join('')}</select>
          <p class="ayuda">Los pendientes solo llegan si hay algo. Inventario y seguridad llegan en el momento.</p>
          <div class="acciones fila2">
            <button type="button" class="btn" id="prueba" ${d.dispositivos.length ? '' : 'disabled'}>Enviar prueba</button>
            <button class="btn oro">Guardar</button>
          </div>
        </form>

        <h2>Últimos avisos</h2>
        <div class="lista tarjeta compacta">${d.ultimos.length ? d.ultimos.map(a => `
          <div class="perfume"><div class="linea"><div style="white-space:pre-line;min-width:0">${esc(a.texto)}
            ${a.error ? `<div class="sec rojo">${esc(a.error)}</div>` : ''}</div>
            <div class="der"><span class="etiqueta ${a.ok ? 'verde' : 'rojo'}">${a.ok ? 'Enviado' : 'Falló'}</span>
              <div class="sec">${fechaCorta(new Date(Date.parse(a.fecha.replace(' ', 'T') + 'Z') - 5 * 3600e3).toISOString())}</div></div></div></div>`).join('')
          : '<p class="vacio" style="padding:14px">Aún no se ha enviado ningún aviso.</p>'}</div>`;

      document.getElementById('fact')?.addEventListener('submit', async e => {
        e.preventDefault();
        const boton = e.target.querySelector('button');
        boton.disabled = true;
        try {
          if (await Notification.requestPermission() !== 'granted') throw new Error('No diste permiso para las notificaciones.');
          const reg = await navigator.serviceWorker.register('/nk-system2/sw.js', { scope: '/nk-system2/' });
          // Se espera a que el receptor quede activo. (No se usa serviceWorker.ready: si el
          // panel se abrió como "/nk-system2" sin barra final, eso nunca termina.)
          await new Promise((listo, error) => {
            const w = reg.installing || reg.waiting || reg.active;
            if (!w || w.state === 'activated') return listo();
            const t = setTimeout(() => error(new Error('El celular tardó demasiado. Intenta de nuevo.')), 20000);
            w.addEventListener('statechange', () => {
              if (w.state === 'activated') { clearTimeout(t); listo(); }
              if (w.state === 'redundant') { clearTimeout(t); error(new Error('No se pudo instalar. Intenta de nuevo.')); }
            });
          });
          sub = await reg.pushManager.getSubscription()
            || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: claveBytes(d.clavePublica) });
          d = await api('POST', '/avisos/dispositivos', { nombre: e.target.nomdisp.value, suscripcion: sub.toJSON() });
          aviso('Notificaciones activadas en este celular');
          pintarTodo();
        } catch (e2) {
          aviso(e2.message || 'No se pudo activar.', true);
          boton.disabled = false;
        }
      });
      document.getElementById('desactivar')?.addEventListener('click', async () => {
        try {
          await api('POST', '/avisos/salir', { endpoint: sub.endpoint });
          await sub.unsubscribe();
          sub = null;
          d = await api('GET', '/avisos');
          aviso('Desactivadas en este celular');
          pintarTodo();
        } catch (e2) {
          fallo(e2);
        }
      });
      $vista.onclick = async e => {
        const q = e.target.closest('[data-quitar-disp]');
        if (!q || !confirm('¿Quitar ese celular? Dejará de recibir avisos.')) return;
        try {
          d = await api('DELETE', `/avisos/dispositivos/${q.dataset.quitarDisp}`);
          sub = await suscripcionActual().catch(() => null);
          aviso('Celular quitado');
          pintarTodo();
        } catch (e2) {
          fallo(e2);
        }
      };
      const f = document.getElementById('fav');
      f.addEventListener('submit', async e => {
        e.preventDefault();
        try {
          d = await api('PUT', '/avisos', {
            activos: [...f.querySelectorAll('[data-t]')].filter(x => x.checked).map(x => x.dataset.t),
            hora: Number(f.hora.value),
            ocultar: f.ocultar.checked,
          });
          aviso('Recordatorios guardados');
          pintarTodo();
        } catch (e2) {
          fallo(e2);
        }
      });
      document.getElementById('prueba').addEventListener('click', async e => {
        e.target.disabled = true;
        e.target.textContent = 'Enviando…';
        try {
          const r = await api('POST', '/avisos/prueba');
          d = r;
          aviso(r.ok ? 'Enviada. Debe llegar en unos segundos.' : 'No se pudo enviar: ' + r.errores.join(' · '), !r.ok);
          pintarTodo();
        } catch (e2) {
          fallo(e2);
          e.target.disabled = false;
          e.target.textContent = 'Enviar prueba';
        }
      });
    };
    pintarTodo();
  }

  // ---------- Clientes: recargas y cobros por WhatsApp ----------
  // El panel no envía nada solo: arma el mensaje y abre WhatsApp para que lo envíes tú.
  const linkWa = (tel, txt) => `https://wa.me/${tel || ''}?text=${encodeURIComponent(txt)}`;
  const primerNombre = n => {
    const p = String(n || '').trim().split(/\s+/)[0] || '';
    return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
  };
  const perfumeTxt = x => `${x.esencia}${x.casa ? ` (inspirado en ${x.casa})` : ''}`;
  const msgRecarga = r => `Hola ${primerNombre(r.cliente)} 👋 Te escribimos de ANKARA Perfumería.\n\n` +
    `¿Cómo te ha ido con tu ${perfumeTxt(r)}? Por el tiempo, ya debe estar por terminarse 🧴✨\n\n` +
    `¿Te preparamos otro de ${r.tamano_ml} ml? Respóndenos y te lo apartamos.`;
  const msgCobro = d => `Hola ${primerNombre(d.cliente)} 👋 Te escribimos de ANKARA Perfumería.\n\n` +
    `Te recordamos el saldo pendiente de ${pesos(d.total)} por:\n` +
    d.items.map(i => `• ${i.esencia} ${i.tamano_ml} ml · ${pesos(i.precio)}`).join('\n') +
    `\n\nCuando puedas nos confirmas el pago. ¡Muchas gracias! 🙏`;
  const msgPedido = v => {
    const estado = {
      por_preparar: 'Ya estamos preparando tu perfume.',
      preparada: 'Tu perfume ya está listo ✅',
      entregada: '¡Ya fue entregado! Que lo disfrutes ✨',
    }[v.estado];
    return `Hola ${primerNombre(v.cliente)} 👋 Este es el resumen de tu pedido en ANKARA Perfumería:\n\n` +
      `🧴 ${perfumeTxt(v)} · ${v.tamano_ml} ml\n💵 ${pesos(v.precio)}${v.pagada_en ? ' · pagado ✓' : ''}\n` +
      (v.entrega && v.estado !== 'entregada' ? `📅 Entrega: ${fechaCorta(v.entrega)}\n` : '') +
      `\n${estado}\n\n¡Gracias por tu compra!`;
  };
  const telTxt = t => (t ? (t.startsWith('57') && t.length === 12 ? t.slice(2).replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3') : '+' + t) : '');
  const botonWa = (tel, txt, clave, etiqueta) =>
    `<a class="btn wa" href="${linkWa(tel, txt)}" target="_blank" rel="noopener" ${clave ? `data-recordado="${esc(clave)}"` : ''}>💬 ${etiqueta}</a>`;
  // Al tocar un botón de WhatsApp con recordatorio, se marca como enviado.
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-recordado]');
    if (!a) return;
    api('POST', '/clientes/recordado', { clave: a.dataset.recordado })
      .then(() => setTimeout(() => { if (location.hash.startsWith('#clientes')) vistaClientes(); }, 800))
      .catch(() => {});
  });

  const cuandoRecarga = r => (r.faltan < 0 ? `debía recargar hace ${-r.faltan} d` : r.faltan === 0 ? 'le toca hoy' : `le toca en ${r.faltan} d`);

  async function vistaClientes() {
    pintar('<p class="cargando">Cargando clientes…</p>', 'Clientes');
    let d;
    try {
      d = await api('GET', '/clientes');
    } catch (e) {
      return fallo(e);
    }
    const sinTel = '<div class="sec rojo">Sin teléfono: al tocar, eliges el contacto en WhatsApp. Agrégalo editando una de sus ventas.</div>';
    const deben = d.deben.filter(x => x.mostrar);
    const yaCobrados = d.deben.filter(x => !x.mostrar);
    pintar(`
      <p class="ayuda" style="margin-top:0">El mensaje va listo: tocas el botón, se abre WhatsApp y lo envías tú. Puedes cambiarlo antes de enviar.</p>

      <h2>🔁 Para recordar recarga</h2>
      <div class="lista">${d.recargas.map(r => `
        <div class="tarjeta cliente">
          <div class="linea"><div><div class="principal">${esc(r.cliente)}</div>
            <div class="sec">${esc((r.codigo ? r.codigo + ' · ' : '') + r.esencia)} · ${r.tamano_ml} ml${marcaHtml(r)}</div>
            <div class="sec">Lo pide cada ~${r.cada} días (${r.veces} veces) · último ${fechaCorta(r.ultima)}</div></div>
            <span class="etiqueta ${r.faltan <= 0 ? 'rojo' : 'amarillo'}">${cuandoRecarga(r)}</span></div>
          ${r.telefono ? `<div class="sec">📱 ${telTxt(r.telefono)}</div>` : sinTel}
          ${botonWa(r.telefono, msgRecarga(r), r.clave, 'Recordar recarga')}
        </div>`).join('') || `<p class="vacio">Nadie por recargar en los próximos ${d.avisarAntes} días.</p>`}</div>

      <h2>💳 Deben</h2>
      <div class="lista">${deben.map(x => `
        <div class="tarjeta cliente">
          <div class="linea"><div><div class="principal">${esc(x.cliente)}</div>
            <div class="sec">${x.items.map(i => `${esc(i.esencia)} ${i.tamano_ml} ml`).join(' · ')}</div>
            <div class="sec">Entregado hace ${x.dias} días${x.recordado ? ` · último cobro ${fechaCorta(x.recordado)}` : ''}</div></div>
            <div class="cant">${pesos(x.total)}</div></div>
          ${x.telefono ? `<div class="sec">📱 ${telTxt(x.telefono)}</div>` : sinTel}
          ${botonWa(x.telefono, msgCobro(x), x.clave, 'Recordar pago')}
        </div>`).join('') || '<p class="vacio">Nadie debe por ahora. 🎉</p>'}</div>
      ${yaCobrados.length ? `<p class="ayuda">Ya les escribiste hace poco (vuelven a salir en 3 días): ${yaCobrados.map(x => `${esc(x.cliente)} ${pesos(x.total)}`).join(' · ')}</p>` : ''}

      <details class="mas-info">
        <summary>Todos los clientes (${d.clientes.length})</summary>
        <div class="lista tarjeta compacta">${d.clientes.map(c => `
          <div class="perfume"><div class="linea"><div><div>${esc(c.nombre)}</div>
            <div class="sec">${c.pedidos} ${c.pedidos === 1 ? 'pedido' : 'pedidos'} · último ${fechaCorta(c.ultima)}${c.telefono ? ' · 📱 ' + telTxt(c.telefono) : ''}</div>
            ${c.frecuentes.map(f => `<div class="sec">🔁 ${esc(f.esencia)} cada ~${f.cada} d · próximo ${fechaCorta(f.proxima)}</div>`).join('')}</div>
            <div class="der">${pesos(c.total)}</div></div></div>`).join('') || '<p class="vacio" style="padding:14px">Aún no hay ventas con nombre de cliente.</p>'}</div>
      </details>
      <p class="ayuda">La recarga se calcula cuando un cliente ha pedido el mismo perfume 2 veces o más, y sale ${d.avisarAntes} días antes de la fecha estimada.</p>`, 'Clientes');
  }

  // ---------- Más ----------
  function estadoCopiaHtml(c) {
    if (!c) return '';
    const cuando = c.dias === null ? 'Nunca has descargado una copia.' : c.dias === 0 ? 'Última copia descargada: hoy.' : `Última copia descargada: hace ${c.dias} día${c.dias === 1 ? '' : 's'}.`;
    return `<div class="alerta ${c.recordar ? '' : 'info'}">${c.recordar ? '💾 ' : '✓ '}${cuando}${c.recordar ? ' Hubo cambios desde entonces: descárgala.' : ''}</div>`;
  }

  function vistaMas() {
    api('GET', '/respaldo/estado').then(c => {
      const el = document.getElementById('estcopia');
      if (el) el.innerHTML = estadoCopiaHtml(c);
    }).catch(() => {});
    pintar(`
      <div class="lista">
        <a class="fila" href="#recetas">
          <div><div class="principal">⚖️ Recetas y ganancia</div><div class="sec">Lo que lleva cada tamaño, su precio y cuánto ganas</div></div>
          <div class="der">›</div></a>
        <a class="fila" href="#empaque">
          <div><div class="principal">🎁 Empaque por loción</div><div class="sec">Bolsa, logos, etiqueta, tarjeta…</div></div>
          <div class="der">›</div></a>
        <a class="fila" href="#clientes">
          <div><div class="principal">👥 Clientes</div><div class="sec">Recargas y pagos pendientes por WhatsApp</div></div>
          <div class="der">›</div></a>
        <a class="fila" href="#avisos">
          <div><div class="principal">🔔 Recordatorios</div><div class="sec">Notificaciones en el celular: inventario, pendientes, seguridad…</div></div>
          <div class="der">›</div></a>
      </div>

      <h2>Copia de seguridad</h2>
      <p class="ayuda">El servidor guarda una copia automática cada día (las últimas 14). Descarga una cada semana y guárdala en tu Drive o correo, por si el servidor falla.</p>
      <div id="estcopia"></div>
      <div class="acciones"><a class="btn" id="bajarcopia" href="/nk-system2/api/respaldo" download>⬇️ Descargar copia</a></div>

      <details class="mas-info">
        <summary>Cambiar contraseña</summary>
        <form id="fp">
          <label for="actual">Contraseña actual</label><input id="actual" type="password" autocomplete="current-password" required>
          <label for="nueva">Nueva contraseña (mínimo 8)</label><input id="nueva" type="password" autocomplete="new-password" minlength="8" required>
          <label for="nueva2">Repite la nueva</label><input id="nueva2" type="password" autocomplete="new-password" minlength="8" required>
          <div class="acciones"><button class="btn">Cambiar contraseña</button></div>
        </form>
      </details>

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
        // Este celular deja de recibir avisos al cerrar sesión.
        const s2 = await suscripcionActual().catch(() => null);
        if (s2) {
          await api('POST', '/avisos/salir', { endpoint: s2.endpoint }).catch(() => {});
          await s2.unsubscribe().catch(() => {});
        }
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
