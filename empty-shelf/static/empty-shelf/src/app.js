'use strict';

const {
  COUPLING16,
  COUPLING_PRICE_CENTS,
  EXAMPLES,
  buildText,
  createInitialState,
  evaluateState,
  fmt16,
  fmtSignedUsd,
  fmtUsd,
  getBinMap,
  getOpenCountRequests,
  markBinEmpty,
  mathText,
  parseCustomerRequest,
  replayAsNextAssociate,
  resetState,
  resolveCountConfirmZero,
  restockBin,
  switchLanguage,
} = require('../../../src/lib/solver');
const {
  addSize,
  createEdits,
  formatShelfText,
  isEdited,
  isSameBin,
  isUntouched,
  parseShelfText,
  removeSize,
  setStock,
  shelfBins,
} = require('../../../src/lib/shelf');
const { CLOSET_BINS, isCloset, isItemName, itemName } = require('../../../src/lib/closet');
const { hasForgeHost, hearOthers, invokeResolver, openJiraIssue, tellOthers } = require('./bridge');

// What the banner says when somebody else changes the shelf while this page is open.
const LIVE = {
  en: {
    empty_unverified: (id) => `Somebody just marked ${id} empty. This build goes around it.`,
    verified_out: (id) => `Somebody just counted ${id}: 0.`,
    stocked: (id) => `Somebody just restocked ${id}.`,
    other: (id) => `Somebody just changed ${id}.`,
    swapped: 'Somebody just changed the bins on this shelf.',
  },
  es: {
    empty_unverified: (id) => `Alguien acaba de marcar ${id} como vacía. Este armado no la usa.`,
    verified_out: (id) => `Alguien acaba de contar ${id}: 0.`,
    stocked: (id) => `Alguien acaba de reponer ${id}.`,
    other: (id) => `Alguien acaba de cambiar ${id}.`,
    swapped: 'Alguien acaba de cambiar las gavetas de este estante.',
  },
};
// Restocking puts back the number the shelf started with, so the button says that number.
const fullCount = (bin) => bin.initialRecordedStock ?? bin.recordedStock;
const { drawBin } = require('./bin-view');
const { drawRun } = require('./run-view');
const { drawInventory } = require('./inventory-view');
const { pretendHistory, summarize } = require('../../../src/lib/audit');

