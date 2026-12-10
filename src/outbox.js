'use strict'

/**
 * Outbox — la version web de ce que fait déjà le Worker Facebook.
 *
 * Chaque devis ou sinistre terminé sur le site :
 *   1. s'affiche dans les logs,
 *   2. part vers NOTIFY_URL (feuille Google + email au conseiller),
 *   3. reste lisible sur /api/requests (JSON ou CSV).
 *
 * Aucune dépendance : testable seul.
 */

const RING_MAX = 50
const RECORDS = [] // dernier recours si le POST échoue : la demande reste listeable

/** Quel bureau doit recevoir cette demande ? */
function deskOf(rec) {
  const s = String((rec && (rec.product || rec.description || '')) || '').toLowerCase()
  if (/auto|v[eé]hic|moto|flotte|remorque|car\b|motor|vehicle/.test(s)) return 'Auto'
  if (/sant|maladie|carte|hospital|health|medical|m[eé]dical/.test(s)) return 'Santé'
  if (/voyage|travel|assistance|rapatriement|trip/.test(s)) return 'Voyage'
  if (/mrh|habitation|maison|incendie|d[eé]g[aâ]t|home|house|property/.test(s)) return 'MRH'
  return 'Autres'
}

function nowDouala() {
  return new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Douala' })
}

/** Le texte que lit un humain. */
function humanRecord(kind, r, channel) {
  const at = nowDouala()
  const lines =
    kind === 'devis'
      ? [
          '🔔 Nouvelle demande de devis',
          `Réf : ${r.ref}`,
          `Produit : ${r.product || '—'}`,
          `Nom : ${r.name || '—'}`,
          `Tél : ${r.phone || '—'}`,
          `Ville : ${r.city || '—'}`,
          r.notes ? `Détail : ${r.notes}` : null,
        ]
      : [
          '🚨 Nouvelle déclaration de sinistre',
          `Réf : ${r.ref}`,
          `Description : ${r.description || '—'}`,
          `Tél : ${r.phone || '—'}`,
          `Ville : ${r.city || '—'}`,
          `Contrat : ${r.policy || '—'}`,
        ]
  return lines
    .filter(Boolean)
    .concat([`Canal : ${channel}`, `Bureau : ${deskOf(r)}`, `Reçu : ${at}`])
    .join('\n')
}

function notifyUrl() {
  return String(process.env.NOTIFY_URL || '').trim()
}

/**
 * Enregistre la demande et tente la notification.
 * Ne jette jamais : une panne de Google ne doit pas casser la conversation.
 */
async function onSaved(kind, record, channel) {
  const entry = {
    kind,
    ref: (record && record.ref) || '',
    at: new Date().toISOString(),
    desk: deskOf(record),
    text: humanRecord(kind, record, channel || 'Site web'),
    record: record || {},
    channel: channel || 'web',
  }
  RECORDS.push(entry)
  if (RECORDS.length > RING_MAX) RECORDS.shift()
  console.log('[outbox] ' + entry.text.replace(/\n/g, ' · '))

  const url = notifyUrl()
  if (!url) {
    console.log('[outbox] NOTIFY_URL absent — demande conservée en liste seulement')
    return entry
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channel: entry.channel,
        kind: entry.kind,
        ref: entry.ref,
        at: entry.at,
        desk: entry.desk,
        text: entry.text,
        record: entry.record,
      }),
    })
    console.log('[outbox] envoyé', entry.ref, res.status)
  } catch (e) {
    console.log('[outbox] envoi échoué', entry.ref, e.message)
  }
  return entry
}

function records() {
  return RECORDS.slice()
}

/** CSV prêt pour Excel (séparateur ; comme le Worker) */
function csv() {
  const head = 'date;type;ref;bureau;nom;ville;produit;detail;canal'
  const rows = RECORDS.map((e) => {
    const r = e.record || {}
    return [
      e.at,
      e.kind,
      r.ref || '',
      e.desk,
      (r.name || '').replace(/;/g, ','),
      (r.city || '').replace(/;/g, ','),
      (r.product || r.description || '').replace(/;/g, ','),
      (r.notes || r.policy || '').replace(/;/g, ','),
      e.channel,
    ].join(';')
  })
  return [head, ...rows].join('\n')
}

module.exports = { onSaved, records, csv, deskOf, humanRecord }
