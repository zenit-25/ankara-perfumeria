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

  // ---------- Utilidades ----------
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const pesos = n => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
  const num = n => (Math.round((Number(n) || 0) * 1000) / 1000).toLocaleString('es-CO', { maximumFractionDigits: 3 });
  const cant = (n, u) => `${num(n)} ${u === 'und' ? 'und' : u}`;
  const hoy = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
  const fechaCorta = f => {
    if (!f) return '';
    const [a, m, d] = f.slice(0, 10).split('-');
    return `${d}/${m}/${a}`;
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
    const vistas = { ventas: vistaVentas, nueva: vistaNueva, venta: () => vistaVenta(id), inventario: vistaInventario, recetas: vistaRecetas, mas: vistaMas };
    marcarNav(sec === 'nueva' || sec === 'venta' ? 'ventas' : sec);
    (vistas[sec] || vistaVentas)();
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
        <div class="der"><div class="cant">${pesos(v.precio)}</div></div>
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
            </div>
            <div class="necesita">${cant(i.necesita, i.unidad)}</div>
          </label>`).join('') || '<p class="vacio">La receta de este tamaño está vacía.</p>'}
        </div>
        <div class="acciones">
          <button class="btn oro grande" id="lista" disabled>✓ Loción lista</button>
          <p class="ayuda" style="text-align:center">Marca cada insumo a medida que lo usas. Al terminar se descuenta todo del inventario.</p>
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
      return partes.length ? `Alcanza para · ${partes.join(' · ')}` : 'Configura la receta para ver cuánto alcanza';
    };
    const fila = i => `
      <button class="fila" data-id="${i.id}">
        <div>
          <div class="principal">${esc((i.codigo ? i.codigo + ' · ' : '') + i.nombre)} ${i.por_reponer ? '<span class="etiqueta rojo">Reponer</span>' : ''}</div>
          <div class="sec">${alcanzaTxt(i)}</div>
        </div>
        <div class="der"><div class="cant ${i.cantidad < 0 || i.por_reponer ? 'baja' : ''}">${cant(i.cantidad, i.unidad)}</div>
        ${i.minimo > 0 ? `<div class="sec">mín. ${cant(i.minimo, i.unidad)}</div>` : ''}</div>
      </button>`;
    const basicos = insumos.filter(i => NOMBRES_BASICOS[i.tipo]);
    const frascos = insumos.filter(i => i.tipo === 'frasco');
    const esencias = insumos.filter(i => i.tipo === 'esencia');
    const reponer = insumos.filter(i => i.por_reponer || i.cantidad < 0);
    pintar(`
      ${reponer.length ? `<div class="alerta">Por reponer: ${reponer.map(i => esc(i.nombre)).join(', ')}</div>` : ''}
      <h2>Alcohol, fijador y potenciador</h2>
      <div class="lista">${basicos.map(fila).join('')}</div>
      <h2>Frascos</h2>
      <div class="lista">${frascos.map(fila).join('')}</div>
      <h2>Esencias (${esencias.length})</h2>
      <input id="filtro" placeholder="Buscar esencia…" value="${esc(filtroEsencias)}" autocomplete="off">
      <div class="lista" id="esencias" style="margin-top:8px"></div>
      <div class="acciones"><button class="btn oro" id="agregar">+ Agregar esencia</button></div>`, 'Inventario');
    const $esencias = document.getElementById('esencias');
    const pintarEsencias = () => {
      const t = normal(filtroEsencias);
      const vis = esencias.filter(e => !t || normal(e.nombre).includes(t) || normal(e.codigo).includes(t));
      $esencias.innerHTML = vis.map(fila).join('') ||
        `<p class="vacio">${esencias.length ? 'Ninguna coincide.' : 'Aún no hay esencias. Agrégalas con el botón de abajo o se crean solas al registrar una venta.'}</p>`;
    };
    pintarEsencias();
    document.getElementById('filtro').addEventListener('input', e => {
      filtroEsencias = e.target.value;
      pintarEsencias();
    });
    $vista.onclick = e => {
      const b = e.target.closest('.fila[data-id]');
      if (b) hojaInsumo(insumos.find(i => i.id === Number(b.dataset.id)));
    };
    document.getElementById('agregar').addEventListener('click', () => hojaNuevaEsencia(insumos));
  }

  async function hojaInsumo(i) {
    const esEsencia = i.tipo === 'esencia';
    const esBasico = !!NOMBRES_BASICOS[i.tipo];
    abrirHoja(`
      <button class="cerrar" aria-label="Cerrar">×</button>
      <h3>${esc((i.codigo ? i.codigo + ' · ' : '') + i.nombre)}</h3>
      <div class="sec">Tienes <strong class="cant ${i.cantidad < 0 ? 'baja' : ''}">${cant(i.cantidad, i.unidad)}</strong></div>

      <form id="fc">
        <label for="compra">Sumar compra (${i.unidad})</label>
        <div class="grid2"><input id="compra" inputmode="decimal" placeholder="Ej. 100"><button class="btn oro">Sumar</button></div>
      </form>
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
        <label for="minimo">Avisarme cuando queden (${i.unidad}) o menos</label>
        <input id="minimo" inputmode="decimal" value="${i.minimo || ''}" placeholder="0 = sin aviso">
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
    document.getElementById('fc').addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await api('POST', `/insumos/${i.id}/movimiento`, { tipo: 'compra', cantidad: e.target.compra.value });
        recargar('Compra sumada al inventario');
      } catch (e2) {
        fallo(e2);
      }
    });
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
      const datos = { minimo: f.minimo.value || 0 };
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
        $h.innerHTML = movimientos.map(m => `<div><span>${fechaCorta(m.fecha)} · ${motivos[m.motivo]}${m.tamano_ml ? ` ${m.tamano_ml} ml` : ''}${m.nota ? ' · ' + esc(m.nota) : ''}</span>
          <span class="${m.delta < 0 ? 'cant baja' : 'cant'}">${m.delta > 0 ? '+' : ''}${cant(m.delta, i.unidad)}</span></div>`).join('') || 'Sin movimientos todavía.';
      }
    } catch {
      /* el historial es opcional */
    }
  }

  async function hojaNuevaEsencia(insumos) {
    await cargarCatalogo();
    let elegida = null;
    abrirHoja(`
      <button class="cerrar" aria-label="Cerrar">×</button>
      <h3>Agregar esencia</h3>
      <form id="fn">
        <label>Esencia</label>
        <div id="buscador"></div>
        <div class="grid2">
          <div><label for="cantidad">Cantidad que tienes (g)</label><input id="cantidad" inputmode="decimal" placeholder="0"></div>
          <div><label for="minimo">Avisar con (g) o menos</label><input id="minimo" inputmode="decimal" placeholder="0"></div>
        </div>
        <p class="error" id="err" hidden></p>
        <div class="acciones"><button class="btn oro">Agregar al inventario</button></div>
      </form>`);
    buscadorEsencia(document.getElementById('buscador'), insumos, e => (elegida = e));
    document.getElementById('fn').addEventListener('submit', async e => {
      e.preventDefault();
      const err = document.getElementById('err');
      if (!elegida) {
        err.textContent = 'Elige o escribe la esencia.';
        err.hidden = false;
        return;
      }
      if (elegida.id) {
        err.textContent = 'Esa esencia ya está en el inventario. Tócala en la lista para sumar una compra.';
        err.hidden = false;
        return;
      }
      try {
        await api('POST', '/insumos', { nombre: elegida.nombre, codigo: elegida.codigo, cantidad: e.target.cantidad.value || 0, minimo: e.target.minimo.value || 0 });
        cerrarHoja();
        aviso('Esencia agregada');
        vistaInventario();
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
    pintar(`
      <p class="ayuda">Cuánto lleva cada loción según el tamaño del frasco. Esto es lo que aparece en el checklist y se descuenta del inventario al preparar.</p>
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
      } catch (e2) {
        fallo(e2);
      }
    });
  }

  // ---------- Más ----------
  function vistaMas() {
    pintar(`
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