const I18N = {
  es: {
    eyebrowJira: 'Anaquel vacío',
    eyebrowOffline: 'Anaquel vacío',
    closeWord: 'cerrado',
    size: (l) => (isItemName(l) ? itemName(l, 'es') : l === 'close' ? 'cerrado' : `${l}"`),
    topLineJira: 'Tubo de 1/2". Una gaveta vacía abre una solicitud de conteo en Jira.',
    topLineOffline: 'Tubo de 1/2". Gaveta vacía → conteo en Jira. Aquí no se envía.',
    tapHint: 'Toma las amarillas. ¿Gaveta vacía? Tócala.',
    tapHintNone: '¿Gaveta vacía? Tócala.',
    itsEmpty: 'Está vacía',
    takeN: (n) => `Toma ${n}`,
    inStock: (n) => `${n} aquí`,
    emptyTag: 'Vacía',
    systemSays: (n) => `Sistema dice ${n}`,
    toCount: 'Contar',
    countedTag: 'Contada: 0',
    notSentTag: 'Sin enviar',
    unknownTag: 'Sin verificar',
    alsoCouplings: (n) => (n === 1 ? '+ 1 cople' : `+ ${n} coples`),
    emptyLine: (size) => `Gaveta de ${size} vacía.`,
    openLine: (ref) => `${ref} pide un conteo.`,
    noFitSay: (size) => `No sale justo en ${size}. Elige lo más cercano:`,
    shorter: '1 pulgada menos',
    longer: '1 pulgada más',
    bayLabel: 'BAHÍA B-14',
    stockShort: 'Sist:',
    replayShort: (n, list) =>
      `Ahora: asociado #${n}. ${list ? `Se omite: ${list}.` : 'Todas las gavetas disponibles.'}`,
    headlineNoBins: ['Este anaquel', 'no tiene gavetas.'],
    headlineNoStock: ['En este anaquel', 'no queda nada.'],
    noBinsMsg: 'Quitaste todas las gavetas.',
    noStockMsg: 'Ninguna gaveta tiene existencia. Sube una cantidad o restablece el anaquel.',
    btnResetShelf: 'Restablecer anaquel',
    btnShowBins: 'Ver gavetas',
    obsNoStock: 'Sin existencia',
    obsEmptyHere: 'Vacío · solo esta pantalla',
    fitNeedLength: 'Falta el largo',
    headline: (n) => [`El sistema dice ${n}.`, 'La gaveta dice 0.'],
    pageSubJira:
      '¿La gaveta está vacía y el sistema dice 1? Busca otro armado exacto y abre una solicitud de conteo en Jira. No borra existencia.',
    pageSubOffline:
      '¿La gaveta está vacía y el sistema dice 1? Busca otro armado exacto y anota una solicitud local de conteo. Nada va a Jira.',
    refresh: 'Actualizar',
    nextAssoc: 'Siguiente asociado',
    reset: 'Reiniciar vista',
    opsHeading: 'Anaquel de demostración',
    reqLabel: '¿Qué largo?',
    pipeKind: 'Tubo negro de 1/2"',
    binsTitle: 'Gavetas y existencia',
    aboutTitle: 'Detalles y registro',
    demoNote:
      'Anaquel de demostración. Tus cambios duran solo en esta pantalla: no se guardan y no van a Jira. Las solicitudes de conteo usan las seis gavetas fijas.',
    addLabel: 'Agregar largo de niple',
    addBtn: 'Agregar',
    addError: {
      unreadable: 'Escribe un largo, como 7-1/2.',
      sixteenth: 'Usa pasos de 1/16".',
      range: 'Entre 1-1/2" y 48".',
      duplicate: 'Ese largo ya está en el anaquel.',
      full: 'El anaquel admite 12 largos.',
      stock: 'La cantidad va de 0 a 20.',
    },
    removeBtn: 'Quitar',
    demoSize: 'Largo de demo',
    primaryEmpty: (bin) => (bin.close ? 'Gaveta de niple cerrado vacía' : `Gaveta de ${bin.label}" vacía`),
    was: 'Antes',
    stillSays: (bin) =>
      `La existencia registrada sigue en ${bin.recordedStock} hasta que alguien lo cuente.`,
    countedZero: 'Contado: la existencia registrada ahora es 0.',
    reqLine: (ref) => `Solicitud de conteo ${ref} abierta.`,
    localOnlyLine: 'Largo de demo: vacío solo en esta pantalla, sin solicitud de conteo.',
    notSentLine: 'Jira aún no tiene la solicitud de conteo.',
    approxNote: (v) => `"Más o menos ${v}": calculado para exactamente ${v}".`,
    pipeNote: 'Tubo de 1/2".',
    chooseMsg: 'Dos largos. ¿Cuál?',
    otherPipeMsg: (size) =>
      `Este anaquel solo tiene tubo de 1/2". No hay armado para ${size}". ¿Es el largo? Escribe "${size} pulgadas de largo".`,
    equivPrefix: 'Equivalente en inglés: ',
    parserNote:
      'Lee un largo en una frase en español o inglés (palabras, fracciones, pies y pulgadas). Código determinista, sin IA.',
    breakdownSummary: 'Precio y cálculo',
    queueTitle: 'Solicitudes de conteo',
    closingSub:
      'Empty Shelf usa un catálogo y precios sintéticos para demostración. Valores supuestos para tubería nominal 1/2" (+1/2" por cople, niple cerrado de 1-1/8"). Sin escrituras reales de inventario, sin datos personales ni marca de empleador.',
    assocLabel: (n) => `Asociado #${n}`,
    syncJiraOk: (pk) => `Guardado en ${pk}`,
    syncJiraWarn: (pk) => `Revisa ${pk}`,
    syncOffline: 'Anaquel de prueba',
    syncLoading: 'Sincronizando con Jira…',
    offlineBanner:
      'Anaquel de prueba. Existencias y precios inventados. Nada va a Jira.',
    openReqs: (n) => (n === 1 ? '1 solicitud de conteo abierta' : `${n} solicitudes de conteo abiertas`),
    openShort: (n) => (n === 1 ? '1 abierta' : `${n} abiertas`),
    shelfAvail: (a, t) => `${a}/${t} gavetas disponibles`,
    shelfLoading: 'Cargando estado de Jira…',
    shelfUnverified: 'Sin verificar en Jira',
    sessionInitJira: (pk) =>
      `Pasillo de prueba B-14 · Tubo de 1/2" · Compartido en Jira (${pk}).`,
    sessionInitJiraLocalOnly: (pk, localList) =>
      `Pasillo de prueba B-14 (${pk}) · Solo en esta pantalla, aún no está en Jira: ${localList.map(I18N.es.size).join(', ')}.`,
    sessionUnverifiedJira:
      'Pasillo de prueba B-14 · Jira aún no carga. No hay sugerencias hasta que cargue.',
    sessionInitOffline: 'Pasillo de prueba B-14 · Tubo de 1/2" · Existencia inventada.',
    sessionReplayedOffline: (n, ex) =>
      ex.length
        ? `Asociado #${n} retomó esta sesión local: se omiten las gavetas vacías (${ex.map(I18N.es.size).join(', ')}).`
        : `Asociado #${n} retomó esta sesión local: todas las gavetas siguen disponibles.`,
    sessionReplayedJira: (n, sharedEx, localEx) => {
      const fmt = (list) => list.map(I18N.es.size).join(', ');
      if (localEx.length && sharedEx.length) {
        return `Asociado #${n} actualizó desde Jira: vacías compartidas (${fmt(sharedEx)}); solo local aún sin compartir (${fmt(localEx)}).`;
      }
      if (localEx.length) {
        return `Asociado #${n} actualizó desde Jira: ${fmt(localEx)} sigue excluida solo localmente (aún sin compartir en Jira).`;
      }
      return sharedEx.length
        ? `Asociado #${n} retomó el estado compartido: se omiten automáticamente las gavetas vacías (${fmt(sharedEx)}).`
        : `Asociado #${n} retomó el estado compartido: todas las gavetas siguen disponibles.`;
    },
    fitExact: 'Ajuste exacto',
    fitNone: 'Sin ajuste exacto',
    fitInvalid: 'Entrada no válida',
    fitAmbiguous: 'Aclarar medidas',
    fitLoading: 'Cargando Jira…',
    fitUnverified: 'Anaquel sin verificar',
    initialLoadPending:
      'Cargando el anaquel desde Jira… Las sugerencias salen cuando cargue.',
    initialLoadFailedBox:
      'No se pudo cargar el anaquel desde Jira. No hay sugerencias hasta que cargue. Toca Actualizar o reintenta abajo.',
    btnRetryInitialLoad: 'Reintentar carga de Jira',
    btnVerifyLoadFirst: 'Verificar Jira primero',
    obsUnverified: 'Sin verificar',
    queueUnverified:
      'Jira aún no carga el anaquel. Reintenta para ver las solicitudes de conteo.',
    synthPrice: 'precio sintético',
    nipplesCount: (n) => (n === 1 ? '1 niple' : `${n} niples`),
    couplingsCount: (n) => (n === 1 ? '1 cople (+1/2")' : `${n} coples (+1/2" c/u)`),
    noCoupling: 'sin cople',
    deltaLine: (exList, d) => {
      const bins = exList.map(I18N.es.size).join(', ');
      const np = `${d.nippleDiff >= 0 ? '+' : ''}${d.nippleDiff}${Math.abs(d.nippleDiff) === 1 ? ' niple' : ' niples'}`;
      const cp = `${d.couplingDiff >= 0 ? '+' : ''}${d.couplingDiff}${Math.abs(d.couplingDiff) === 1 ? ' cople' : ' coples'}`;
      return `Recalculado (gaveta ${bins} vacía): ${d.currentBuild} · ${np}, ${cp} · ${fmtSignedUsd(d.priceDiffCents)} (${fmtUsd(d.baselinePriceCents)} → ${fmtUsd(d.currentPriceCents)})`;
    },
    noExactBanner: (targetStr) =>
      `Sin ajuste exacto para ${targetStr}" con las gavetas disponibles (límite: 6 niples). El ajuste de anaquel nunca se redondea.`,
    shortBy: (diffStr) => `Falta ${diffStr}"`,
    overBy: (diffStr) => `Sobra ${diffStr}"`,
    verifyPrompt:
      'Verifica la medida física en sitio y el enrosque real armado antes de sustituir o cortar una pieza.',
    invalidMsg: 'No puedo leer esa medida con certeza. Escribe un largo, como 31 pulgadas.',
    needLengthMsg: '¿Qué largo? Escribe, por ejemplo, 31 pulgadas.',
    rangeMsg: 'El largo debe ser mayor que 0 y de 600" como máximo.',
    metricMsg: 'Este anaquel trabaja en pulgadas y pies.',
    roundedNote: (v) =>
      `Entrada ajustada al 1/16" más cercano: ${v}" (el cálculo usa pasos exactos de 1/16"; el ajuste de anaquel nunca se redondea).`,
    allEmptyMsg: 'Todas las gavetas están marcadas vacías. Repón una gaveta para reanudar.',
    assumptionsHtml: [
      'Supuestos visibles: ',
      'Tubería nominal 1/2" · cada cople suma +1/2" al tramo (supuesto) · niple cerrado = 1-1/8" (valor supuesto de demostración) · máximo 6 piezas y tope por existencia registrada. Verifica siempre un acople armado físicamente antes de confiar en la longitud final. Sin escrituras reales de inventario.',
    ],
    tablePart: 'Pieza (catálogo sintético)',
    tableQty: 'Cant.',
    tableUnit: 'Unit.',
    tableSub: 'Subtotal',
    tableTotal: 'Total sintético',
    couplingRow: 'Cople 1/2" (+1/2" c/u)',
    nippleRow: (l, n16, close) => (close ? `Niple cerrado (${fmt16(n16)}")` : `Niple ${l}"`),
    recordedLbl: 'Existencia registrada',
    observedLbl: 'En anaquel',
    obsStocked: 'Disponible',
    obsEmptyUnv: 'Vacío · sin verificar',
    obsVerOut: 'Verificado en 0',
    lastUnitTag: 'última en sistema',
    inBuildTag: (n) => (n > 1 ? `En uso ×${n}` : 'En uso'),
    unsyncedTag: 'Solo local · sin sincronizar',
    notSharedYetTag: 'Solo local · aún sin compartir',
    uncertainTag: 'Jira incierto',
    quickEmptyLabel: 'Atajo en anaquel',
    quickBinEmptyBtn: (bin) =>
      `${I18N.es.size(bin.label)} (${bin.binId}) · Gaveta vacía`,
    btnBinEmpty: 'Gaveta vacía',
    btnFlaggedAgain: 'Vacía (1 solicitud)',
    btnRetrySync: 'Reintentar sincronización Jira',
    btnSyncing: 'Sincronizando…',
    btnRestock: (n) => `Reponer a ${n}`,
    btnConfirmZero: 'Conteo: 0',
    btnConfirmRetry: 'Confirmar y reintentar en Jira',
    btnCheckJira: 'Verificar en Jira',
    btnCheckAndResume: 'Verificar comentario y reanudar',
    checkJiraRetryLabel: (attempt, cycle) =>
      `Revisé Jira (ciclo ${cycle + 1}, intento #${attempt + 1}) y confirmé que no existe una solicitud abierta para esta gaveta.`,
    retryDuplicateWarning:
      'Aviso: Un ticket oculto o un retraso en la búsqueda de Jira puede hacer que un reintento manual cree un duplicado. No habrá reintento automático; si tienes duda, espera.',
    checkJiraCommentRetryLabel:
      'Revisé los comentarios en Jira y confirmé reenviar el comentario de verificación si aún no existe.',
    uncertainResolveBlockedNote:
      'No se puede resolver sin un ticket de Jira verificado. Espera el periodo de asentamiento, verifica Jira y recupera o reintenta la solicitud primero.',
    settlingWaitNote: (iso) =>
      `Periodo de asentamiento del servidor activo hasta ${iso}. Sin reintento automático; actualiza o verifica en Jira.`,
    pinnedOutcomeNote: (outcome) =>
      `Resolución pendiente fijada en "${outcome === 'confirmed_zero' ? 'Conteo: 0' : 'Reponer gaveta'}". Completa esa sincronización antes de cambiar el resultado.`,
    queueEmptyJira:
      'Nada que contar. Toca una gaveta vacía y luego "Está vacía". Eso abre una solicitud de conteo en Jira.',
    queueEmptyOffline:
      'Nada que contar. Toca una gaveta vacía y luego "Está vacía". Eso anota una solicitud local de conteo aquí.',
    openInJira: (key) => `Abrir ${key} en Jira`,
    hiddenIssueText: 'Solicitud abierta en Jira (no visible para tu cuenta)',
    jiraClosedExternally: 'Cerrada en Jira. Confirma el conteo (0) o repón la gaveta aquí.',
    reqOpenMeta: (r) =>
      `Gaveta ${r.binId} (${I18N.es.size(r.label)}). El sistema todavía dice ${r.recordedStock}.`,
    reqResolvedZero: (r) =>
      `Gaveta ${r.binId} contada: 0. El sistema ahora dice 0.`,
    reqResolvedRestock: (r) =>
      `Gaveta ${r.binId} repuesta y en uso otra vez.`,
    legendActive: 'En ensamblaje activo',
    legendStocked: 'Disponible',
    legendEmpty: 'Vacía (discrepancia)',
    legendOut: 'Verificada en 0',
    auditTitleJira: 'Registro de estado (compartido)',
    auditTitleOffline: 'Registro de estado (sesión local)',
    auditLine: (a) => {
      if (a.kind === 'init') return `Inicio de consulta (${a.detail || '20"'}) con 6 gavetas disponibles.`;
      const size = I18N.es.size(a.label);
      if (a.kind === 'flag_empty') return `Gaveta ${size}${a.binId ? ` (${a.binId})` : ''} marcada vacía → solicitud de conteo activa (existencia registrada sin borrar).`;
      if (a.kind === 'flag_failed') return `Gaveta ${size} marcada vacía localmente; falta sincronizar la solicitud en Jira.`;
      if (a.kind === 'flag_uncertain') return `Gaveta ${size} marcada vacía, pero respuesta de Jira incierta (requiere verificación antes de reintentar).`;
      if (a.kind === 'duplicate_tap') return `Toque repetido en ${size} → se mantiene 1 sola solicitud de conteo.`;
      if (a.kind === 'confirm_zero') return `Conteo físico confirmado en 0 para gaveta ${size}.`;
      if (a.kind === 'restock') return `Gaveta ${size} repuesta y devuelta al cálculo.`;
      if (a.kind === 'replay') return `Asociado #${a.associate} retomó consulta (${I18N.es.openShort(a.openCount)}; excluidas: ${a.excluded.length ? a.excluded.map(I18N.es.size).join(', ') : 'ninguna'}).`;
      return '';
    },
    mathFmt: (b) => {
      const nip = b.total - b.joints * COUPLING16;
      const parts = b.pieces.map((p) => (p.close ? fmt16(p.n16) : p.label)).join(' + ');
      if (!b.joints) return `${parts}" · 1 pieza, sin cople.`;
      return `${parts} = ${fmt16(nip)}", más ${b.joints} × 1/2" = ${fmt16(b.total)}"`;
    },
    svgTotal: (s) => `TOTAL: ${s}"`,
    svgNoFit: (s) => `SIN AJUSTE EXACTO PARA ${s}"`,
    svgJoint: '+1/2"',
    svgEmptyTag: 'VACÍA',
    svgUnitWord: 'pulgadas',
    svgSelectHint: 'Seleccionar tarjeta de gaveta',
    statusOpen: 'Abierta',
    statusResolved: 'Resuelta',
    statusUncertain: 'Sincronización incierta',
    statusFailed: 'Error de sincronización',
    statusPendingSync: 'Pendiente en Jira',
    statusResolving: 'Bloqueo activo / guardando…',
    statusIndeterminate: 'Estado indeterminado',
    statusHidden: 'No visible en Jira',
    statusMismatch: 'Aviso de propiedad Jira',
    pendingCommentDoneNote: 'El comentario ya se publicó en Jira; al reintentar no se duplicará.',
    pendingSyncTag: 'Resolución pendiente',
    svgPipeSpec: 'Tubería 1/2" · +1/2" por cople',
  },
  en: {
    eyebrowJira: 'Empty Shelf',
    eyebrowOffline: 'Empty Shelf',
    closeWord: 'close',
    size: (l) => (isItemName(l) ? l : l === 'close' ? 'close' : `${l}"`),
    topLineJira: '1/2" pipe. An empty bin becomes a Jira count request.',
    topLineOffline: '1/2" pipe. Empty bin → Jira count request. Nothing sent here.',
    tapHint: 'Take the yellow ones. Bin empty? Tap it.',
    tapHintNone: 'Bin empty? Tap it.',
    itsEmpty: 'It’s empty',
    takeN: (n) => `Take ${n}`,
    inStock: (n) => `${n} here`,
    emptyTag: 'Empty',
    systemSays: (n) => `System says ${n}`,
    toCount: 'Count',
    countedTag: 'Counted: 0',
    notSentTag: 'Not sent',
    unknownTag: 'Not checked',
    alsoCouplings: (n) => (n === 1 ? '+ 1 coupling' : `+ ${n} couplings`),
    emptyLine: (size) => `${size} bin is empty.`,
    openLine: (ref) => `${ref} asks for a count.`,
    noFitSay: (size) => `Can’t make ${size} exactly. Pick the closest:`,
    shorter: '1 inch shorter',
    longer: '1 inch longer',
    bayLabel: 'BAY B-14',
    stockShort: 'Sys:',
    replayShort: (n, list) =>
      `Now: Associate #${n}. ${list ? `Still skipping ${list}.` : 'All bins available.'}`,
    headlineNoBins: ['This shelf', 'has no bins.'],
    headlineNoStock: ['Nothing left', 'on this shelf.'],
    noBinsMsg: 'You removed every bin.',
    noStockMsg: 'No bin has any stock. Raise a quantity or reset the shelf.',
    btnResetShelf: 'Reset demo shelf',
    btnShowBins: 'Show bins',
    obsNoStock: 'No stock',
    obsEmptyHere: 'Empty · this screen only',
    fitNeedLength: 'Need a length',
    headline: (n) => [`The system says ${n}.`, 'The shelf says 0.'],
    pageSubJira:
      'Bin empty while stock shows 1? Reroute to the next exact fit and sync one Jira count request without auto writing off inventory.',
    pageSubOffline:
      'Bin empty while stock shows 1? Reroute to the next exact fit and log one local count request without auto writing off inventory (offline simulation, not connected to Jira).',
    refresh: 'Refresh',
    nextAssoc: 'Next Associate',
    reset: 'Reset View',
    opsHeading: 'Demo shelf',
    reqLabel: 'How long?',
    pipeKind: '1/2" black pipe',
    binsTitle: 'Bins and stock',
    aboutTitle: 'Details and log',
    demoNote:
      'Demo shelf. Your edits last on this screen only: not saved, not sent to Jira. Count requests use the six fixed bins.',
    addLabel: 'Add a nipple length',
    addBtn: 'Add',
    addError: {
      unreadable: 'Type a length, like 7-1/2.',
      sixteenth: 'Use steps of 1/16".',
      range: 'Between 1-1/2" and 48".',
      duplicate: 'That length is already on the shelf.',
      full: 'The shelf holds 12 lengths.',
      stock: 'Quantity goes from 0 to 20.',
    },
    removeBtn: 'Remove',
    demoSize: 'Demo length',
    primaryEmpty: (bin) => (bin.close ? 'Close-nipple bin is empty' : `${bin.label}-inch bin is empty`),
    was: 'Was',
    stillSays: (bin) => `Recorded stock still says ${bin.recordedStock} until someone counts it.`,
    countedZero: 'Counted: recorded stock is now 0.',
    reqLine: (ref) => `Count request ${ref} is open.`,
    localOnlyLine: 'Demo length: empty on this screen only, no count request.',
    notSentLine: 'Jira does not have the count request yet.',
    approxNote: (v) => `"About ${v}": built for exactly ${v}".`,
    pipeNote: '1/2" pipe.',
    chooseMsg: 'Two lengths. Which one?',
    otherPipeMsg: (size) =>
      `This shelf only holds 1/2" pipe. No build for ${size}". Meant the length? Type "${size} inches long".`,
    equivPrefix: 'Spanish equivalent: ',
    parserNote:
      'Reads one length from an English or Spanish sentence (number words, fractions, feet and inches). Deterministic code, no AI model.',
    breakdownSummary: 'Price and math',
    queueTitle: 'Count requests',
    closingSub:
      'Empty Shelf uses a fictional aisle and synthetic prices for demonstration. Assumed 1/2" nominal pipe values (+1/2" per coupling, 1-1/8" close nipple). No live inventory writes, personal contact data, or employer branding.',
    assocLabel: (n) => `Associate #${n}`,
    syncJiraOk: (pk) => `Saved in ${pk}`,
    syncJiraWarn: (pk) => `Check ${pk}`,
    syncOffline: 'Offline local only',
    syncLoading: 'Syncing with Jira…',
    offlineBanner:
      'Offline local mode: not connected to Jira. Synthetic stock.',
    openReqs: (n) => (n === 1 ? '1 open count request' : `${n} open count requests`),
    openShort: (n) => `${n} open`,
    shelfAvail: (a, t) => `${a}/${t} bins available`,
    shelfLoading: 'Loading Jira state…',
    shelfUnverified: 'Unverified in Jira',
    sessionInitJira: (pk) =>
      `Synthetic Aisle B-14 · 1/2" pipe · Shared Forge + Jira state (${pk}).`,
    sessionInitJiraLocalOnly: (pk, localList) =>
      `Synthetic Aisle B-14 (${pk}) · Local-only exclusion not shared in Jira yet (${localList.map(I18N.en.size).join(', ')}).`,
    sessionUnverifiedJira:
      'Synthetic Aisle B-14 · Jira shelf state not loaded yet; default recommendations suppressed until verified.',
    sessionInitOffline: 'Synthetic Aisle B-14 · 1/2" pipe · Offline local simulation.',
    sessionReplayedOffline: (n, ex) =>
      ex.length
        ? `Associate #${n} resumed this local session — empty bin${ex.length > 1 ? 's' : ''} (${ex.map(I18N.en.size).join(', ')}) skipped.`
        : `Associate #${n} resumed this local session — all bins currently available.`,
    sessionReplayedJira: (n, sharedEx, localEx) => {
      const fmt = (list) => list.map(I18N.en.size).join(', ');
      if (localEx.length && sharedEx.length) {
        return `Associate #${n} refreshed Jira state — shared empty (${fmt(sharedEx)}); local-only not shared yet (${fmt(localEx)}).`;
      }
      if (localEx.length) {
        return `Associate #${n} refreshed Jira state — ${fmt(localEx)} kept excluded locally only (not shared in Jira yet).`;
      }
      return sharedEx.length
        ? `Associate #${n} resumed shared shelf state — empty bin${sharedEx.length > 1 ? 's' : ''} (${fmt(sharedEx)}) skipped automatically.`
        : `Associate #${n} resumed shared shelf state — all bins currently available.`;
    },
    fitExact: 'Exact fit',
    fitNone: 'No exact fit',
    fitInvalid: 'Unrecognized input',
    fitAmbiguous: 'Clarify dimensions',
    fitLoading: 'Loading Jira…',
    fitUnverified: 'Shelf unverified',
    initialLoadPending:
      'Loading shared shelf state from Jira… Recommendations appear once Jira state is verified.',
    initialLoadFailedBox:
      'Could not load initial Jira shelf state. Default-stock recommendations are suppressed until Jira state is verified — tap Refresh or retry below.',
    btnRetryInitialLoad: 'Retry Jira load',
    btnVerifyLoadFirst: 'Verify Jira first',
    obsUnverified: 'Unverified',
    queueUnverified:
      'Shared Jira shelf state has not loaded yet. Retry load to view or create count requests.',
    synthPrice: 'synthetic price',
    nipplesCount: (n) => (n === 1 ? '1 nipple' : `${n} nipples`),
    couplingsCount: (n) => (n === 1 ? '1 coupling (+1/2")' : `${n} couplings (+1/2" ea)`),
    noCoupling: 'no coupling',
    deltaLine: (exList, d) => {
      const bins = exList.map(I18N.en.size).join(', ');
      const np = `${d.nippleDiff >= 0 ? '+' : ''}${d.nippleDiff}${Math.abs(d.nippleDiff) === 1 ? ' nipple' : ' nipples'}`;
      const cp = `${d.couplingDiff >= 0 ? '+' : ''}${d.couplingDiff}${Math.abs(d.couplingDiff) === 1 ? ' coupling' : ' couplings'}`;
      return `Rerouted (${bins} bin empty): ${d.currentBuild} · ${np}, ${cp} · ${fmtSignedUsd(d.priceDiffCents)} (${fmtUsd(d.baselinePriceCents)} → ${fmtUsd(d.currentPriceCents)})`;
    },
    noExactBanner: (targetStr) =>
      `No exact fit for ${targetStr}" using available bins (6-piece limit). Shelf fit is never silently rounded.`,
    shortBy: (diffStr) => `${diffStr}" short`,
    overBy: (diffStr) => `${diffStr}" over`,
    verifyPrompt:
      'Verify the physical measurement and assembled thread engagement with the customer before cutting or substituting.',
    invalidMsg: 'I cannot read that measurement for sure. Type one length, like 31 inches.',
    needLengthMsg: 'What length? For example, 31 inches.',
    rangeMsg: 'The length has to be more than 0 and at most 600".',
    metricMsg: 'This shelf works in inches and feet.',
    roundedNote: (v) =>
      `Input rounded to nearest 1/16": ${v}" (solver uses exact 1/16" steps; shelf fit is never rounded).`,
    allEmptyMsg: 'Every bin is marked unavailable. Restock a bin to resume.',
    assumptionsHtml: [
      'Visible assumptions: ',
      '1/2" nominal pipe · assumed +1/2" per coupling · assumed close nipple = 1-1/8" · 6-piece search limit & per-bin recorded stock cap. Always verify one physically assembled joint before trusting final length. No live stock writes.',
    ],
    tablePart: 'Part (synthetic catalog)',
    tableQty: 'Qty',
    tableUnit: 'Unit',
    tableSub: 'Subtotal',
    tableTotal: 'Synthetic total',
    couplingRow: '1/2" coupling (+1/2" ea)',
    nippleRow: (l, n16, close) => (close ? `Close nipple (${fmt16(n16)}")` : `${l}" nipple`),
    recordedLbl: 'Recorded stock',
    observedLbl: 'Observed shelf',
    obsStocked: 'Available',
    obsEmptyUnv: 'Empty · unverified',
    obsVerOut: 'Verified out',
    lastUnitTag: 'last on file',
    inBuildTag: (n) => (n > 1 ? `In build ×${n}` : 'In build'),
    unsyncedTag: 'Local only · not synced',
    notSharedYetTag: 'Local only · not shared yet',
    uncertainTag: 'Jira uncertain',
    quickEmptyLabel: 'Shelf shortcut',
    quickBinEmptyBtn: (bin) =>
      `${bin.close ? 'close' : `${bin.label}"`} (${bin.binId}) · Bin empty`,
    btnBinEmpty: 'Bin empty',
    btnFlaggedAgain: 'Flagged (1 req)',
    btnRetrySync: 'Retry Jira sync',
    btnSyncing: 'Syncing…',
    btnRestock: (n) => `Restock to ${n}`,
    btnConfirmZero: 'Counted: 0',
    btnConfirmRetry: 'Confirm & Retry in Jira',
    btnCheckJira: 'Check Jira',
    btnCheckAndResume: 'Check Jira & Resume',
    checkJiraRetryLabel: (attempt, cycle) =>
      `I checked Jira (cycle ${cycle + 1}, attempt #${attempt + 1}) and confirmed no count request exists for this bin.`,
    retryDuplicateWarning:
      'Warning: A hidden issue or a delay in Jira search can make a manual retry create a duplicate. No automatic retry will run; if unsure, wait.',
    checkJiraCommentRetryLabel:
      'I checked Jira comments and confirm reposting the verification comment if it is still absent.',
    uncertainResolveBlockedNote:
      'Cannot resolve without a verified Jira count request. Wait for settling, check Jira, and recover or retry creating the ticket first.',
    settlingWaitNote: (iso) =>
      `Server-side settling window active until ${iso}. No auto-retry was sent; refresh or check Jira manually.`,
    pinnedOutcomeNote: (outcome) =>
      `Pending resolution is pinned to "${outcome === 'confirmed_zero' ? 'Counted: 0' : 'Restock'}". Finish syncing it before switching outcomes.`,
    queueEmptyJira:
      'Nothing to count. Tap an empty bin, then "It’s empty". That opens one count request in Jira.',
    queueEmptyOffline:
      'Nothing to count. Tap an empty bin, then "It’s empty". That logs one local count request here.',
    openInJira: (key) => `Open ${key} in Jira`,
    hiddenIssueText: 'Open count request in Jira (not visible to your account)',
    jiraClosedExternally: 'Closed in Jira — confirm physical count (0) or restock this bin here.',
    reqOpenMeta: (r) =>
      `Bin ${r.binId} (${I18N.en.size(r.label)}). The system still says ${r.recordedStock}.`,
    reqResolvedZero: (r) =>
      `Bin ${r.binId} counted: 0. The system now says 0.`,
    reqResolvedRestock: (r) => `Bin ${r.binId} is restocked and back in use.`,
    legendActive: 'Active in build',
    legendStocked: 'Available',
    legendEmpty: 'Empty (discrepancy)',
    legendOut: 'Verified 0',
    auditTitleJira: 'Shared State Event Log',
    auditTitleOffline: 'Local Session Event Log',
    auditLine: (a, isOffline = false) => {
      if (a.kind === 'init') return `Started inquiry (${a.detail || '20"'}) with 6 bins stocked.`;
      const size = I18N.en.size(a.label);
      if (a.kind === 'flag_empty') return `Flagged ${size}${a.binId ? ` (${a.binId})` : ''} empty → count request active (recorded stock untouched).`;
      if (a.kind === 'flag_failed') return `Flagged ${size} empty locally; Jira count request still needs sync retry.`;
      if (a.kind === 'flag_uncertain') return `Flagged ${size} empty, but Jira create response was uncertain (verify Jira before retrying).`;
      if (a.kind === 'duplicate_tap') return `Repeated tap on ${size} → idempotent, kept single count request.`;
      if (a.kind === 'confirm_zero') return `Confirmed physical count = 0 on ${size} bin.`;
      if (a.kind === 'restock') return `Restocked ${size} bin and returned it to solver.`;
      if (a.kind === 'replay') return `Associate #${a.associate} resumed ${isOffline ? 'local session' : 'shared'} state (${a.openCount} open; excluded: ${a.excluded.length ? a.excluded.map(I18N.en.size).join(', ') : 'none'}).`;
      return '';
    },
    mathFmt: (b) => mathText(b, COUPLING16),
    svgTotal: (s) => `TOTAL: ${s}"`,
    svgNoFit: (s) => `NO EXACT FIT FOR ${s}"`,
    svgJoint: '+1/2"',
    svgEmptyTag: 'EMPTY',
    svgUnitWord: 'inch',
    svgSelectHint: 'Select bin card',
    statusOpen: 'Open',
    statusResolved: 'Resolved',
    statusUncertain: 'Sync uncertain',
    statusFailed: 'Sync failed',
    statusPendingSync: 'Pending Jira sync',
    statusResolving: 'Lock active / saving…',
    statusIndeterminate: 'Indeterminate sync',
    statusHidden: 'Hidden in Jira',
    statusMismatch: 'Jira ownership warning',
    pendingCommentDoneNote: 'Verification comment already posted to Jira; retrying will not duplicate it.',
    pendingSyncTag: 'Pending Jira sync',
    svgPipeSpec: '1/2" pipe · +1/2"/coupling',
  },
};

