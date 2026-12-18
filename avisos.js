// Lo ejecuta GitHub cada 5 minutos: busca cambios nuevos en el cuadrante
// y manda un aviso al móvil de los jefes que lo tengan activado.
const admin = require('firebase-admin');

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SA)) });
const db = admin.firestore();

const NOMBRES = { cobos: 'Cobos', antonio: 'Antonio', gonzalo: 'Gonzalo', myriam: 'Myriam', ale: 'Ale', luis: 'Luis', fran: 'Fran', escobar: 'Escobar', julian: 'Julián', jc: 'José Carlos', elena: 'Elena', maqueda: 'Maqueda', carballo: 'Carballo', laura: 'Laura' };
const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fecha = s => { const [, m, d] = s.split('-').map(Number); return `${d} ${MES[m - 1]}`; };
const [owner, repo] = (process.env.GITHUB_REPOSITORY || '/').split('/');
// Fechas en hora de Madrid: solo se avisa a los jefes de cambios en los próximos 7 días.
const fechaMadrid = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const HOY = fechaMadrid(new Date()), LIMITE = fechaMadrid(new Date(Date.now() + 7 * 864e5));
const URL_APP = process.env.APP_URL || `https://${owner.toLowerCase()}.github.io/${repo}/`;

// Avisos entre compañeros: se mandan a las personas de 'para' que tengan los avisos activados.
async function avisosCompaneros(est) {
  const snap = await db.collection('avisos').where('ts', '>', est.ultimoAviso).orderBy('ts').get();
  if (snap.empty) { console.log('Sin avisos nuevos entre compañeros'); return; }
  for (const d of snap.docs) {
    const a = d.data(), para = (a.para || []).slice(0, 30);
    if (!para.length) continue;
    const us = await db.collection('usuarios').where('persona', 'in', para).get();
    for (const u of us.docs) {
      const tokens = u.data().tokens || [];
      if (!tokens.length) continue;
      const r = await admin.messaging().sendEachForMulticast({
        tokens,
        webpush: { notification: { title: 'Cuadrante', body: a.texto, icon: URL_APP + 'icon-192.png', tag: 'aviso-' + d.id }, fcmOptions: { link: URL_APP } }
      });
      const malos = new Set();
      r.responses.forEach((x, i) => { if (!x.success && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'].includes(x.error.code)) malos.add(tokens[i]); });
      if (malos.size) await u.ref.update({ tokens: tokens.filter(t => !malos.has(t)) });
      console.log(`Aviso a ${u.data().persona}: ${r.successCount} enviados`);
    }
    est.ultimoAviso = a.ts;
  }
}

(async () => {
  const estRef = db.doc('config/avisos');
  const est = (await estRef.get()).data() || {};
  const desde = est.ultimo || admin.firestore.Timestamp.fromMillis(Date.now() - 10 * 60 * 1000);

  const nuevoEst = { ultimo: desde, ultimoAviso: est.ultimoAviso || desde };
  await avisosCompaneros(nuevoEst);
  const snap = await db.collection('cambios').where('ts', '>', desde).orderBy('ts').get();
  if (snap.empty) { await estRef.set(nuevoEst); console.log('Sin cambios nuevos'); return; }
  const cambios = snap.docs.map(d => d.data());

  const jefes = await db.collection('usuarios').where('persona', 'in', ['cobos', 'antonio', 'gonzalo']).get();
  console.log(`${cambios.length} cambio(s) nuevo(s). Avisos para días entre ${HOY} y ${LIMITE}.`);
  if (jefes.empty) console.log('Ningún jefe ha entrado todavía en la app.');
  for (const u of jefes.docs) {
    const p = u.data();
    const suyos = cambios.filter(c => c.autor !== p.persona && c.fecha >= HOY && c.fecha <= LIMITE);
    if (p.modo === 'informe') { console.log(`${p.persona}: eligió solo informe al entrar, no se le manda al móvil.`); continue; }
    if (!p.tokens || !p.tokens.length) { console.log(`${p.persona}: no tiene ningún móvil con avisos activados.`); continue; }
    if (!suyos.length) { console.log(`${p.persona}: ningún cambio en los próximos 7 días que avisar.`); continue; }
    const mensajes = suyos.length > 3
      ? [{ title: `${suyos.length} cambios en el cuadrante`, body: suyos.slice(0, 4).map(c => `${NOMBRES[c.persona]} ${fecha(c.fecha)}`).join(' · ') + '…' }]
      : suyos.map(c => ({ title: `${NOMBRES[c.persona]} · ${fecha(c.fecha)}`, body: `${c.antes} → ${c.despues}${c.autor !== c.persona ? ` (por ${NOMBRES[c.autor]})` : ''}` }));
    const malos = new Set();
    for (const m of mensajes) {
      const r = await admin.messaging().sendEachForMulticast({
        tokens: p.tokens,
        webpush: { notification: { ...m, icon: URL_APP + 'icon-192.png', tag: 'cuadrante-' + Date.now() }, fcmOptions: { link: URL_APP } }
      });
      r.responses.forEach((x, i) => {
        if (!x.success && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'].includes(x.error.code)) malos.add(p.tokens[i]);
      });
      console.log(`${p.persona}: ${r.successCount} enviados, ${r.failureCount} fallidos`);
    }
    if (malos.size) await u.ref.update({ tokens: p.tokens.filter(t => !malos.has(t)) });
  }
  nuevoEst.ultimo = snap.docs[snap.docs.length - 1].data().ts;
  await estRef.set(nuevoEst);
})().catch(e => { console.error(e); process.exit(1); });