// The load box, and the words that change once the shelf is the store's own.
const SHELF_UI = {
  en: {
    label: 'Load your own bins',
    help: 'One bin per line: length, stock, price, bin name (optional). 2 to 12 bins, half inch pipe.',
    save: 'Save',
    reset: 'Back to the demo shelf',
    adminOnly: 'Saved for everyone on this project. Project admins only.',
    sessionOnly: 'Kept on this screen only.',
    saving: 'Saving…',
    saved: (n) => `Saved. The shelf now has your ${n} bins.`,
    restored: 'The demo shelf is back.',
    nothing: 'Nothing was saved.',
    line: (n) => `Line ${n}: `,
    held: (list) =>
      `Nothing was saved. Bin ${list} has an open or unfinished count request. Finish its count first, or keep its line as it is.`,
    moved: 'The shelf changed since this screen loaded it. Nothing was saved. Try again.',
    unreachable: 'Could not reach Jira. Refresh to see which shelf is saved.',
    errors: {
      fields: () => 'write length, stock, price and an optional bin name',
      length: () => 'the length could not be read',
      sixteenth: () => 'use steps of 1/16"',
      stock: () => 'stock is a whole number from 0 to 20',
      price: () => 'price is from 0 to 999.99',
      name: () => 'a bin name is up to 12 letters, numbers or hyphens',
      dupLength: (e) => `same length as line ${e.other}`,
      dupName: (e) => `same bin name as line ${e.other}`,
      nameIsLength: (e) => `that bin name is the length on line ${e.other}`,
      count: () => 'a shelf holds 2 to 12 bins',
      tooLong: () => 'the text is too long',
    },
  },
  es: {
    label: 'Carga tus gavetas',
    help: 'Una gaveta por línea: largo, existencia, precio, nombre (opcional). De 2 a 12 gavetas, tubo de 1/2".',
    save: 'Guardar',
    reset: 'Volver al anaquel de demostración',
    adminOnly: 'Se guarda para todo el proyecto. Solo administradores del proyecto.',
    sessionOnly: 'Dura solo en esta pantalla.',
    saving: 'Guardando…',
    saved: (n) => `Guardado. El anaquel ahora tiene tus ${n} gavetas.`,
    restored: 'Volvió el anaquel de demostración.',
    nothing: 'No se guardó nada.',
    line: (n) => `Línea ${n}: `,
    held: (list) =>
      `No se guardó nada. La gaveta ${list} tiene una solicitud de conteo abierta o sin terminar. Termina su conteo o deja su línea igual.`,
    moved: 'El anaquel cambió desde que se cargó esta pantalla. No se guardó nada. Intenta de nuevo.',
    unreachable: 'No se pudo conectar con Jira. Actualiza para ver qué anaquel está guardado.',
    errors: {
      fields: () => 'escribe largo, existencia, precio y nombre opcional',
      length: () => 'no se pudo leer el largo',
      sixteenth: () => 'usa pasos de 1/16"',
      stock: () => 'la existencia es un entero de 0 a 20',
      price: () => 'el precio va de 0 a 999.99',
      name: () => 'el nombre admite hasta 12 letras, números o guiones',
      dupLength: (e) => `mismo largo que la línea ${e.other}`,
      dupName: (e) => `mismo nombre que la línea ${e.other}`,
      nameIsLength: (e) => `ese nombre es el largo de la línea ${e.other}`,
      count: () => 'un anaquel lleva de 2 a 12 gavetas',
      tooLong: () => 'el texto es demasiado largo',
    },
  },
};

const OWN = {
  en: {
    opsHeading: 'Your shelf',
    bayLabel: 'YOUR BINS',
    demoNote: 'Your saved shelf. To change a length, stock or price, edit the lines below and save.',
    closingSub:
      'Lengths, stock and prices are the ones saved for this shelf. Assumed 1/2" nominal pipe values (+1/2" per coupling, 1-1/8" close nipple). No inventory system writes, personal contact data, or employer branding.',
    offlineBanner: 'Offline local mode: not connected to Jira. Your bins last on this screen only.',
    sessionInitJira: (pk) => `Your shelf · 1/2" pipe · Shared Forge + Jira state (${pk}).`,
    sessionInitJiraLocalOnly: (pk, localList) =>
      `Your shelf (${pk}) · Local-only exclusion not shared in Jira yet (${localList.map(I18N.en.size).join(', ')}).`,
    sessionUnverifiedJira: 'Jira shelf state not loaded yet; recommendations suppressed until verified.',
    sessionInitOffline: 'Your shelf · 1/2" pipe · Offline local simulation.',
    assumptionsHtml: [
      'Visible assumptions: ',
      '1/2" nominal pipe · assumed +1/2" per coupling · assumed close nipple = 1-1/8" · 6-piece search limit & per-bin recorded stock cap. Always verify one physically assembled joint before trusting final length. No live stock writes.',
    ],
    tablePart: 'Part',
    tableTotal: 'Total',
    reqResolvedZero: (r) => `Bin ${r.binId} counted: 0. The system now says 0.`,
  },
  es: {
    opsHeading: 'Tu anaquel',
    bayLabel: 'TUS GAVETAS',
    demoNote: 'Tu anaquel guardado. Para cambiar un largo, existencia o precio, edita las líneas de abajo y guarda.',
    closingSub:
      'Largos, existencias y precios son los guardados para este anaquel. Valores supuestos para tubería nominal 1/2" (+1/2" por cople, niple cerrado de 1-1/8"). Sin escrituras en sistemas de inventario, sin datos personales ni marca de empleador.',
    offlineBanner: 'Tus gavetas duran solo en esta pantalla. Nada va a Jira.',
    sessionInitJira: (pk) => `Tu anaquel · Tubo de 1/2" · Compartido en Jira (${pk}).`,
    sessionInitJiraLocalOnly: (pk, localList) =>
      `Tu anaquel (${pk}) · Solo en esta pantalla, aún no está en Jira: ${localList.map(I18N.es.size).join(', ')}.`,
    sessionUnverifiedJira: 'Jira aún no carga el anaquel. No hay sugerencias hasta que cargue.',
    sessionInitOffline: 'Tu anaquel · Tubo de 1/2" · Solo en esta pantalla.',
    assumptionsHtml: [
      'Supuestos visibles: ',
      'Tubería nominal 1/2" · cada cople suma +1/2" al tramo (supuesto) · niple cerrado = 1-1/8" (valor supuesto) · máximo 6 piezas y tope por existencia registrada. Verifica siempre un acople armado físicamente antes de confiar en la longitud final. Sin escrituras reales de inventario.',
    ],
    tablePart: 'Pieza',
    tableTotal: 'Total',
    reqResolvedZero: (r) =>
      `Gaveta ${r.binId} contada: 0. El sistema ahora dice 0.`,
  },
};

// The words that change when the bins hold things instead of pipe.
const CLOSET = {
  en: {
    opsHeading: 'IT closet demo',
    reqLabel: 'IT closet',
    demoNote: 'A demo closet. The stock is made up.',
    show: 'Show the IT closet demo',
    peek: 'See an IT closet',
    back: 'Back to the pipe shelf',
    saved: 'The IT closet is on for this project.',
    line: (name, stock) => `${name}. The system says ${stock}. The shelf says 0.`,
    zeroLine: (name) => `${name}. Counted: 0. The system now says 0.`,
    offlineBanner: 'Offline local mode: not connected to Jira.',
    queueEmptyJira: 'Nothing to count. Tap a bin that is really empty.',
    queueEmptyOffline: 'Nothing to count. Tap a bin that is really empty.',
    sessionInitJira: (pk) => `IT closet demo · shared in ${pk}.`,
    sessionInitJiraLocalOnly: (pk, list) =>
      `IT closet demo (${pk}) · Not shared in Jira yet: ${list.map(I18N.en.size).join(', ')}.`,
    sessionInitOffline: 'IT closet demo · offline.',
    restocked: (name) => `Restocked ${name}.`,
  },
  es: {
    opsHeading: 'Demo de cuarto de TI',
    reqLabel: 'Cuarto de TI',
    demoNote: 'Un cuarto de demostración. La existencia es inventada.',
    show: 'Ver el cuarto de TI',
    peek: 'Ver un cuarto de TI',
    back: 'Volver al anaquel de tubo',
    saved: 'El cuarto de TI está activo en este proyecto.',
    line: (name, stock) => `${name}. El sistema dice ${stock}. El anaquel dice 0.`,
    zeroLine: (name) => `${name}. Contado: 0. El sistema ahora dice 0.`,
    offlineBanner: 'Anaquel de prueba. Nada va a Jira.',
    queueEmptyJira: 'Nada que contar. Toca una gaveta que esté vacía de verdad.',
    queueEmptyOffline: 'Nada que contar. Toca una gaveta que esté vacía de verdad.',
    sessionInitJira: (pk) => `Demo de cuarto de TI · compartido en ${pk}.`,
    sessionInitJiraLocalOnly: (pk, list) =>
      `Demo de cuarto de TI (${pk}) · Aún sin compartir en Jira: ${list.map(I18N.es.size).join(', ')}.`,
    sessionInitOffline: 'Demo de cuarto de TI · sin Jira.',
    restocked: (name) => `${name}: gaveta repuesta.`,
  },
};
// Pipe-only parts of the page, hidden while the closet is on.
const PIPE_ONLY = ['dial', 'shelfLabel', 'shelfHelp', 'shelfInput', 'shelfSave', 'isoLegend',
  'topLine', 'pageSub', 'equivLine', 'exampleChips', 'parserNote', 'assumptionsBox', 'closingSub'];
const NO_PIPE = {
  request: { status: 'closet', options: [] }, parsed: null, current: null, availableSizes: [], excludedLabels: [],
};

const INVENTORY = {
  en: {
    locale: 'en-US',
    tabShelf: 'Shelf',
    tabInventory: 'Inventory',
    loading: 'Reading Jira…',
    failed: 'This list could not be read.',
    stale: 'Showing the last list.',
    retry: 'Try again',
    nothing: 'Nothing to count.',
    need: (n) => (n === 1 ? '1 bin needs a count.' : `${n} bins need a count.`),
    itWaited: (age) => `It has waited ${age}.`,
    oldestWaited: (age) => `The oldest has waited ${age}.`,
    days: (n) => (n === 1 ? '1 day' : `${n} days`),
    hours: (n) => (n === 1 ? '1 hour' : `${n} hours`),
    underHour: 'less than an hour',
    queueTitle: 'Count these first',
    queueNone: 'When somebody marks a bin empty on the Shelf tab, it waits here.',
    bin: (id, size) => `Bin ${id}, ${size}`,
    binOnly: (id) => `Bin ${id}`,
    says: (n) => `The system says ${n}.`,
    flaggedBy: (name, age) => `${name} flagged it. Waiting ${age}.`,
    flagged: (age) => `Waiting ${age}.`,
    closed: 'Closed in Jira, but nobody entered a count.',
    unfinished: 'A count was started but did not finish.',
    noTicket: 'No Jira ticket was made for it yet.',
    hidden: 'Its Jira ticket was deleted or you cannot see it.',
    unread: 'Jira did not show its ticket just now.',
    count: 'Count this bin',
    countAria: (id) => `Count bin ${id} on the Shelf tab`,
    ticket: (key) => `Open ${key}`,
    localTicket: (key) => `Request ${key}, not sent to Jira`,
    ticketsMissing: 'Jira did not answer for every ticket, so some details are missing.',
    wrongTitle: 'Bins that keep coming up empty',
    wrongHelp: 'Marked empty twice or more in the last 90 days while the system showed stock.',
    wrongNone: 'No bin has come up empty twice.',
    historyMissing: 'Jira did not give the whole history, so some of it is missing.',
    capped: 'Only the newest 300 count tickets are included.',
    wrong: (n, since, last) => `Reported empty ${n} times since ${since}. Last time ${last}.`,
    today: 'today',
    yesterday: 'yesterday',
    weekday: (day) => day,
    date: (day) => day,
    wasZero: 'Last count: none there.',
    wasStocked: 'Last count: restocked.',
    offShelf: 'Not on this shelf now.',
    pretend: 'Pretend shelf. The older history is invented. What you mark empty on the Shelf tab shows here.',
    ownOffline: 'Not connected to Jira. This shows only what you mark empty on this screen.',
    exampleOn: 'Show a pretend example',
    exampleOff: 'Back to this project',
    exampleNote: 'This is a pretend example. None of it is in Jira.',
  },
  es: {
    locale: 'es-US',
    tabShelf: 'Anaquel',
    tabInventory: 'Inventario',
    loading: 'Leyendo Jira…',
    failed: 'No se pudo leer esta lista.',
    stale: 'Se muestra la última lista.',
    retry: 'Reintentar',
    nothing: 'No hay nada que contar.',
    need: (n) => (n === 1 ? 'Falta contar 1 gaveta.' : `Faltan contar ${n} gavetas.`),
    itWaited: (age) => `Lleva ${age} esperando.`,
    oldestWaited: (age) => `La más antigua lleva ${age} esperando.`,
    days: (n) => (n === 1 ? '1 día' : `${n} días`),
    hours: (n) => (n === 1 ? '1 hora' : `${n} horas`),
    underHour: 'menos de una hora',
    queueTitle: 'Cuenta estas primero',
    queueNone: 'Cuando alguien marca una gaveta vacía en la pestaña Anaquel, espera aquí.',
    bin: (id, size) => `Gaveta ${id}, ${size}`,
    binOnly: (id) => `Gaveta ${id}`,
    says: (n) => `El sistema dice ${n}.`,
    flaggedBy: (name, age) => `La marcó ${name}. Espera desde hace ${age}.`,
    flagged: (age) => `Espera desde hace ${age}.`,
    closed: 'Cerrada en Jira, pero nadie anotó un conteo.',
    unfinished: 'Se empezó un conteo pero no terminó.',
    noTicket: 'Todavía no tiene solicitud en Jira.',
    hidden: 'Su solicitud en Jira se borró o no puedes verla.',
    unread: 'Jira no mostró su solicitud en este momento.',
    count: 'Contar esta gaveta',
    countAria: (id) => `Contar la gaveta ${id} en la pestaña Anaquel`,
    ticket: (key) => `Abrir ${key}`,
    localTicket: (key) => `Solicitud ${key}, no enviada a Jira`,
    ticketsMissing: 'Jira no respondió por todas las solicitudes, así que faltan algunos datos.',
    wrongTitle: 'Gavetas que siguen apareciendo vacías',
    wrongHelp: 'Marcadas vacías dos veces o más en los últimos 90 días cuando el sistema mostraba existencias.',
    wrongNone: 'Ninguna gaveta ha aparecido vacía dos veces.',
    historyMissing: 'Jira no entregó todo el historial, así que falta una parte.',
    capped: 'Solo se incluyen las 300 solicitudes de conteo más nuevas.',
    wrong: (n, since, last) => `Reportada vacía ${n} veces desde ${since}. La última fue ${last}.`,
    today: 'hoy',
    yesterday: 'ayer',
    weekday: (day) => `el ${day}`,
    date: (day) => `el ${day}`,
    wasZero: 'Último conteo: no había.',
    wasStocked: 'Último conteo: repuesta.',
    offShelf: 'Ya no está en este anaquel.',
    pretend: 'Anaquel de ejemplo. El historial anterior es inventado. Lo que marques vacío en Anaquel aparece aquí.',
    ownOffline: 'Sin conexión a Jira. Solo muestra lo que marques vacío en esta pantalla.',
    exampleOn: 'Ver un ejemplo',
    exampleOff: 'Volver a este proyecto',
    exampleNote: 'Esto es un ejemplo. Nada de esto está en Jira.',
  },
};

const START = '20"';
// "It's empty" lands under the finger that tapped the bin, so a double tap must not press it.
const ASK_MS = 450;

function mountApp(doc = globalThis.document) {
  const $ = (id) => doc.getElementById(id);

  function el(tag, cls, text) {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  const AUTHORITATIVE_SYNC_STATES = new Set([
    'filed',
    'filed_hidden',
    'resolved',
    'failed',
    'pending_sync',
    'uncertain',
    'resolving',
    'indeterminate',
    'ownership_mismatch',
    'lookup_failed',
  ]);

  const forgeMode = hasForgeHost();
  const state = createInitialState();
  state.requestText = START;
  const ui = {
    mode: forgeMode ? 'jira' : 'offline',
    projectKey: null,
    hasLoadedServerState: !forgeMode,
    syncOk: !forgeMode,
    loading: forgeMode,
    activeRefreshes: 0,
    refreshSeq: 0,
    lastAppliedRefreshSeq: 0,
    mutationSeq: 0,
    opSeq: 0,
    busyBins: new Set(),
    pendingEmptyByBin: new Map(), // binId -> { cycle, projectKey, seq }
    banner: forgeMode ? null : { tone: 'info', text: null },
    syncErrorsByBin: new Map(), // binId -> { error, outcome, notSharedYet?, cycle?, projectKey? }
    confirmedRetryBins: new Set(),
    confirmedResolveBins: new Set(),
    selectedBinLabel: null,
    lastRunSig: '',
    run: null, // the drawing on screen
    askedAt: 0,
    runCause: null, // what changed it: 'length' or 'empty'
    edits: createEdits(),
    lastEmptiedBinId: null,
    addErrorCode: null,
    stockErrorBin: null,
    loaded: false, // the shelf on screen is the store's own, not the demo
    shelfVersion: 0,
    shelfBusy: false,
    shelfResult: null, // the last save or reset answer, worded at render time
    tab: 'shelf',
    inventory: { data: null, loading: false, error: null, seq: 0, example: false },
  };

  // The bins on screen: authoritative bins plus this session's demo edits.
  const bins = () => shelfBins(state.bins, ui.edits);
  const inCloset = () => isCloset(state.bins);
  const evaluateShelf = () =>
    inCloset()
      ? { ...NO_PIPE, excludedLabels: bins().filter((b) => b.observedStatus !== 'stocked').map((b) => b.label) }
      : evaluateState({ requestText: state.requestText, bins: bins() });

  // Demo lengths exist only on this screen, so a tap never reaches Jira or the count queue.
  function setDemoStatus(binId, observedStatus) {
    const demo = ui.edits.added.find((b) => b.binId === binId);
    if (demo) demo.observedStatus = observedStatus;
    return Boolean(demo);
  }

  function getLocalUnsharedBinIds() {
    const ids = [];
    for (const [binId, entry] of ui.syncErrorsByBin.entries()) {
      if (entry?.notSharedYet) ids.push(binId);
    }
    return ids;
  }

  function formatLocalUnsharedReminder(lang = state.lang) {
    const ids = getLocalUnsharedBinIds();
    if (!ids.length) return '';
    return lang === 'es'
      ? `Jira aún no sabe que ${ids.join(', ')} está vacía. Aquí sigue apartada. Reintenta cuando Jira responda.`
      : `Local-only exclusion still NOT synced or shared in Jira (${ids.join(', ')}). Kept excluded on this screen — retry Jira sync when ready.`;
  }

  function setBanner(tone, text, { includeLocalReminder = true } = {}) {
    const reminder = includeLocalReminder ? formatLocalUnsharedReminder() : '';
    if (reminder) {
      const alreadyMentions = /not synced or shared|sin sincronizar ni compartir/i.test(text || '');
      const combined = alreadyMentions ? text : text ? `${text} ${reminder}` : reminder;
      ui.banner = { tone: tone === 'info' ? 'bad' : tone, text: combined };
    } else {
      ui.banner = text ? { tone, text } : null;
    }
  }

  function clearPendingEmpty(binId, seq) {
    const entry = ui.pendingEmptyByBin.get(binId);
    if (entry && entry.seq === seq) {
      ui.pendingEmptyByBin.delete(binId);
    }
  }

  function recordLocalUnsharedEmptyFailure({
    binId,
    observedCycle,
    observedProjectKey,
    errorText,
    bannerText,
  }) {
    // Always re-find the CURRENT bin object in state.bins (never mutate a detached pre-snapshot bin).
    const sameProject = Boolean(observedProjectKey) && ui.projectKey === observedProjectKey;
    if (!sameProject) return;

    const currentBin = state.bins.find((b) => b.binId === binId);
    if (!currentBin) return;

    const currentCycle = Number.isInteger(currentBin.cycle) ? currentBin.cycle : 0;
    const hasAuthoritativeServer =
      currentBin.observedStatus === 'verified_out' ||
      AUTHORITATIVE_SYNC_STATES.has(currentBin.jira?.syncState);

    if (currentCycle !== observedCycle || hasAuthoritativeServer) {
      // Newer server snapshot already advanced the cycle or established an authoritative observation.
      ui.syncErrorsByBin.delete(binId);
      setBanner(
        'warn',
        `Earlier unsynced empty request for ${binId} failed, but newer server state is already active.`,
      );
      return;
    }

    currentBin.observedStatus = 'empty_unverified';
    ui.syncOk = false;
    ui.syncErrorsByBin.set(binId, {
      outcome: 'failed',
      notSharedYet: true,
      error: errorText,
      cycle: observedCycle,
      projectKey: observedProjectKey,
    });
    setBanner('bad', bannerText, { includeLocalReminder: false });
  }

  function applyShelfSnapshot(snapshot, { preserveBanner = false, isMutation = false } = {}) {
    if (!snapshot || !Array.isArray(snapshot.bins)) return;
    const incomingProjectKey =
      typeof snapshot.projectKey === 'string' && snapshot.projectKey ? snapshot.projectKey : null;
    const previousProjectKey = ui.projectKey;

    // Never apply a stale cross-project mutation response onto a newly switched project context.
    if (isMutation && incomingProjectKey && previousProjectKey && incomingProjectKey !== previousProjectKey) {
      return;
    }

    const effectiveProjectKey = incomingProjectKey || previousProjectKey;
    const sameProjectAsCurrent = Boolean(previousProjectKey) && previousProjectKey === effectiveProjectKey;
    const incomingVersion = Number.isInteger(snapshot.shelfVersion) ? snapshot.shelfVersion : 0;
    // A late answer about an older shelf must not bring its bins back.
    if (sameProjectAsCurrent && incomingVersion < ui.shelfVersion) return;
    const shelfSwapped = incomingVersion !== ui.shelfVersion || !sameProjectAsCurrent;
    const prevBinsById = sameProjectAsCurrent
      ? new Map(state.bins.map((b) => [b.binId, b]))
      : new Map();

    if (isMutation) {
      ui.mutationSeq += 1;
    }

    ui.projectKey = effectiveProjectKey;
    ui.hasLoadedServerState = true;
    ui.shelfVersion = incomingVersion;
    ui.loaded = Boolean(snapshot.loaded);
    if (shelfSwapped) {
      // Anything remembered about a bin whose name now means a different bin is dropped.
      const revs = new Map(snapshot.bins.map((b) => [b.binId, b.rev ?? 0]));
      for (const old of state.bins) {
        if (revs.get(old.binId) !== (old.rev ?? 0)) {
          ui.syncErrorsByBin.delete(old.binId);
          ui.pendingEmptyByBin.delete(old.binId);
        }
      }
      if (ui.loaded || previousProjectKey) {
        ui.edits = createEdits();
        ui.lastEmptiedBinId = null;
        ui.selectedBinLabel = null;
        ui.addErrorCode = null;
        ui.stockErrorBin = null;
      }
      fillShelfInput(snapshot.bins);
    }

    // Never leak local unshared/pending observations or confirmation checkboxes across project contexts.
    if (incomingProjectKey && previousProjectKey && incomingProjectKey !== previousProjectKey) {
      ui.syncErrorsByBin.clear();
      ui.pendingEmptyByBin.clear();
      ui.edits = createEdits();
      ui.lastEmptiedBinId = null;
      ui.confirmedRetryBins.clear();
      ui.confirmedResolveBins.clear();
    }

    const incomingBinIds = new Set(snapshot.bins.map((b) => b.binId));
    for (const [binId, entry] of [...ui.syncErrorsByBin.entries()]) {
      if (!incomingBinIds.has(binId)) {
        ui.syncErrorsByBin.delete(binId);
      } else if (
        entry?.notSharedYet &&
        (!entry.projectKey || !effectiveProjectKey || entry.projectKey !== effectiveProjectKey)
      ) {
        ui.syncErrorsByBin.delete(binId);
      }
    }
    for (const [binId, pending] of [...ui.pendingEmptyByBin.entries()]) {
      if (
        !incomingBinIds.has(binId) ||
        !pending?.projectKey ||
        !effectiveProjectKey ||
        pending.projectKey !== effectiveProjectKey
      ) {
        ui.pendingEmptyByBin.delete(binId);
      }
    }

    state.bins = snapshot.bins.map((b) => {
      const incomingCycle = Number.isInteger(b.cycle) ? b.cycle : 0;
      const sameName = prevBinsById.get(b.binId);
      const prevBin = sameName && (sameName.rev ?? 0) === (b.rev ?? 0) ? sameName : undefined;
      const prevCycle = Number.isInteger(prevBin?.cycle) ? prevBin.cycle : 0;

      // Never regress a bin back to an older cycle from an out-of-order stale snapshot.
      const baseBin = prevBin && prevCycle > incomingCycle ? prevBin : b;
      const mapped = {
        ...baseBin,
        initialRecordedStock: baseBin.initialRecordedStock ?? baseBin.recordedStock,
      };
      const serverCycle = Number.isInteger(mapped.cycle) ? mapped.cycle : 0;
      const localErr = ui.syncErrorsByBin.get(mapped.binId);
      const pendingObs = ui.pendingEmptyByBin.get(mapped.binId);
      const hasAuthoritativeServerState =
        mapped.observedStatus !== 'stocked' || AUTHORITATIVE_SYNC_STATES.has(mapped.jira?.syncState);

      if (hasAuthoritativeServerState) {
        // Authoritative server observation or sync state supersedes local-only overlay.
        if (localErr) ui.syncErrorsByBin.delete(mapped.binId);
      } else {
        if (pendingObs) {
          const samePendingProject =
            Boolean(pendingObs.projectKey) &&
            Boolean(effectiveProjectKey) &&
            pendingObs.projectKey === effectiveProjectKey;
          const samePendingCycle =
            Number.isInteger(pendingObs.cycle) && serverCycle === pendingObs.cycle;
          if (samePendingProject && samePendingCycle) {
            // Keep in-flight empty observation excluded while server still reports stocked same cycle.
            mapped.observedStatus = 'empty_unverified';
          } else {
            ui.pendingEmptyByBin.delete(mapped.binId);
          }
        }
        if (localErr?.notSharedYet) {
          const sameProject =
            Boolean(localErr.projectKey) &&
            Boolean(effectiveProjectKey) &&
            localErr.projectKey === effectiveProjectKey;
          const sameCycle = Number.isInteger(localErr.cycle) && serverCycle === localErr.cycle;
          if (sameProject && sameCycle) {
            // Preserve local physical empty observation while server still reports stocked on same project+cycle.
            mapped.observedStatus = 'empty_unverified';
          } else {
            // Verified new cycle or different project context: clear local overlay.
            ui.syncErrorsByBin.delete(mapped.binId);
          }
        }
      }
      return mapped;
    });

    if (Array.isArray(snapshot.audit)) {
      state.audit = snapshot.audit.slice(0, 10);
    }
    const validRetryKeys = new Set();
    const validResolveKeys = new Set();
    for (const b of state.bins) {
      if (b.jira?.syncState === 'uncertain' && b.jira.retryAllowed && Number.isInteger(b.jira.unresolvedAttempt)) {
        validRetryKeys.add(`${b.binId}:${b.cycle}:${b.jira.unresolvedAttempt}`);
      }
      if (
        b.jira?.syncState === 'pending_sync' &&
        b.jira.pendingResolution?.commentUncertain &&
        b.jira.pendingResolution?.retryAllowed
      ) {
        validResolveKeys.add(`${b.binId}:${b.cycle}:${b.jira.pendingResolution.outcome}`);
      }
    }
    for (const key of [...ui.confirmedRetryBins]) {
      if (!validRetryKeys.has(key)) ui.confirmedRetryBins.delete(key);
    }
    for (const key of [...ui.confirmedResolveBins]) {
      if (!validResolveKeys.has(key)) ui.confirmedResolveBins.delete(key);
    }
    ui.syncOk = Boolean(snapshot.jiraSyncOk) && ui.syncErrorsByBin.size === 0;
    if (!preserveBanner) {
      const localReminder = formatLocalUnsharedReminder();
      const serverWarn = !snapshot.jiraSyncOk && snapshot.syncWarnings?.length ? snapshot.syncWarnings.join(' ') : '';
      if (localReminder) {
        ui.banner = {
          tone: 'bad',
          text: serverWarn ? `${serverWarn} ${localReminder}` : localReminder,
        };
      } else if (serverWarn) {
        ui.banner = { tone: 'bad', text: serverWarn };
      } else if (ui.banner?.tone === 'bad' && ui.syncErrorsByBin.size === 0) {
        ui.banner = null;
      }
    }
  }

  function getOpenDiscrepancyCount() {
    if (ui.mode === 'offline') {
      return getOpenCountRequests(state).length;
    }
    if (!ui.hasLoadedServerState) return 0;
    return state.bins.filter(
      (b) =>
        b.observedStatus === 'empty_unverified' ||
        b.jira?.syncState === 'filed' ||
        b.jira?.syncState === 'filed_hidden' ||
        b.jira?.syncState === 'uncertain' ||
        b.jira?.syncState === 'failed' ||
        b.jira?.syncState === 'pending_sync' ||
        b.jira?.syncState === 'resolving' ||
        b.jira?.syncState === 'indeterminate' ||
        b.jira?.syncState === 'ownership_mismatch' ||
        b.jira?.syncState === 'lookup_failed' ||
        ui.syncErrorsByBin.has(b.binId),
    ).length;
  }

  async function refreshFromJira({ markReplayed = false } = {}) {
    if (ui.mode !== 'jira') {
      render();
      return;
    }
    const readSeq = ++ui.refreshSeq;
    const startMutationSeq = ui.mutationSeq;
    ui.activeRefreshes += 1;
    ui.loading = ui.activeRefreshes > 0;
    render();
    try {
      const res = await invokeResolver('getShelfState', {});
      // Drop stale read responses superseded by a newer read or a completed mutation.
      if (readSeq < ui.lastAppliedRefreshSeq || ui.mutationSeq > startMutationSeq) {
        return;
      }
      if (res?.error) {
        ui.syncOk = false;
        setBanner(
          'bad',
          ui.hasLoadedServerState
            ? res.error
            : `${res.error} Default-stock recommendations are suppressed until initial Jira shelf state loads.`,
        );
      } else {
        ui.lastAppliedRefreshSeq = readSeq;
        applyShelfSnapshot(res);
        if (markReplayed) {
          state.associateNumber += 1;
          state.replayedFlag = true;
        }
      }
    } catch {
      if (readSeq < ui.lastAppliedRefreshSeq || ui.mutationSeq > startMutationSeq) {
        return;
      }
      ui.syncOk = false;
      setBanner(
        'bad',
        ui.hasLoadedServerState
          ? 'Could not reach the Jira sync resolver. Showing last known local shelf state — refresh to verify.'
          : 'Could not reach the Jira sync resolver to load initial shelf state. Default-stock recommendations are suppressed until Jira loads — tap Refresh to retry.',
      );
    } finally {
      ui.activeRefreshes = Math.max(0, ui.activeRefreshes - 1);
      ui.loading = ui.activeRefreshes > 0;
      render();
    }
  }

  // Somebody else changed this shelf. Say which bin, so the new build isn't a surprise.
  let heardLater = null;
  async function someoneElseChanged() {
    clearTimeout(heardLater);
    const typing = ['TEXTAREA', 'INPUT'].includes(doc.activeElement?.tagName) && doc.activeElement.id !== 'reqInput';
    if (typing || ui.shelfBusy || ui.busyBins.size) {
      heardLater = setTimeout(someoneElseChanged, 3000);
      return;
    }
    const before = new Map(state.bins.map((b) => [b.binId, b.observedStatus]));
    const version = ui.shelfVersion;
    await refreshFromJira();
    if (!ui.syncOk || ui.banner?.tone === 'bad') return;
    const words = LIVE[state.lang];
    if (ui.shelfVersion !== version) {
      setBanner('info', words.swapped);
    } else {
      const moved = state.bins.filter((b) => before.has(b.binId) && before.get(b.binId) !== b.observedStatus);
      if (!moved.length) return;
      setBanner('info', moved.map((b) => (words[b.observedStatus] ?? words.other)(b.binId)).join(' '));
    }
    render();
  }

  async function handleFlagEmpty(bin, { confirmedAttempt } = {}) {
    ui.lastEmptiedBinId = bin.binId;
    if (setDemoStatus(bin.binId, 'empty_unverified')) {
      render();
      return;
    }
    if (ui.mode === 'offline') {
      const { createdRequest, request } = markBinEmpty(state, bin.label);
      if (createdRequest) request.at = new Date().toISOString();
      render();
      return;
    }
    if (!ui.hasLoadedServerState) return;
    const binId = bin.binId;
    if (ui.busyBins.has(binId)) return;
    ui.busyBins.add(binId);
    const opSeq = ++ui.opSeq;
    const evBefore = evaluateShelf();
    const existingLocal = ui.syncErrorsByBin.get(binId);
    const expectedCycle = Number.isInteger(bin.cycle) ? bin.cycle : 0;
    const observedCycle =
      existingLocal?.notSharedYet && Number.isInteger(existingLocal.cycle) ? existingLocal.cycle : expectedCycle;
    const observedProjectKey =
      existingLocal?.notSharedYet && existingLocal.projectKey ? existingLocal.projectKey : ui.projectKey;
    const currentBefore = state.bins.find((b) => b.binId === binId);
    if (currentBefore) currentBefore.observedStatus = 'empty_unverified';
    ui.pendingEmptyByBin.set(binId, {
      cycle: observedCycle,
      projectKey: observedProjectKey,
      seq: opSeq,
    });
    render();
    try {
      const payload = {
        binId,
        ...(bin.rev ? { rev: bin.rev } : {}),
        lang: state.lang,
        // The ticket's impact line is computed from the fixed catalog, so omit it on an edited shelf.
        targetN16: isEdited(ui.edits) ? null : (evBefore.parsed?.n16 ?? null),
        expectedCycle,
        ...(confirmedAttempt !== undefined ? { confirmedAttempt } : {}),
      };
      const res = await invokeResolver('flagBinEmpty', payload);
      tellOthers();
      clearPendingEmpty(binId, opSeq);
      if (res?.error && !res.outcome) {
        recordLocalUnsharedEmptyFailure({
          binId,
          observedCycle,
          observedProjectKey,
          errorText: res.error,
          bannerText:
            `Jira count request NOT synced or shared yet (${binId}): ${res.error} ` +
            'Bin stays excluded locally on this screen — retry sync when Jira and Forge storage recover.',
        });
      } else if (res?.outcome === 'stale_state' || res?.outcome === 'in_progress') {
        if (res.shelf) applyShelfSnapshot(res.shelf, { preserveBanner: true, isMutation: true });
        setBanner('warn', res.error || 'Bin state changed in another session. Refreshed.');
      } else if (res?.outcome === 'failed') {
        if (res.shelf) {
          applyShelfSnapshot(res.shelf, { preserveBanner: true, isMutation: true });
          ui.syncOk = false;
          setBanner(
            'bad',
            `Jira count request NOT synced (${binId}): ${res.error || 'Jira rejected the request.'} Local alternate shown for customer.`,
          );
        } else {
          recordLocalUnsharedEmptyFailure({
            binId,
            observedCycle,
            observedProjectKey,
            errorText: res.error || 'Jira create failed.',
            bannerText:
              `Jira count request NOT synced or shared yet (${binId}): ${res.error || 'Jira rejected the request.'} ` +
              'Bin stays excluded locally on this screen — retry sync when Jira and Forge storage recover.',
          });
        }
      } else if (res?.outcome === 'uncertain') {
        ui.syncOk = false;
        ui.syncErrorsByBin.delete(binId);
        if (res.shelf) applyShelfSnapshot(res.shelf, { preserveBanner: true, isMutation: true });
        setBanner('warn', res.error);
      } else {
        ui.syncErrorsByBin.delete(binId);
        if (res?.shelf) applyShelfSnapshot(res.shelf, { preserveBanner: true, isMutation: true });
        if (res?.warning) {
          setBanner('warn', res.warning);
        } else if (res?.outcome === 'created' && res.issueKey) {
          setBanner(
            'info',
            state.lang === 'es'
              ? `Solicitud ${res.issueKey} abierta en Jira. El sistema no cambia hasta que alguien cuente.`
              : `Ticket ${res.issueKey} opened in Jira. Stock stays as it is until someone counts.`,
          );
        } else if (res?.outcome === 'already_open') {
          setBanner(
            'info',
            res.issueKey
              ? state.lang === 'es'
                ? `La solicitud ${res.issueKey} (${binId}) ya estaba abierta. No se duplicó.`
                : `Existing open Jira count request ${res.issueKey} (${binId}) reused — no duplicate created.`
              : res.reason || 'Existing count request on file.',
          );
        }
      }
    } catch {
      clearPendingEmpty(binId, opSeq);
      recordLocalUnsharedEmptyFailure({
        binId,
        observedCycle,
        observedProjectKey,
        errorText: 'Could not reach Jira sync resolver. Exclusion is local only (not shared yet); refresh and retry.',
        bannerText: `Jira count request NOT synced or shared yet (${binId}): could not reach resolver. Bin stays excluded locally on this screen.`,
      });
    } finally {
      clearPendingEmpty(binId, opSeq);
      ui.busyBins.delete(binId);
      render();
    }
  }

  async function handleResolve(bin, outcome, { ackUncertain = false } = {}) {
    if (setDemoStatus(bin.binId, 'stocked')) {
      render();
      return;
    }
    // A verified outcome replaces any demo quantity typed for this bin.
    ui.edits.stock.delete(bin.binId);
    if (ui.mode === 'offline') {
      if (outcome === 'confirmed_zero') {
        const openReq = state.countRequests.find((r) => r.label === bin.label && r.status === 'open');
        if (openReq) resolveCountConfirmZero(state, openReq.id);
      } else {
        restockBin(state, bin.label);
      }
      render();
      return;
    }
    if (!ui.hasLoadedServerState) return;
    if (ui.busyBins.has(bin.binId)) return;
    ui.busyBins.add(bin.binId);
    const expectedCycle = Number.isInteger(bin.cycle) ? bin.cycle : 0;
    render();
    try {
      const res = await invokeResolver('resolveBinCount', {
        binId: bin.binId,
        ...(bin.rev ? { rev: bin.rev } : {}),
        outcome,
        lang: state.lang,
        expectedCycle,
        ackUncertain: ackUncertain === true,
      });
      tellOthers();
      if (res?.error && !res.outcome) {
        ui.syncOk = false;
        setBanner('bad', res.error);
      } else if (
        res?.outcome === 'blocked_uncertain' ||
        res?.outcome === 'blocked_in_flight' ||
        res?.outcome === 'stale_state' ||
        res?.outcome === 'in_progress'
      ) {
        if (res.shelf) applyShelfSnapshot(res.shelf, { preserveBanner: true, isMutation: true });
        setBanner('warn', res.error);
      } else if (res?.outcome === 'pending_sync') {
        ui.syncOk = false;
        if (res.shelf) applyShelfSnapshot(res.shelf, { preserveBanner: true, isMutation: true });
        setBanner(
          'bad',
          res.error || res.warnings?.join(' ') || 'Resolution could not sync to Jira and remains pending.',
        );
      } else {
        ui.syncErrorsByBin.delete(bin.binId);
        ui.confirmedResolveBins.delete(bin.binId);
        if (res?.shelf) applyShelfSnapshot(res.shelf, { preserveBanner: true, isMutation: true });
        if (res?.warnings?.length || !res?.jiraSynced) {
          setBanner(
            'warn',
            res?.warnings?.length
              ? res.warnings.join(' ')
              : 'Resolution saved locally without confirmed Jira sync. Verify in Jira.',
          );
        } else {
          setBanner(
            'info',
            outcome === 'confirmed_zero'
              ? state.lang === 'es'
                ? `Contada: 0. El sistema ahora dice 0.${res?.issueKey ? ` ${res.issueKey} está cerrada en Jira.` : ''}`
                : `Counted: 0. The system now says 0.${res?.issueKey ? ` ${res.issueKey} is closed in Jira.` : ''}`
              : state.lang === 'es'
                ? `Gaveta repuesta.${res?.issueKey ? ` ${res.issueKey} está cerrada en Jira.` : ''}`
                : `Bin restocked.${res?.issueKey ? ` ${res.issueKey} is closed in Jira.` : ''}`,
          );
        }
      }
    } catch {
      ui.syncOk = false;
      setBanner(
        'bad',
        `Could not sync verified resolution to Jira (${bin.binId}). Refresh to verify current state.`,
      );
    } finally {
      ui.busyBins.delete(bin.binId);
      render();
    }
  }

  // The box holds the saved lines, so a change is an edit and a save.
  function fillShelfInput(shelfBinList) {
    $('shelfInput').value = ui.loaded && !isCloset(shelfBinList) ? formatShelfText(shelfBinList) : '';
  }

  // Offline: the same parser and the same rule about open counts, kept for this session.
  function saveOfflineShelf(nextBins, startOver = false) {
    const next = nextBins ?? createInitialState().bins;
    const leaving = state.bins.filter((old) => !next.some((bin) => isSameBin(
      { ...old, recordedStock: old.initialRecordedStock },
      bin,
    )));
    const held = leaving.filter((old) => old.observedStatus === 'empty_unverified').map((old) => old.binId);
    if (held.length && !startOver) return { code: 'held', heldBins: held };
    state.bins = next.map((bin, i) => {
      const same = state.bins.find(
        (old) => !leaving.includes(old) && old.binId === bin.binId,
      );
      return {
        ...(same ?? { ...bin, initialRecordedStock: bin.recordedStock, observedStatus: 'stocked', cycle: 0, jira: null }),
        shelfRow: Math.floor(i / 3),
        shelfCol: i % 3,
      };
    });
    const gone = new Set(leaving.map((old) => old.label));
    state.countRequests = state.countRequests.filter((r) => !gone.has(r.label));
    state.audit = [];
    ui.loaded = Boolean(nextBins);
    ui.edits = createEdits();
    ui.lastEmptiedBinId = null;
    ui.selectedBinLabel = null;
    fillShelfInput(state.bins);
    return { saved: true };
  }

  // text = null puts the demo shelf back; { closet: true } shows the IT closet.
  // startOver only counts offline, where no count request is real.
  async function changeShelf(text, startOver = false) {
    if (ui.shelfBusy) return;
    const reset = text === null;
    const closet = Boolean(text?.closet);
    const parsed = reset ? null : closet ? { bins: CLOSET_BINS } : parseShelfText(text);
    if (parsed?.errors) {
      ui.shelfResult = { code: 'lines', lineErrors: parsed.errors };
      render();
      return;
    }
    if (ui.mode === 'offline') {
      const result = saveOfflineShelf(parsed?.bins ?? null, startOver);
      ui.shelfResult = { ...result, reset, closet, count: parsed?.bins.length };
      render();
      return;
    }
    if (!ui.hasLoadedServerState) return;
    ui.shelfBusy = true;
    ui.shelfResult = null;
    render();
    try {
      const res = await invokeResolver(reset ? 'resetShelf' : closet ? 'loadCloset' : 'saveShelf', {
        ...(reset || closet ? {} : { text }),
        expectedVersion: ui.shelfVersion,
      });
      ui.shelfResult = { ...res, reset, closet, count: parsed?.bins.length };
      if (res?.saved) tellOthers();
      if (res?.shelf) {
        ui.banner = null;
        applyShelfSnapshot(res.shelf, { isMutation: true });
        // A refusal keeps the lines the person typed, so they can be fixed.
        if (!res.saved && !reset && !closet) $('shelfInput').value = text;
      }
    } catch {
      ui.shelfResult = { code: 'unreachable' };
    } finally {
      ui.shelfBusy = false;
      render();
    }
  }

  function shelfMessage(words) {
    const r = ui.shelfResult;
    if (ui.shelfBusy) return words.saving;
    if (!r) return '';
    if (r.saved) return r.reset ? words.restored : r.closet ? CLOSET[state.lang].saved : words.saved(r.count);
    if (r.code === 'lines') {
      const lines = r.lineErrors.map((e) => `${e.line ? words.line(e.line) : ''}${words.errors[e.code](e)}.`);
      return `${words.nothing} ${lines.join(' ')}`;
    }
    if (r.code === 'held') return words.held(r.heldBins.join(', '));
    if (r.code === 'moved') return words.moved;
    if (r.code === 'unreachable') return words.unreachable;
    return r.error ?? words.unreachable;
  }

  // Drawn near its on-screen width, so its type never shrinks below 12px on a phone.
  const showBuild = (b) => buildText(b).replace(/close/g, I18N[state.lang].closeWord);

  const stageWidth = () => {
    const w = $('assemblyStage').clientWidth || globalThis.innerWidth || 1180;
    return Math.max(300, Math.min(1700, w));
  };
  const canMove = () =>
    typeof globalThis.requestAnimationFrame === 'function' &&
    !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

  function runDrawing(build, target16, t, exact) {
    const run = drawRun(doc, {
      build,
      target16,
      coupling16: COUPLING16,
      width: stageWidth(),
      label: build ? `${showBuild(build)} = ${fmt16(build.total)}"` : t.svgNoFit(fmt16(target16)),
      tagText: (p) => (p.close ? t.closeWord : `${p.label}"`),
      targetText: `${fmt16(target16)}"`,
      exact,
    });
    ui.run = run;
    return run.svg;
  }

  // The pieces come out of their own bins and screw together. After an empty bin, the piece
  // that is not there drops off first.
  function playRun(before) {
    const run = ui.run;
    const shelf = $('isoShelf');
    if (!run || !run.parts.pieces.length || !canMove() || !run.svg.animate) return;
    const box = run.svg.getBoundingClientRect();
    const quick = ui.runCause === 'length';
    const missing = ui.runCause === 'empty' && before ? before : null;
    const wait = missing ? 420 : 0;
    if (missing) {
      const gone = missing.svg.cloneNode(true);
      const layer = gone.querySelector('.pipe-run');
      run.svg.append(layer);
      const emptied = state.bins.find((b) => b.binId === ui.lastEmptiedBinId)?.label;
      for (const node of [...layer.childNodes]) {
        const falls = node.getAttribute('data-label') === emptied;
        node.animate(
          falls
            ? [{ transform: 'none', opacity: 1 }, { transform: 'translate(0, 190px) rotate(19deg)', opacity: 0 }]
            : [{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }],
          { duration: falls ? 440 : 420, easing: 'cubic-bezier(.5,0,.9,.6)', fill: 'forwards' },
        );
      }
      setTimeout(() => layer.remove(), 460);
    }
    const label = (node) => node.getAttribute('data-label');
    run.parts.pieces.forEach((node, i) => {
      const bin = bins().find((b) => b.label === label(node));
      const from = bin && [...shelf.querySelectorAll('.bin')].find((c) => c.dataset.shelfBin === bin.binId);
      const at = node.getBoundingClientRect();
      const src = from?.querySelector('.bin-pic').getBoundingClientRect();
      const scale = box.width / run.plan.width || 1;
      const dx = src ? (src.left + src.width / 2 - at.left - at.width / 2) / scale : 0;
      const dy = src ? (src.top + src.height * 0.6 - at.top) / scale : 60;
      node.animate(
        quick
          ? [{ transform: 'translate(0, 14px)', opacity: 0.2 }, { transform: 'none', opacity: 1 }]
          : [
              { transform: `translate(${dx}px, ${dy}px) scale(.5)`, opacity: 0 },
              { transform: `translate(${dx * 0.7}px, ${dy * 0.6}px) scale(.8)`, opacity: 1, offset: 0.3 },
              { transform: 'none', opacity: 1 },
            ],
        { duration: quick ? 160 : 520, delay: quick ? 0 : wait + i * 90, easing: 'cubic-bezier(.2,.75,.2,1)', fill: 'backwards' },
      );
    });
    const landed = quick ? 60 : wait + run.parts.pieces.length * 90 + 380;
    for (const node of [...run.parts.joints, ...run.parts.tags]) {
      node.animate(
        [{ transform: 'scale(1.35)', opacity: 0 }, { transform: 'none', opacity: 1 }],
        { duration: quick ? 120 : 200, delay: landed, easing: 'ease-out', fill: 'backwards' },
      );
    }
  }

  function openPart(id) {
    $(id).open = true;
    const calm = !canMove();
    $(id).scrollIntoView?.({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
  }

  function buildShelf(activeCounts, t, unverifiedJira) {
    const bay = el('div', 'bay');
    // Taps that come in a burst count as one: the bin's buttons change under the finger.
    const paused = () => {
      const quiet = Date.now() - ui.askedAt >= ASK_MS;
      ui.askedAt = Date.now();
      return quiet;
    };
    for (const bin of bins()) {
      const use = activeCounts[bin.label] || 0;
      const isEmpty = bin.observedStatus === 'empty_unverified';
      const isZero = bin.observedStatus === 'verified_out';
      const key = bin.jira?.issueKey;
      const local = state.countRequests.find((r) => r.label === bin.label && r.status === 'open');
      const notSent = isEmpty && !bin.custom && ui.mode === 'jira' && !key;
      const view = {
        state: unverifiedJira
          ? 'unknown'
          : isEmpty ? 'empty' : isZero ? 'zero' : bin.recordedStock <= 0 ? 'none' : use ? 'take' : 'idle',
        size: bin.close ? t.closeWord : t.size(bin.label),
        busy: ui.busyBins.has(bin.binId) || bin.jira?.syncState === 'resolving',
      };
      view.note = {
        unknown: t.unknownTag,
        empty: notSent && !view.busy ? t.notSentTag : bin.custom ? t.emptyTag : t.systemSays(bin.recordedStock),
        zero: t.countedTag,
        none: t.inStock(0),
        take: t.takeN(use),
        idle: bin.close ? `${fmt16(bin.n16)}"` : t.inStock(bin.recordedStock),
      }[view.state];
      if (view.busy) view.note = t.btnSyncing;
      if (isEmpty || isZero) view.stamp = t.emptyTag;
      view.issueWord = t.toCount;
      if (view.state === 'empty' && key) {
        view.issue = key;
        view.issueAria = t.openInJira(key);
      } else if (view.state === 'empty' && ui.mode === 'offline' && local) {
        view.issue = local.id;
        view.issueAria = local.id;
      }
      const canFlag = view.state === 'take' || view.state === 'idle';
      if (canFlag && ui.selectedBinLabel === bin.label && !view.busy) view.confirm = t.itsEmpty;
      view.aria = `${view.size}, ${view.note}. ${canFlag ? t.tapHintNone : ''}`.trim();
      bay.append(
        drawBin(doc, bin, view, {
          tap: () => {
            const quiet = paused();
            if (!canFlag) {
              if (quiet) openPart(view.state === 'empty' || view.state === 'zero' ? 'queueDetails' : 'binsDetails');
              return;
            }
            ui.selectedBinLabel = ui.selectedBinLabel === bin.label ? null : bin.label;
            render();
            doc.querySelector?.(`button[data-quick-empty-bin="${bin.binId}"]`)?.focus?.({ preventScroll: true });
          },
          empty: () => {
            if (!paused()) return;
            ui.selectedBinLabel = null;
            ui.runCause = 'empty';
            handleFlagEmpty(bin);
          },
          open: () => {
            if (!paused()) return;
            if (key) openJiraIssue(key);
            else openPart('queueDetails');
          },
        }),
      );
    }
    return bay;
  }

  function renderQueue(t) {
    const qBody = $('queueBody');
    qBody.textContent = '';

    if (ui.mode === 'offline') {
      if (!state.countRequests.length) {
        qBody.append(el('p', 'parser-note', t.queueEmptyOffline));
        return;
      }
      for (const req of state.countRequests) {
        const item = el('div', `req-item${req.status === 'resolved' ? ' resolved' : ''}`);
        const row = el('div', 'req-row');
        row.append(
          el('span', 'req-id', req.id),
          el('span', req.status === 'open' ? 'pill pill-warn' : 'pill pill-ok', req.status === 'open' ? t.statusOpen : t.statusResolved),
        );
        item.append(row);

        const bin = bins().find((b) => b.label === req.label);
        if (req.status === 'open' && bin) {
          item.dataset.queueBin = bin.binId;
          item.append(el('div', '', t.reqOpenMeta(bin)));
          const btns = el('div', 'req-btns');
          const bConfirm = el('button', 'btn btn-ok btn-sm', t.btnConfirmZero);
          bConfirm.type = 'button';
          bConfirm.dataset.resolveBin = bin.binId;
          bConfirm.dataset.resolveOutcome = 'confirmed_zero';
          bConfirm.addEventListener('click', () => handleResolve(bin, 'confirmed_zero'));

          const bRestock = el('button', 'btn btn-sm', t.btnRestock(fullCount(bin)));
          bRestock.type = 'button';
          bRestock.dataset.resolveBin = bin.binId;
          bRestock.dataset.resolveOutcome = 'restocked';
          bRestock.addEventListener('click', () => handleResolve(bin, 'restocked'));

          btns.append(bConfirm, bRestock);
          item.append(btns);
        } else if (bin) {
          item.append(el('div', '', req.resolution === 'confirmed_zero' ? t.reqResolvedZero(bin) : t.reqResolvedRestock(bin)));
          // Counted zero and still empty: this is where it goes back in use, as it does in Jira.
          if (req.resolution === 'confirmed_zero' && bin.observedStatus === 'verified_out'
            && req === state.countRequests.find((r) => r.label === req.label)) {
            const btns = el('div', 'req-btns');
            const bBack = el('button', 'btn btn-sm', t.btnRestock(fullCount(bin)));
            bBack.type = 'button';
            bBack.dataset.resolveBin = bin.binId;
            bBack.dataset.resolveOutcome = 'restocked';
            bBack.addEventListener('click', () => handleResolve(bin, 'restocked'));
            btns.append(bBack);
            item.append(btns);
          }
        }
        qBody.append(item);
      }
      return;
    }

    if (!ui.hasLoadedServerState) {
      qBody.append(el('p', 'parser-note', ui.loading ? t.syncLoading : t.queueUnverified));
      return;
    }

    // Jira-synced queue: shows every flagged, uncertain, failed-sync, or verified-out bin
    const items = state.bins.filter(
      (b) =>
        b.observedStatus !== 'stocked' ||
        b.jira ||
        b.lastResolution ||
        ui.syncErrorsByBin.has(b.binId),
    );
    if (!items.length) {
      qBody.append(el('p', 'parser-note', t.queueEmptyJira));
      return;
    }

    for (const bin of items) {
      const localErr = ui.syncErrorsByBin.get(bin.binId);
      const serverFailed = bin.jira?.syncState === 'failed';
      const syncErr = localErr || (serverFailed ? { outcome: 'failed', error: bin.jira.error } : null);
      const isUncertain = bin.jira?.syncState === 'uncertain';
      const isPendingSync = bin.jira?.syncState === 'pending_sync';
      const isResolving = bin.jira?.syncState === 'resolving';
      const isIndeterminate = bin.jira?.syncState === 'indeterminate';
      const isHidden = bin.jira?.syncState === 'filed_hidden';
      const isMismatch = bin.jira?.syncState === 'ownership_mismatch';
      const isLookupFailed = bin.jira?.syncState === 'lookup_failed';
      const isResolved =
        !isPendingSync &&
        !isResolving &&
        !isIndeterminate &&
        !isHidden &&
        !isMismatch &&
        (bin.observedStatus === 'verified_out' || (bin.observedStatus === 'stocked' && bin.lastResolution));
      const busy = ui.busyBins.has(bin.binId) || isResolving;
      const pendingRes = bin.jira?.pendingResolution || null;
      const pinnedOutcome = isPendingSync && pendingRes?.outcome ? pendingRes.outcome : null;
      const commentUncertain = Boolean(isPendingSync && pendingRes?.commentUncertain);
      const commentRetryAllowed = Boolean(commentUncertain && pendingRes?.retryAllowed);
      const retryKey =
        isUncertain && bin.jira.retryAllowed && Number.isInteger(bin.jira.unresolvedAttempt)
          ? `${bin.binId}:${bin.cycle}:${bin.jira.unresolvedAttempt}`
          : null;
      const resolveAckKey = commentRetryAllowed ? `${bin.binId}:${bin.cycle}:${pendingRes.outcome}` : null;

      const item = el(
        'div',
        `req-item${
          syncErr || isPendingSync || isResolving || isIndeterminate || isMismatch || isLookupFailed
            ? ' error'
            : isResolved && !isUncertain
              ? ' resolved'
              : ''
        }`,
      );
      item.dataset.queueBin = bin.binId;

      const row = el('div', 'req-row');
      if (bin.jira?.issueKey) {
        const linkBtn = el('button', 'btn-link', bin.jira.issueKey);
        linkBtn.type = 'button';
        linkBtn.setAttribute('aria-label', t.openInJira(bin.jira.issueKey));
        linkBtn.dataset.issueKey = bin.jira.issueKey;
        linkBtn.addEventListener('click', () => openJiraIssue(bin.jira.issueKey));
        row.append(linkBtn);
      } else {
        row.append(el('span', 'req-id', bin.binId));
      }

      if (syncErr) {
        row.append(el('span', 'pill pill-bad', localErr?.notSharedYet ? t.notSharedYetTag : t.statusFailed));
      } else if (isPendingSync) {
        row.append(el('span', 'pill pill-bad', t.statusPendingSync));
      } else if (isResolving) {
        row.append(el('span', 'pill pill-bad', t.statusResolving));
      } else if (isIndeterminate) {
        row.append(el('span', 'pill pill-bad', t.statusIndeterminate));
      } else if (isHidden) {
        row.append(el('span', 'pill pill-warn', t.statusHidden));
      } else if (isMismatch || isLookupFailed) {
        row.append(el('span', 'pill pill-bad', t.statusMismatch));
      } else if (isUncertain) {
        row.append(el('span', 'pill pill-warn', t.statusUncertain));
      } else if (bin.observedStatus === 'empty_unverified') {
        row.append(el('span', 'pill pill-warn', bin.jira?.statusName || t.statusOpen));
      } else {
        row.append(el('span', 'pill pill-ok', bin.jira?.statusName || t.statusResolved));
      }
      item.append(row);

      if (bin.observedStatus === 'empty_unverified') {
        item.append(el('div', '', t.reqOpenMeta(bin)));
      } else if (bin.observedStatus === 'verified_out') {
        item.append(el('div', '', t.reqResolvedZero(bin)));
      } else if (bin.lastResolution) {
        item.append(el('div', '', t.reqResolvedRestock(bin)));
      }

      if (isHidden) {
        item.append(el('div', 'req-note', t.hiddenIssueText));
      }
      if (bin.jira?.jiraClosedExternally) {
        item.append(el('div', 'req-note', t.jiraClosedExternally));
      }
      if (syncErr) {
        item.append(el('div', 'req-note bad', syncErr.error));
      }
      if (isPendingSync || isResolving) {
        const msg = pendingRes?.error || bin.jira?.error;
        if (msg) item.append(el('div', 'req-note bad', msg));
        if (pinnedOutcome) {
          item.append(el('div', 'req-note', t.pinnedOutcomeNote(pinnedOutcome)));
        }
        if (pendingRes?.commentPosted) {
          item.append(el('div', 'req-note', t.pendingCommentDoneNote));
        }
        if (pendingRes?.retryAt && !pendingRes?.retryAllowed) {
          item.append(el('div', 'req-note', t.settlingWaitNote(pendingRes.retryAt)));
        }
      }
      if ((isMismatch || isLookupFailed || isIndeterminate) && bin.jira?.error) {
        item.append(el('div', 'req-note bad', bin.jira.error));
      }
      if (isUncertain) {
        item.append(el('div', 'req-note', bin.jira.error));
        if (!bin.jira.retryAllowed && bin.jira.retryAt) {
          item.append(el('div', 'req-note', t.settlingWaitNote(bin.jira.retryAt)));
        }
        item.append(el('div', 'req-note', t.uncertainResolveBlockedNote));
        if (retryKey) {
          item.append(el('div', 'req-note', t.retryDuplicateWarning));
          const chkLabel = el('label', 'req-confirm');
          const chk = doc.createElement('input');
          chk.type = 'checkbox';
          chk.checked = ui.confirmedRetryBins.has(retryKey);
          chk.dataset.confirmRetryBin = bin.binId;
          chk.dataset.confirmRetryAttempt = String(bin.jira.unresolvedAttempt);
          chk.dataset.confirmRetryCycle = String(bin.cycle);
          chk.addEventListener('change', () => {
            if (chk.checked) ui.confirmedRetryBins.add(retryKey);
            else ui.confirmedRetryBins.delete(retryKey);
            render();
          });
          chkLabel.append(chk, doc.createTextNode(t.checkJiraRetryLabel(bin.jira.unresolvedAttempt, bin.cycle)));
          item.append(chkLabel);
        }
      }
      if (resolveAckKey) {
        const resLabel = el('label', 'req-confirm');
        const resChk = doc.createElement('input');
        resChk.type = 'checkbox';
        resChk.checked = ui.confirmedResolveBins.has(resolveAckKey);
        resChk.dataset.confirmResolveBin = bin.binId;
        resChk.addEventListener('change', () => {
          if (resChk.checked) ui.confirmedResolveBins.add(resolveAckKey);
          else ui.confirmedResolveBins.delete(resolveAckKey);
          render();
        });
        resLabel.append(resChk, doc.createTextNode(t.checkJiraCommentRetryLabel));
        item.append(resLabel);
      }

      const btns = el('div', 'req-btns');
      if (syncErr) {
        const bRetry = el('button', 'btn btn-bad btn-sm', busy ? t.btnSyncing : t.btnRetrySync);
        bRetry.type = 'button';
        bRetry.disabled = busy;
        bRetry.dataset.retrySyncBin = bin.binId;
        bRetry.addEventListener('click', () => handleFlagEmpty(bin));
        btns.append(bRetry);
        // Jira refused the ticket: the bin can also go straight back in use.
        if (bin.jira?.syncState === 'failed') {
          const bBack = el('button', 'btn btn-sm', t.btnRestock(fullCount(bin)));
          bBack.type = 'button';
          bBack.disabled = busy;
          bBack.dataset.resolveBin = bin.binId;
          bBack.dataset.resolveOutcome = 'restocked';
          bBack.addEventListener('click', () => handleResolve(bin, 'restocked'));
          btns.append(bBack);
        }
      } else if (isUncertain) {
        const bCheck = el('button', 'btn btn-sm', busy ? t.btnSyncing : t.btnCheckJira);
        bCheck.type = 'button';
        bCheck.disabled = busy;
        bCheck.dataset.checkUncertainBin = bin.binId;
        bCheck.addEventListener('click', () => handleFlagEmpty(bin));
        btns.append(bCheck);

        if (retryKey) {
          const bConfirmRetry = el('button', 'btn btn-warn btn-sm', busy ? t.btnSyncing : t.btnConfirmRetry);
          bConfirmRetry.type = 'button';
          bConfirmRetry.disabled = busy || !ui.confirmedRetryBins.has(retryKey);
          bConfirmRetry.dataset.confirmRetryBtn = bin.binId;
          bConfirmRetry.addEventListener('click', () =>
            handleFlagEmpty(bin, { confirmedAttempt: bin.jira.unresolvedAttempt }),
          );
          btns.append(bConfirmRetry);
        }
      }

      // Only offer resolution when a positively verified Jira issue exists (never bypass on uncertain create).
      // When a pending resolution is pinned to one outcome, show ONLY the matching resume action.
      const canResolve = !syncErr && !isUncertain && !isMismatch && !isIndeterminate && !isResolving;
      const allowConfirmZero = !pinnedOutcome || pinnedOutcome === 'confirmed_zero';
      const allowRestock = !pinnedOutcome || pinnedOutcome === 'restocked';

      if (canResolve && bin.observedStatus === 'empty_unverified') {
        if (allowConfirmZero) {
          const useAck = Boolean(resolveAckKey && ui.confirmedResolveBins.has(resolveAckKey));
          const bConfirm = el(
            'button',
            'btn btn-ok btn-sm',
            commentUncertain && !useAck ? t.btnCheckAndResume : t.btnConfirmZero,
          );
          bConfirm.type = 'button';
          bConfirm.disabled = busy;
          bConfirm.dataset.resolveBin = bin.binId;
          bConfirm.dataset.resolveOutcome = 'confirmed_zero';
          bConfirm.addEventListener('click', () =>
            handleResolve(bin, 'confirmed_zero', { ackUncertain: useAck }),
          );
          btns.append(bConfirm);
        }

        if (allowRestock) {
          const useAck = Boolean(resolveAckKey && ui.confirmedResolveBins.has(resolveAckKey));
          const bRestock = el(
            'button',
            'btn btn-sm',
            commentUncertain && !useAck ? t.btnCheckAndResume : t.btnRestock(fullCount(bin)),
          );
          bRestock.type = 'button';
          bRestock.disabled = busy;
          bRestock.dataset.resolveBin = bin.binId;
          bRestock.dataset.resolveOutcome = 'restocked';
          bRestock.addEventListener('click', () =>
            handleResolve(bin, 'restocked', { ackUncertain: useAck }),
          );
          btns.append(bRestock);
        }
      } else if (canResolve && bin.observedStatus === 'verified_out' && allowRestock) {
        const useAck = Boolean(resolveAckKey && ui.confirmedResolveBins.has(resolveAckKey));
        const bRestock = el(
          'button',
          'btn btn-ok btn-sm',
          commentUncertain && !useAck ? t.btnCheckAndResume : t.btnRestock(fullCount(bin)),
        );
        bRestock.type = 'button';
        bRestock.disabled = busy;
        bRestock.dataset.resolveBin = bin.binId;
        bRestock.dataset.resolveOutcome = 'restocked';
        bRestock.addEventListener('click', () =>
          handleResolve(bin, 'restocked', { ackUncertain: useAck }),
        );
        btns.append(bRestock);
      }

      if (btns.childNodes.length) item.append(btns);
      qBody.append(item);
    }
  }

  // The bin the one big button is about: the last-on-file piece first, then the scarcest.
  function primaryBin(build, binMap) {
    return [...new Set(build.pieces.map((p) => p.label))]
      .map((label) => binMap[label])
      .filter((bin) => bin && bin.observedStatus === 'stocked')
      .sort(
        (x, y) =>
          Number(Boolean(y.lastPieceNote)) - Number(Boolean(x.lastPieceNote)) ||
          x.recordedStock - y.recordedStock ||
          x.n16 - y.n16,
      )[0];
  }

  // Pretend history plus whatever has been marked empty on this screen.
  function pretendInventory({ live }) {
    const now = Date.now();
    const shelf = bins();
    const past = ui.loaded && !inCloset() ? { flags: [], outcomes: {} } : pretendHistory(state.bins, now);
    const requests = live ? state.countRequests : [];
    const waiting = [];
    for (const req of requests) {
      const bin = shelf.find((b) => b.label === req.label);
      if (!bin) continue;
      if (req.recordedAtFlag > 0) past.flags.push({ binId: bin.binId, at: req.at });
      // A later flag replaces what the pretend history said about this bin.
      if (req.status === 'resolved') past.outcomes[bin.binId] = { outcome: req.resolution, at: new Date(now).toISOString() };
      else {
        delete past.outcomes[bin.binId];
        waiting.push({
          binId: bin.binId,
          label: bin.label,
          systemSays: req.recordedAtFlag,
          since: req.at,
          by: null,
          ticketKey: req.id,
          ticket: 'local',
        });
      }
    }
    return summarize({ ...past, waiting, bins: shelf, now });
  }

  async function loadInventory() {
    if (ui.mode !== 'jira') return;
    const inv = ui.inventory;
    const seq = ++inv.seq;
    inv.loading = true;
    inv.error = null;
    renderInventory();
    let answer;
    try {
      answer = await invokeResolver('getInventory', {});
    } catch {
      answer = null;
    }
    if (seq !== inv.seq) return;
    inv.loading = false;
    if (answer && Array.isArray(answer.waiting)) inv.data = answer;
    else inv.error = answer?.error || INVENTORY[state.lang].failed;
    renderInventory();
  }

  function renderInventory() {
    const words = INVENTORY[state.lang];
    $('tabShelf').textContent = words.tabShelf;
    $('tabInventory').textContent = words.tabInventory;
    const open = ui.tab === 'inventory';
    $('tabShelf').setAttribute('aria-pressed', String(!open));
    $('tabInventory').setAttribute('aria-pressed', String(open));
    $('askSection').hidden = open;
    $('shelfView').hidden = open;
    $('inventoryView').hidden = !open;
    if (!open) return;

    const offline = ui.mode === 'offline';
    const inv = ui.inventory;
    const example = !offline && inv.example;
    const data = offline || example ? pretendInventory({ live: offline }) : inv.data;
    const empty = !offline && data && !data.waiting.length && !data.repeats.length && !data.historyMissing;
    let note = null;
    if (offline) note = ui.loaded && !inCloset() ? words.ownOffline : words.pretend;
    if (example) note = words.exampleNote;
    drawInventory(
      doc,
      $('inventoryView'),
      {
        words,
        size: (label) => I18N[state.lang].size(label),
        data,
        note,
        example,
        offerExample: empty && !inv.loading && (!ui.loaded || inCloset()),
        loading: !offline && !example && inv.loading,
        error: offline || example ? null : inv.error,
        now: Date.now(),
      },
      {
        count: goToCount,
        open: openJiraIssue,
        retry: loadInventory,
        example: (show) => {
          inv.example = show;
          renderInventory();
        },
      },
    );
  }

  function showTab(tab) {
    ui.tab = tab;
    ui.inventory.example = false;
    render();
    if (tab === 'inventory') loadInventory();
  }

  // Counting stays where it is: open that bin's count request on the first tab.
  function goToCount(binId) {
    showTab('shelf');
    const drawer = $('queueDetails');
    drawer.open = true;
    const item = $('queueBody').querySelector(`[data-queue-bin="${binId}"]`);
    const target = item || drawer;
    target.scrollIntoView?.({ block: 'center' });
    target.querySelector?.('button')?.focus?.();
  }

  function render() {
    renderInventory();
    const closet = inCloset();
    const t = {
      ...I18N[state.lang],
      ...(ui.loaded ? OWN[state.lang] : {}),
      ...(closet ? CLOSET[state.lang] : {}),
    };
    const words = SHELF_UI[state.lang];
    if (doc.documentElement) doc.documentElement.lang = state.lang;
    const ev = evaluateShelf();
    const shownBins = bins();
    const openCount = getOpenDiscrepancyCount();

    $('eyebrow').textContent = ui.mode === 'jira' ? t.eyebrowJira : t.eyebrowOffline;
    $('topLine').textContent = ui.mode === 'jira' ? t.topLineJira : t.topLineOffline;
    $('tapHint').textContent = !shownBins.length ? '' : ev.current?.best && ui.hasLoadedServerState ? t.tapHint : t.tapHintNone;
    $('stepDown').setAttribute('aria-label', t.shorter);
    $('stepUp').setAttribute('aria-label', t.longer);
    $('pageSub').textContent = ui.mode === 'jira' ? t.pageSubJira : t.pageSubOffline;
    $('refreshBtn').textContent = t.refresh;
    $('refreshBtn').disabled = ui.loading;
    $('nextAssocBtn').textContent = t.nextAssoc;
    $('resetBtn').textContent = t.reset;
    $('langEs').setAttribute('aria-pressed', String(state.lang === 'es'));
    $('langEn').setAttribute('aria-pressed', String(state.lang === 'en'));
    $('binsTitle').textContent = t.binsTitle;
    $('aboutTitle').textContent = t.aboutTitle;
    $('demoNote').textContent = t.demoNote;
    $('addLabel').textContent = t.addLabel;
    $('addBtn').textContent = t.addBtn;
    $('addError').textContent = ui.addErrorCode ? t.addError[ui.addErrorCode] : '';
    $('addError').hidden = !ui.addErrorCode;
    $('opsHeading').textContent = t.opsHeading;
    $('reqLabel').textContent = t.reqLabel;
    // Only the pipe demo shelf is known to be black pipe; the closet and saved bins are not.
    $('pipeKind').textContent = t.pipeKind ?? '';
    $('pipeKind').hidden = closet || ui.loaded;
    $('parserNote').textContent = t.parserNote;
    $('breakdownSummary').textContent = t.breakdownSummary;
    $('queueTitle').textContent = t.queueTitle;
    $('closingSub').textContent = t.closingSub;
    $('shelfLabel').textContent = words.label;
    $('shelfHelp').textContent = `${words.help} ${ui.mode === 'jira' ? words.adminOnly : words.sessionOnly}`;
    $('shelfSave').textContent = words.save;
    $('shelfReset').textContent = closet ? CLOSET[state.lang].back : words.reset;
    $('closetBtn').textContent = CLOSET[state.lang].show;
    $('closetBtn').disabled = ui.shelfBusy || !ui.hasLoadedServerState;
    // Only from the demo shelf: a project's own saved bins are never replaced by the closet.
    $('closetBtn').hidden = ui.loaded;
    // The same switch, at the top where people see it.
    $('closetTop').textContent = CLOSET[state.lang][closet ? 'back' : 'peek'];
    $('closetTop').disabled = $('closetBtn').disabled;
    $('closetTop').hidden = ui.tab === 'inventory' || (ui.loaded && !closet);
    $('shelfSave').disabled = ui.shelfBusy || !ui.hasLoadedServerState;
    $('shelfReset').disabled = ui.shelfBusy || !ui.hasLoadedServerState;
    $('shelfReset').hidden = !ui.loaded;
    $('shelfMsg').textContent = shelfMessage(words);
    $('shelfMsg').hidden = !$('shelfMsg').textContent;
    $('shelfMsg').className = ui.shelfResult?.saved || ui.shelfBusy ? 'shelf-msg ok' : 'shelf-msg';
    // Session-only edits are for trying the demo; a saved shelf is changed by saving it.
    $('addForm').hidden = ui.loaded;

    // Sync banner (offline mode or Jira status/errors — never hidden!)
    const syncBanner = $('syncBanner');
    syncBanner.textContent = '';
    if (ui.mode === 'offline') {
      syncBanner.hidden = false;
      syncBanner.className = 'sync-banner info quiet';
      syncBanner.textContent = t.offlineBanner;
    } else if (ui.banner?.text) {
      syncBanner.hidden = false;
      syncBanner.className = `sync-banner${ui.banner.tone === 'bad' ? ' bad' : ui.banner.tone === 'info' ? ' info quiet' : ''}`;
      syncBanner.textContent = ui.banner.text;
    } else {
      syncBanner.hidden = true;
    }

    const syncModePill = $('syncModePill');
    if (ui.mode === 'offline') {
      syncModePill.textContent = t.syncOffline;
      syncModePill.className = 'pill pill-info';
    } else if (ui.loading) {
      syncModePill.textContent = t.syncLoading;
      syncModePill.className = 'pill pill-neutral';
    } else if (ui.syncOk) {
      syncModePill.textContent = t.syncJiraOk(ui.projectKey || 'JIRA');
      syncModePill.className = 'pill pill-ok';
    } else {
      syncModePill.textContent = t.syncJiraWarn(ui.projectKey || 'JIRA');
      syncModePill.className = 'pill pill-bad';
    }

    if ($('reqInput').value !== state.requestText) $('reqInput').value = state.requestText;
    const typed = state.requestText.trim().length;
    $('dial').className = `dial${typed > 24 ? ' is-words is-long' : typed > 8 ? ' is-words' : typed > 6 ? ' is-short is-tight' : typed > 4 ? ' is-short' : ''}`;

    const equivEl = $('equivLine');
    equivEl.textContent = '';
    const matchedEx = EXAMPLES.find((ex) => ex[state.lang] === state.requestText.trim());
    const otherLang = state.lang === 'es' ? 'en' : 'es';
    if (matchedEx) {
      equivEl.append(doc.createTextNode(t.equivPrefix));
      equivEl.append(el('strong', '', `“${matchedEx[otherLang]}”`));
    } else if (ev.parsed) {
      equivEl.append(doc.createTextNode(t.equivPrefix));
      const v = fmt16(ev.parsed.n16);
      equivEl.append(el('strong', '', otherLang === 'en' ? `“I need a ${v}-inch run.”` : `“Necesito llegar a ${v} pulgadas.”`));
    }

    const chipsBox = $('exampleChips');
    chipsBox.textContent = '';
    for (const ex of EXAMPLES) {
      const b = el('button', 'chip', ex.chip);
      b.type = 'button';
      const active = ev.parsed && parseCustomerRequest(ex[state.lang])?.n16 === ev.parsed.n16;
      b.setAttribute('aria-pressed', String(!!active));
      b.addEventListener('click', () => {
        state.requestText = ex[state.lang];
        render();
      });
      chipsBox.append(b);
    }

    const req = ev.request;
    const notes = [];
    if (ev.parsed && req.approx) notes.push(t.approxNote(fmt16(ev.parsed.n16)));
    if (ev.parsed && req.pipe16) notes.push(t.pipeNote);
    if (ev.parsed?.rounded) notes.push(t.roundedNote(fmt16(ev.parsed.n16)));
    $('reqRead').textContent = notes.join(' ');
    $('reqRead').hidden = !notes.length;

    const unverifiedJira = ui.mode === 'jira' && !ui.hasLoadedServerState;
    const localOnlyExcludedLabels = state.bins
      .filter(
        (b) =>
          b.observedStatus !== 'stocked' &&
          (ui.syncErrorsByBin.get(b.binId)?.notSharedYet || ui.pendingEmptyByBin.has(b.binId)),
      )
      .map((b) => b.label);
    const sharedExcludedLabels = state.bins
      .filter(
        (b) =>
          b.observedStatus !== 'stocked' &&
          !ui.syncErrorsByBin.get(b.binId)?.notSharedYet &&
          !ui.pendingEmptyByBin.has(b.binId),
      )
      .map((b) => b.label);

    $('assocPill').textContent = t.assocLabel(state.associateNumber);
    $('sessionBar').className = state.replayedFlag ? 'session-bar replayed' : 'session-bar';
    if (unverifiedJira) {
      $('sessionMsg').textContent = ui.loading ? t.syncLoading : t.sessionUnverifiedJira;
    } else if (state.replayedFlag) {
      $('sessionMsg').textContent =
        ui.mode === 'jira'
          ? t.sessionReplayedJira(state.associateNumber, sharedExcludedLabels, localOnlyExcludedLabels)
          : t.sessionReplayedOffline(state.associateNumber, ev.excludedLabels);
    } else if (ui.mode === 'jira') {
      $('sessionMsg').textContent = localOnlyExcludedLabels.length
        ? t.sessionInitJiraLocalOnly(ui.projectKey || 'JIRA', localOnlyExcludedLabels)
        : t.sessionInitJira(ui.projectKey || 'JIRA');
    } else {
      $('sessionMsg').textContent = t.sessionInitOffline;
    }

    const openPill = $('openReqPill');
    openPill.textContent = t.openReqs(openCount);
    openPill.className = openCount ? 'pill pill-warn' : 'pill pill-neutral';
    $('queueCountPill').textContent = t.openShort(openCount);
    $('queueCountPill').className = openCount ? 'pill pill-warn' : 'pill pill-neutral';

    const availCount = shownBins.filter((b) => b.observedStatus === 'stocked' && b.recordedStock > 0).length;
    if (unverifiedJira) {
      $('shelfSummaryPill').textContent = ui.loading ? t.shelfLoading : t.shelfUnverified;
      $('shelfSummaryPill').className = ui.loading ? 'pill pill-neutral' : 'pill pill-bad';
    } else {
      $('shelfSummaryPill').textContent = t.shelfAvail(availCount, shownBins.length);
      $('shelfSummaryPill').className =
        availCount === 0 ? 'pill pill-bad' : availCount === shownBins.length ? 'pill pill-ok' : 'pill pill-warn';
    }

    const emptied = unverifiedJira
      ? null
      : shownBins.find((b) => b.binId === ui.lastEmptiedBinId && b.observedStatus !== 'stocked') ||
        shownBins.find((b) => b.observedStatus !== 'stocked');

    const binMap = getBinMap({ bins: shownBins });
    // Headline: the number the system still shows for the bin in question.
    const focus =
      emptied ||
      (ev.current?.best && primaryBin(ev.current.best, binMap)) ||
      shownBins.find((b) => b.lastPieceNote && b.recordedStock > 0) ||
      shownBins.find((b) => b.recordedStock > 0);
    const nothingLeft = !unverifiedJira && !emptied && availCount === 0;
    const [claim, truth] = !unverifiedJira && !shownBins.length
      ? t.headlineNoBins
      : nothingLeft
        ? t.headlineNoStock
        : t.headline(focus?.recordedStock ?? 1);
    $('pageTitle').textContent = '';
    $('pageTitle').append(el('span', 'line', claim), ' ', el('span', 'line', truth));

    const deltaBox = $('deltaBox');
    deltaBox.textContent = '';
    const currSig = unverifiedJira
      ? ui.loading
        ? 'LOADING_JIRA'
        : 'UNVERIFIED_JIRA'
      : ev.current && ev.current.best
        ? buildText(ev.current.best)
        : ev.parsed
          ? 'NO_EXACT'
          : req.status;

    if (emptied) {
      deltaBox.hidden = false;
      // The bin itself shows a normal empty; the strip is only for what did not reach Jira.
      let strip = false;
      deltaBox.append(el('strong', '', t.emptyLine(t.size(emptied.label))));
      // A demo length is never counted, so it makes no promise about a count.
      if (emptied.custom) {
        strip = true;
        deltaBox.append(el('span', 'delta-stock', t.localOnlyLine));
      } else if (emptied.observedStatus === 'verified_out') {
        deltaBox.append(el('span', 'delta-stock', t.countedZero));
      } else {
        const local = state.countRequests.find((r) => r.label === emptied.label && r.status === 'open');
        const key = emptied.jira?.issueKey;
        const ref = ui.mode === 'offline' ? local?.id : key;
        deltaBox.append(el('span', 'delta-stock', t.stillSays(emptied)));
        if (ref) deltaBox.append(el('span', 'delta-line', t.openLine(ref)));
        else if (!ui.busyBins.has(emptied.binId)) {
          strip = true;
          deltaBox.append(el('span', 'delta-line', t.notSentLine));
        }
      }
      deltaBox.className = strip ? 'delta-banner' : 'heard';
    } else {
      deltaBox.hidden = true;
    }

    const stage = $('assemblyStage');
    const runBefore = ui.run;
    const changedRun = ui.lastRunSig !== currSig;
    ui.lastRunSig = currSig;
    ui.run = null;
    stage.textContent = '';
    const breakdownDetails = $('breakdownDetails');
    const breakdownBody = $('breakdownBody');
    breakdownBody.textContent = '';
    breakdownDetails.hidden = unverifiedJira || !ev.parsed;
    const activeCounts = {};
    const fitPill = $('fitStatusPill');
    for (const id of PIPE_ONLY) $(id).hidden = closet;
    $('isoShelf').className = closet ? 'is-closet' : '';

    if (unverifiedJira) {
      if (ui.loading) {
        fitPill.textContent = t.fitLoading;
        fitPill.className = 'pill pill-neutral';
        stage.append(el('p', 'verify-box warn', t.initialLoadPending));
      } else {
        fitPill.textContent = t.fitUnverified;
        fitPill.className = 'pill pill-bad';
        stage.append(el('p', 'verify-box', t.initialLoadFailedBox));
        const retryWrap = el('div', 'req-btns');
        const retryLoadBtn = el('button', 'btn btn-warn btn-sm', t.btnRetryInitialLoad);
        retryLoadBtn.type = 'button';
        retryLoadBtn.dataset.retryInitialLoad = 'true';
        retryLoadBtn.addEventListener('click', () => refreshFromJira());
        retryWrap.append(retryLoadBtn);
        stage.append(retryWrap);
      }
    } else if (closet) {
      if (emptied) {
        const name = t.size(emptied.label);
        const counted = emptied.observedStatus === 'verified_out';
        stage.append(el('p', 'closet-line', counted ? t.zeroLine(name) : t.line(name, emptied.recordedStock)));
      }
    } else if (!ev.parsed) {
      const [pillText, pillTone, message] = {
        choose: [t.fitAmbiguous, 'warn', t.chooseMsg],
        other_pipe: [t.fitNone, 'bad', t.otherPipeMsg(fmt16(req.pipe16 ?? 0))],
        need_length: [t.fitNeedLength, 'warn', t.needLengthMsg],
        none: [t.fitNeedLength, 'warn', t.needLengthMsg],
        range: [t.fitInvalid, 'bad', t.rangeMsg],
        metric: [t.fitInvalid, 'bad', t.metricMsg],
      }[req.status] ?? [t.fitInvalid, 'bad', t.invalidMsg];
      fitPill.textContent = pillText;
      fitPill.className = `pill pill-${pillTone}`;
      stage.append(el('p', `verify-box${pillTone === 'warn' ? ' warn' : ''}`, message));
      if (req.status === 'choose') {
        const picks = el('div', 'choices');
        for (const option of req.options) {
          const pick = el('button', 'btn btn-info', `${fmt16(option.n16)}"`);
          pick.type = 'button';
          pick.dataset.choose = String(option.n16);
          pick.addEventListener('click', () => {
            state.requestText = `${fmt16(option.n16)}"`;
            render();
          });
          picks.append(pick);
        }
        stage.append(picks);
      }
    } else if (ev.availableSizes.length === 0) {
      fitPill.textContent = t.fitNone;
      fitPill.className = 'pill pill-bad';
      // The words and the button must match what can actually be done from here.
      const flagged = shownBins.some((b) => b.observedStatus !== 'stocked');
      const message = !shownBins.length ? t.noBinsMsg : flagged ? t.allEmptyMsg : t.noStockMsg;
      stage.append(el('p', 'verify-box', message));
      const wrap = el('div', 'req-btns');
      const resets = isEdited(ui.edits) && (!shownBins.length || !flagged);
      const action = el('button', 'btn', resets ? t.btnResetShelf : t.btnShowBins);
      action.type = 'button';
      action.dataset.recover = resets ? 'reset' : 'bins';
      action.addEventListener('click', () => {
        if (resets) {
          ui.edits = createEdits();
          ui.addErrorCode = null;
          ui.stockErrorBin = null;
          render();
        } else {
          $('binsDetails').open = true;
          $('binsDetails').scrollIntoView?.({ block: 'nearest' });
        }
      });
      wrap.append(action);
      stage.append(wrap);
    } else if (ev.current.best) {
      const b = ev.current.best;
      for (const p of b.pieces) activeCounts[p.label] = (activeCounts[p.label] || 0) + 1;
      fitPill.textContent = t.fitExact;
      fitPill.className = 'pill pill-ok';

      stage.append(el('p', 'assembly-formula', showBuild(b)));
      stage.append(runDrawing(b, ev.parsed.n16, t, true));
      const foot = el('div', 'stage-foot');
      if (b.joints) {
        const also = el('div', 'also');
        const pic = el('img');
        pic.src = './art/coupling.webp';
        pic.alt = '';
        also.append(pic, el('span', '', t.alsoCouplings(b.joints)));
        foot.append(also);
      }
      const priceWrap = el('div', 'price-tag');
      if (ev.delta?.changed) {
        priceWrap.append(
          el('span', 'price-impact-badge', `${t.was} ${fmtUsd(ev.baseline.priceCents)}, ${fmtSignedUsd(ev.delta.priceDiffCents)}`),
        );
      }
      priceWrap.append(doc.createTextNode(fmtUsd(ev.current.priceCents)));
      foot.append(priceWrap);
      stage.append(foot);

      breakdownBody.append(el('div', 'calc-line', t.mathFmt(b)));
      const table = el('table', 'item-table');
      const thead = el('thead');
      const hr = el('tr');
      hr.append(el('th', '', t.tablePart), el('th', 'num', t.tableQty), el('th', 'num', t.tableUnit), el('th', 'num', t.tableSub));
      thead.append(hr);
      table.append(thead);

      const tbody = el('tbody');
      const grouped = [];
      for (const p of b.pieces) {
        const g = grouped.find((x) => x.label === p.label);
        if (g) g.qty += 1;
        else grouped.push({ label: p.label, n16: p.n16, close: p.close, qty: 1 });
      }
      for (const g of grouped) {
        const unit = binMap[g.label].priceCents;
        const tr = el('tr');
        tr.append(
          el('td', '', t.nippleRow(g.label, g.n16, g.close)),
          el('td', 'num', String(g.qty)),
          el('td', 'num', fmtUsd(unit)),
          el('td', 'num', fmtUsd(unit * g.qty)),
        );
        tbody.append(tr);
      }
      if (b.joints > 0) {
        const tr = el('tr');
        tr.append(
          el('td', '', t.couplingRow),
          el('td', 'num', String(b.joints)),
          el('td', 'num', fmtUsd(COUPLING_PRICE_CENTS)),
          el('td', 'num', fmtUsd(b.joints * COUPLING_PRICE_CENTS)),
        );
        tbody.append(tr);
      }
      const totRow = el('tr', 'total-row');
      totRow.append(el('td', '', t.tableTotal), el('td', 'num', String(b.pieces.length + b.joints)), el('td', 'num', ''), el('td', 'num', fmtUsd(ev.current.priceCents)));
      tbody.append(totRow);
      table.append(tbody);
      breakdownBody.append(table);
    } else {
      fitPill.textContent = t.fitNone;
      fitPill.className = 'pill pill-bad';

      const nearest = [
        ev.current.under && { b: ev.current.under, say: t.shortBy(fmt16(ev.parsed.n16 - ev.current.under.total)), cents: ev.current.underPriceCents },
        ev.current.over && { b: ev.current.over, say: t.overBy(fmt16(ev.current.over.total - ev.parsed.n16)), cents: ev.current.overPriceCents },
      ].filter(Boolean);
      nearest.sort((x, y) => Math.abs(x.b.total - ev.parsed.n16) - Math.abs(y.b.total - ev.parsed.n16));
      stage.append(runDrawing(nearest[0]?.b ?? null, ev.parsed.n16, t, false));
      stage.append(el('p', 'miss-say', t.noFitSay(`${fmt16(ev.parsed.n16)}"`)));
      const missGrid = el('div', 'miss-grid');
      for (const { b: near, say, cents } of nearest) {
        const pick = el('button', 'miss-card');
        pick.type = 'button';
        pick.dataset.nearest = String(near.total);
        pick.append(
          el('span', 'miss-badge', `${fmt16(near.total)}"`),
          el('span', 'miss-build', `${say}, ${fmtUsd(cents)}`),
        );
        pick.addEventListener('click', () => {
          state.requestText = `${fmt16(near.total)}"`;
          ui.runCause = 'length';
          render();
        });
        missGrid.append(pick);
      }
      stage.append(missGrid);
      breakdownBody.append(el('p', 'parser-note', t.verifyPrompt));

      breakdownBody.append(
        el(
          'div',
          'calc-line',
          state.lang === 'es'
            ? `Objetivo: ${fmt16(ev.parsed.n16)}" · Gavetas disponibles: ${ev.availableSizes.map((s) => (s.label === 'close' ? 'cerrado (1-1/8")' : `${s.label}"`)).join(', ')}`
            : `Target: ${fmt16(ev.parsed.n16)}" · Available bins: ${ev.availableSizes.map((s) => (s.label === 'close' ? 'close (1-1/8")' : `${s.label}"`)).join(', ')}`,
        ),
      );
      const cmpTable = el('table', 'item-table');
      const cmpHead = el('thead');
      const cmpHr = el('tr');
      cmpHr.append(
        el('th', '', state.lang === 'es' ? 'Opción más cercana' : 'Nearest option'),
        el('th', 'num', 'Total'),
        el('th', 'num', state.lang === 'es' ? 'Diferencia' : 'Delta'),
        el('th', 'num', state.lang === 'es' ? 'Precio' : 'Price'),
      );
      cmpHead.append(cmpHr);
      cmpTable.append(cmpHead);
      const cmpBody = el('tbody');
      if (ev.current.under) {
        const u = ev.current.under;
        const tr = el('tr');
        tr.append(el('td', '', showBuild(u)), el('td', 'num', `${fmt16(u.total)}"`), el('td', 'num', `-${fmt16(ev.parsed.n16 - u.total)}"`), el('td', 'num', fmtUsd(ev.current.underPriceCents)));
        cmpBody.append(tr);
      }
      if (ev.current.over) {
        const o = ev.current.over;
        const tr = el('tr');
        tr.append(el('td', '', showBuild(o)), el('td', 'num', `${fmt16(o.total)}"`), el('td', 'num', `+${fmt16(o.total - ev.parsed.n16)}"`), el('td', 'num', fmtUsd(ev.current.overPriceCents)));
        cmpBody.append(tr);
      }
      cmpTable.append(cmpBody);
      breakdownBody.append(cmpTable);
    }

    // "Next Associate" must change something on screen with Details closed.
    if (state.replayedFlag && !unverifiedJira) {
      const skipped = ev.excludedLabels.map(t.size).join(', ');
      stage.append(el('p', 'replay-note', t.replayShort(state.associateNumber, skipped)));
    }

    const assump = $('assumptionsBox');
    assump.textContent = '';
    assump.append(el('strong', '', t.assumptionsHtml[0]), doc.createTextNode(t.assumptionsHtml[1]));

    const isoHost = $('isoShelf');
    isoHost.textContent = '';
    isoHost.append(buildShelf(activeCounts, t, unverifiedJira));
    if (ui.run && ui.run !== runBefore && changedRun) playRun(runBefore);
    if (ui.run !== runBefore || changedRun) ui.runCause = null;

    const legend = $('isoLegend');
    legend.textContent = '';
    for (const [dotCls, label] of [
      ['dot-active', t.legendActive],
      ['dot-stocked', t.legendStocked],
      ['dot-empty', t.legendEmpty],
      ['dot-out', t.legendOut],
    ]) {
      const span = el('span');
      span.append(el('span', `legend-dot ${dotCls}`), doc.createTextNode(label));
      legend.append(span);
    }

    const binsGrid = $('binsGrid');
    binsGrid.textContent = '';
    for (const bin of shownBins) {
      const usedCount = activeCounts[bin.label] || 0;
      const isActive = usedCount > 0 && bin.observedStatus === 'stocked';
      const isEmptyUnv = bin.observedStatus === 'empty_unverified';
      const isVerOut = bin.observedStatus === 'verified_out';
      const localErr = ui.syncErrorsByBin.get(bin.binId);
      const syncErr = localErr || (bin.jira?.syncState === 'failed' ? { error: bin.jira.error } : null);
      const isPendingSync = bin.jira?.syncState === 'pending_sync';
      const busy = ui.busyBins.has(bin.binId) || bin.jira?.syncState === 'resolving';

      const cardCls =
        'bin-card' +
        (isEmptyUnv ? ' empty-unverified' : isVerOut ? ' verified-out' : isActive ? ' active' : '') +
        (ui.selectedBinLabel === bin.label ? ' selected' : '');
      const card = el('div', cardCls);
      card.dataset.bin = bin.label;
      card.dataset.binId = bin.binId;

      const top = el('div', 'bin-top');
      const sizeText = bin.close ? `${t.closeWord} · ${fmt16(bin.n16)}"` : t.size(bin.label);
      top.append(
        el('span', 'bin-size', sizeText),
        el('span', 'bin-code', bin.item ? bin.binId : `${bin.custom ? t.demoSize : bin.binId} · ${fmtUsd(bin.priceCents)}`),
      );
      card.append(top);

      const badgeRow = el('div', 'stage-meta tight');
      if (isActive) badgeRow.append(el('span', 'pill pill-ok', t.inBuildTag(usedCount)));
      if (bin.lastPieceNote && bin.recordedStock === 1) badgeRow.append(el('span', 'pill pill-warn', t.lastUnitTag));
      if (isPendingSync) {
        badgeRow.append(el('span', 'pill pill-bad', t.pendingSyncTag));
      } else if (bin.jira?.syncState === 'resolving') {
        badgeRow.append(el('span', 'pill pill-bad', t.statusResolving));
      } else if (bin.jira?.syncState === 'indeterminate') {
        badgeRow.append(el('span', 'pill pill-bad', t.statusIndeterminate));
      } else if (bin.jira?.issueKey && bin.observedStatus === 'empty_unverified') {
        badgeRow.append(el('span', 'pill pill-info', bin.jira.issueKey));
      } else if (syncErr) {
        badgeRow.append(el('span', 'pill pill-bad', localErr?.notSharedYet ? t.notSharedYetTag : t.unsyncedTag));
      } else if (bin.jira?.syncState === 'uncertain') {
        badgeRow.append(el('span', 'pill pill-warn', t.uncertainTag));
      }
      if (badgeRow.childNodes.length) card.append(badgeRow);

      const facts = el('div', 'bin-facts');
      const r1 = el('div', 'fact-row');
      const qty = doc.createElement('input');
      qty.type = 'number';
      qty.min = '0';
      qty.max = '20';
      qty.step = '1';
      qty.className = 'qty';
      qty.value = String(bin.recordedStock);
      qty.disabled = unverifiedJira || ui.loaded || !isUntouched(bin);
      qty.dataset.stockBin = bin.binId;
      qty.setAttribute('aria-label', `${t.recordedLbl} ${sizeText}`);
      qty.addEventListener('change', () => {
        ui.stockErrorBin = setStock(ui.edits, bin.binId, qty.value) ? null : bin.binId;
        render();
      });
      r1.append(el('span', 'fact-k', t.recordedLbl), qty);
      const r2 = el('div', 'fact-row');
      const noStock = bin.recordedStock <= 0;
      const obsText = unverifiedJira
        ? t.obsUnverified
        : isEmptyUnv
          ? bin.custom
            ? t.obsEmptyHere
            : t.obsEmptyUnv
          : isVerOut
            ? t.obsVerOut
            : noStock
              ? t.obsNoStock
              : t.obsStocked;
      const obsCls = `fact-v ${unverifiedJira || isVerOut ? 'bad' : isEmptyUnv ? 'warn' : noStock ? 'bad' : 'ok'}`;
      r2.append(el('span', 'fact-k', t.observedLbl), el('span', obsCls, obsText));
      facts.append(r1);
      if (ui.stockErrorBin === bin.binId) {
        const error = el('p', 'add-error', t.addError.stock);
        error.setAttribute('role', 'alert');
        facts.append(error);
      }
      facts.append(r2);
      card.append(facts);

      const actions = el('div', 'bin-actions');
      if (unverifiedJira) {
        const b = el('button', 'btn btn-sm', ui.loading ? t.btnSyncing : t.btnVerifyLoadFirst);
        b.type = 'button';
        b.disabled = true;
        b.dataset.action = 'empty';
        b.dataset.label = bin.label;
        b.dataset.binId = bin.binId;
        actions.append(b);
      } else if (bin.observedStatus === 'stocked') {
        const b = el('button', 'btn btn-warn btn-sm', busy ? t.btnSyncing : t.btnBinEmpty);
        b.type = 'button';
        // With 0 on file, an empty bin is not a mismatch, so there is nothing to count.
        b.disabled = busy || noStock;
        b.dataset.action = 'empty';
        b.dataset.label = bin.label;
        b.dataset.binId = bin.binId;
        b.addEventListener('click', () => handleFlagEmpty(bin));
        actions.append(b);
      } else if (isEmptyUnv && !bin.custom) {
        const b = el(
          'button',
          syncErr ? 'btn btn-bad btn-sm' : 'btn btn-warn btn-sm',
          busy ? t.btnSyncing : syncErr ? t.btnRetrySync : t.btnFlaggedAgain,
        );
        b.type = 'button';
        b.disabled = busy;
        b.dataset.action = 'empty';
        b.dataset.label = bin.label;
        b.dataset.binId = bin.binId;
        b.addEventListener('click', () => handleFlagEmpty(bin));
        actions.append(b);
      } else {
        const isMismatch = bin.jira?.syncState === 'ownership_mismatch';
        const isUncertainCard = bin.jira?.syncState === 'uncertain';
        const isIndeterminateCard = bin.jira?.syncState === 'indeterminate';
        const pendingCard = bin.jira?.pendingResolution || null;
        const pinnedOther = Boolean(isPendingSync && pendingCard?.outcome && pendingCard.outcome !== 'restocked');
        const ackKey =
          isPendingSync && pendingCard?.commentUncertain && pendingCard?.retryAllowed
            ? `${bin.binId}:${bin.cycle}:${pendingCard.outcome}`
            : null;
        const useAck = Boolean(ackKey && ui.confirmedResolveBins.has(ackKey));
        const b = el('button', 'btn btn-ok btn-sm', busy ? t.btnSyncing : t.btnRestock(fullCount(bin)));
        b.type = 'button';
        b.disabled = busy || isMismatch || isUncertainCard || isIndeterminateCard || pinnedOther;
        b.dataset.action = 'restock';
        b.dataset.label = bin.label;
        b.dataset.binId = bin.binId;
        b.addEventListener('click', () => handleResolve(bin, 'restocked', { ackUncertain: useAck }));
        actions.append(b);
      }
      if (!unverifiedJira && !ui.loaded && (bin.custom || isUntouched(bin))) {
        const drop = el('button', 'btn btn-sm btn-quiet', t.removeBtn);
        drop.type = 'button';
        drop.dataset.removeBin = bin.binId;
        drop.addEventListener('click', () => {
          removeSize(ui.edits, bin);
          render();
        });
        actions.append(drop);
      }
      card.append(actions);
      binsGrid.append(card);
    }

    renderQueue(t);
    const needsAttention = ui.mode === 'jira' && ui.hasLoadedServerState && !ui.syncOk;
    if (needsAttention && !ui.wasAttention) $('queueDetails').open = true;
    ui.wasAttention = needsAttention;

    const audit = $('auditLog');
    audit.textContent = '';
    audit.append(el('strong', '', ui.mode === 'jira' ? t.auditTitleJira : t.auditTitleOffline));
    const ul = el('ul');
    const shownAudit = state.audit.filter((a) => !a.label || isItemName(a.label) === closet);
    for (const a of shownAudit.slice(0, 6)) {
      const line = closet && a.kind === 'restock' ? t.restocked(t.size(a.label)) : t.auditLine(a, ui.mode === 'offline');
      if (line) ul.append(el('li', '', line));
    }
    audit.append(ul);
  }

  $('tabShelf').addEventListener('click', () => showTab('shelf'));
  $('tabInventory').addEventListener('click', () => showTab('inventory'));
  $('langEs').addEventListener('click', () => {
    switchLanguage(state, 'es');
    render();
  });
  $('langEn').addEventListener('click', () => {
    switchLanguage(state, 'en');
    render();
  });
  const stepBy = (dir) => {
    const now = parseCustomerRequest(state.requestText)?.n16;
    if (!now) return;
    const inch = dir > 0 ? Math.floor(now / 16) + 1 : Math.ceil(now / 16) - 1;
    state.requestText = `${Math.max(1, Math.min(600, inch))}"`;
    ui.runCause = 'length';
    ui.selectedBinLabel = null;
    render();
  };
  $('stepDown').addEventListener('click', () => stepBy(-1));
  $('stepUp').addEventListener('click', () => stepBy(1));
  $('reqInput').addEventListener('input', () => {
    ui.runCause = 'length';
    state.requestText = $('reqInput').value;
    render();
  });
  $('addForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const result = addSize(ui.edits, state.bins, $('addInput').value);
    ui.addErrorCode = result.error ?? null;
    if (!result.error) $('addInput').value = '';
    render();
  });
  $('shelfSave').addEventListener('click', () => changeShelf($('shelfInput').value));
  $('shelfReset').addEventListener('click', () => changeShelf(null));
  $('closetBtn').addEventListener('click', () => changeShelf({ closet: true }));
  $('closetTop').addEventListener('click', async () => {
    await changeShelf(inCloset() ? null : { closet: true }, true);
    // The reason for a refusal is written next to the other shelf buttons.
    if (!ui.shelfResult || ui.shelfResult.saved) return;
    const drawer = $('shelfMsg').closest?.('details');
    if (drawer) drawer.open = true;
    $('shelfMsg').scrollIntoView?.({ block: 'center' });
  });
  $('reqInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.preventDefault();
  });
  $('refreshBtn').addEventListener('click', () => refreshFromJira());
  $('nextAssocBtn').addEventListener('click', () => {
    if (ui.mode === 'jira') {
      refreshFromJira({ markReplayed: true });
    } else {
      replayAsNextAssociate(state);
      render();
    }
  });
  $('resetBtn').addEventListener('click', () => {
    ui.selectedBinLabel = null;
    ui.lastEmptiedBinId = null;
    ui.addErrorCode = null;
    ui.stockErrorBin = null;
    ui.edits = createEdits();
    ui.shelfResult = null;
    if (ui.mode === 'offline') {
      const own = ui.loaded
        ? state.bins.map((b) => ({ ...b, recordedStock: b.initialRecordedStock }))
        : null;
      resetState(state);
      state.requestText = START;
      if (own) saveOfflineShelf(own.map(({ binId, label, n16, close, recordedStock, priceCents, item }) => ({
        binId, label, n16, close, recordedStock, priceCents, ...(item ? { item } : {}),
      })));
      render();
    } else {
      state.requestText = START;
      state.replayedFlag = false;
      refreshFromJira();
    }
  });

  let drawnWidth = 0;
  globalThis.addEventListener?.('resize', () => {
    if (stageWidth() === drawnWidth) return;
    drawnWidth = stageWidth();
    render();
  });
  render();
  const ready = ui.mode === 'jira' ? refreshFromJira() : Promise.resolve();
  if (ui.mode === 'jira') hearOthers(someoneElseChanged);
  return { state, ui, ready, render, refreshFromJira };
}

if (typeof globalThis.document !== 'undefined' && !globalThis.__EMPTY_SHELF_MANUAL_MOUNT__) {
  mountApp(globalThis.document);
}

module.exports = { I18N, mountApp };
